import { PassThrough } from "node:stream";

import {
  createMockRequest,
  createMockResponse,
  createMockRouter,
  expectStream,
  mockServiceContext,
  setupDatabricksEnv,
} from "@tools/test-helpers";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { genieConnectorDefaults } from "../../../connectors/genie/defaults";
import type { GenieConversationHistoryResponse } from "../../../connectors/genie/types";
import { ServiceContext } from "../../../context/service-context";
import { servedOutput } from "../../../core/agent/tool-plugins";
import { Plugin } from "../../../plugin";
import { useTestCache } from "../../../testing/test-cache";
import { GeniePlugin, genie } from "../genie";
import type { GenieStreamEvent, IGenieConfig } from "../types";

// Boots AppKit's real in-memory cache (no cache-module mock needed).
useTestCache();

function createMockGenieService() {
  const genieGetMessageAttachmentQueryResult = vi.fn();
  // Messages the start/create stubs "created"; the poll serves them back.
  const messages = new Map<string, any>();
  const register = (
    conversationId: string,
    messageId: string,
    attachments: any[] = [],
    status = "COMPLETED",
  ) => {
    messages.set(messageId, {
      messageId,
      conversationId,
      spaceId: "test-space-id",
      content: "Here are your results",
      status,
      attachments,
      error: undefined,
    });
    return { conversationId, messageId };
  };

  const genieGetConversationMessage = vi
    .fn()
    .mockImplementation(async ({ messageId }: any) => messages.get(messageId));

  const genieStartConversation = vi.fn().mockImplementation(async () =>
    register("new-conv-id", "new-msg-id", [
      {
        attachmentId: "att-1",
        attachment: {
          $case: "query",
          query: {
            title: "Top Customers",
            description: "Query for top customers",
            query: "SELECT * FROM customers",
            statementId: "stmt-1",
          },
        },
      },
    ]),
  );

  const genieCreateConversationMessage = vi.fn().mockImplementation(async () =>
    register("existing-conv-id", "followup-msg-id", [
      {
        attachmentId: "att-2",
        attachment: {
          $case: "query",
          query: {
            title: "Follow-up Query",
            query: "SELECT * FROM orders",
            statementId: "stmt-2",
          },
        },
      },
    ]),
  );

  const genieListConversationMessages = vi.fn();
  const downloadMessageAttachmentVisualization = vi.fn();

  return {
    genieStartConversation,
    genieCreateConversationMessage,
    genieGetConversationMessage,
    genieGetMessageAttachmentQueryResult,
    genieListConversationMessages,
    downloadMessageAttachmentVisualization,
    register,
  };
}

async function acceptsOutput(
  def: { outputSchema?: unknown } | undefined,
  value: unknown,
): Promise<{ wrapped: boolean; issues: unknown }> {
  const output = servedOutput(
    def?.outputSchema as Record<string, unknown> | undefined,
  );
  if (!output) throw new Error("the tool has no output schema");
  const checked = await output.schema["~standard"].validate(
    output.wrapped ? { result: value } : value,
  );
  return { wrapped: output.wrapped, issues: checked.issues };
}

describe("Genie Plugin", () => {
  let config: IGenieConfig;
  let serviceContextMock: Awaited<ReturnType<typeof mockServiceContext>>;
  let mockGenieService: ReturnType<typeof createMockGenieService>;
  // Raw workspace requests (the agent-mode endpoints the SDK doesn't cover).
  let mockRequest: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    config = {
      spaces: {
        myspace: "test-space-id",
        salesbot: "sales-space-id",
      },
      timeout: 5000,
    };
    setupDatabricksEnv();
    ServiceContext.reset();

    mockGenieService = createMockGenieService();

    mockGenieService.genieGetMessageAttachmentQueryResult.mockResolvedValue({
      statementResponse: {
        status: { state: "SUCCEEDED" },
        result: {
          dataArray: [
            ["Acme Corp", "1000000"],
            ["Globex", "500000"],
          ],
        },
        manifest: {
          schema: {
            columns: [
              { name: "customer", typeName: "STRING" },
              { name: "revenue", typeName: "DECIMAL" },
            ],
          },
        },
      },
    });

    mockRequest = vi.fn();
    serviceContextMock = await mockServiceContext({
      userDatabricksClient: {
        genie: mockGenieService,
        request: mockRequest,
      },
    });
  });

  afterEach(() => {
    serviceContextMock?.restore();
  });

  test("genie factory should have correct name", () => {
    const pluginData = genie({ spaces: { test: "id" } });
    expect(pluginData.name).toBe("genie");
  });

  test("plugin instance should be created with correct name", () => {
    const plugin = new GeniePlugin(config);
    expect(plugin.name).toBe("genie");
  });

  describe("injectRoutes", () => {
    test("should register POST and GET routes", () => {
      const plugin = new GeniePlugin(config);
      const { router } = createMockRouter();

      plugin.injectRoutes(router);

      expect(router.post).toHaveBeenCalledTimes(1);
      expect(router.post).toHaveBeenCalledWith(
        "/:alias/messages",
        expect.any(Function),
      );

      expect(router.get).toHaveBeenCalledTimes(3);
      expect(router.get).toHaveBeenCalledWith(
        "/:alias/conversations/:conversationId",
        expect.any(Function),
      );
      expect(router.get).toHaveBeenCalledWith(
        "/:alias/conversations/:conversationId/messages/:messageId",
        expect.any(Function),
      );
      expect(router.get).toHaveBeenCalledWith(
        "/:alias/conversations/:conversationId/messages/:messageId/attachments/:attachmentId/visualization",
        expect.any(Function),
      );
    });
  });

  describe("getAgentTools / executeAgentTool", () => {
    test("sendMessage and getConversation publish output schemas that accept their results", async () => {
      const tools = new GeniePlugin(config).getAgentTools();
      const def = (name: string) => tools.find((tool) => tool.name === name);
      const events: GenieStreamEvent[] = [
        {
          type: "message_start",
          conversationId: "c1",
          messageId: "m1",
          spaceId: "s1",
        },
        { type: "status", status: "COMPLETED" },
      ];
      const conversation: GenieConversationHistoryResponse = {
        conversationId: "c1",
        spaceId: "s1",
        messages: [],
      };
      expect(await acceptsOutput(def("myspace.sendMessage"), events)).toEqual({
        wrapped: true,
        issues: undefined,
      });
      expect(
        await acceptsOutput(def("myspace.getConversation"), conversation),
      ).toEqual({ wrapped: false, issues: undefined });
    });

    test("produces independent tool entries per configured space", () => {
      const plugin = new GeniePlugin(config);
      const names = plugin.getAgentTools().map((t) => t.name);

      expect(names).toContain("myspace.sendMessage");
      expect(names).toContain("myspace.getConversation");
      expect(names).toContain("salesbot.sendMessage");
      expect(names).toContain("salesbot.getConversation");
      expect(names).toHaveLength(4);
    });

    test("returns LLM-friendly error string for invalid tool args", async () => {
      const plugin = new GeniePlugin(config);
      const result = await plugin.executeAgentTool(
        "myspace.getConversation",
        {},
      );
      expect(typeof result).toBe("string");
      expect(result).toContain("Invalid arguments for myspace.getConversation");
      expect(result).toContain("conversationId");
    });
  });

  describe("space alias resolution", () => {
    test("should return 404 for unknown alias", async () => {
      const plugin = new GeniePlugin(config);
      const { router, getHandler } = createMockRouter();

      plugin.injectRoutes(router);

      const handler = getHandler("POST", "/:alias/messages");
      const mockReq = createMockRequest({
        params: { alias: "unknown" },
        body: { content: "test question" },
        headers: {
          "x-forwarded-access-token": "user-token",
          "x-forwarded-user": "user-1",
        },
      });
      const mockRes = createMockResponse();

      await handler(mockReq, mockRes);

      expect(mockRes.status).toHaveBeenCalledWith(404);
      expect(mockRes.json).toHaveBeenCalledWith({
        error: "Unknown space alias: unknown",
      });
    });

    test("should resolve valid alias", async () => {
      const plugin = new GeniePlugin(config);
      const { router, getHandler } = createMockRouter();

      plugin.injectRoutes(router);

      const handler = getHandler("POST", "/:alias/messages");
      const mockReq = createMockRequest({
        params: { alias: "myspace" },
        body: { content: "What are my top customers?" },
        headers: {
          "x-forwarded-access-token": "user-token",
          "x-forwarded-user": "user-1",
        },
      });
      const mockRes = createMockResponse();

      await handler(mockReq, mockRes);

      expect(mockRes.status).not.toHaveBeenCalledWith(404);
      expect(mockGenieService.genieStartConversation).toHaveBeenCalledWith(
        expect.objectContaining({
          spaceId: "test-space-id",
          content: "What are my top customers?",
        }),
      );
    });
  });

  describe("validation", () => {
    test("should return 400 when content is missing", async () => {
      const plugin = new GeniePlugin(config);
      const { router, getHandler } = createMockRouter();

      plugin.injectRoutes(router);

      const handler = getHandler("POST", "/:alias/messages");
      const mockReq = createMockRequest({
        params: { alias: "myspace" },
        body: {},
        headers: {
          "x-forwarded-access-token": "user-token",
          "x-forwarded-user": "user-1",
        },
      });
      const mockRes = createMockResponse();

      await handler(mockReq, mockRes);

      expect(mockRes.status).toHaveBeenCalledWith(400);
      expect(mockRes.json).toHaveBeenCalledWith({
        error: "content is required",
      });
    });
  });

  describe("send message - new conversation", () => {
    test("should call startConversation and stream SSE events", async () => {
      const plugin = new GeniePlugin(config);
      const { router, getHandler } = createMockRouter();

      plugin.injectRoutes(router);

      const handler = getHandler("POST", "/:alias/messages");
      const mockReq = createMockRequest({
        params: { alias: "myspace" },
        body: { content: "What are my top customers?" },
        headers: {
          "x-forwarded-access-token": "user-token",
          "x-forwarded-user": "user-1",
        },
      });
      const mockRes = createMockResponse();
      // One non-terminal poll before COMPLETED (costs one ~1s backoff sleep).
      mockGenieService.genieGetConversationMessage.mockResolvedValueOnce({
        status: "ASKING_AI",
      });

      await handler(mockReq, mockRes);

      expect(mockGenieService.genieStartConversation).toHaveBeenCalledWith(
        expect.objectContaining({
          spaceId: "test-space-id",
          content: "What are my top customers?",
        }),
      );

      // Verify SSE headers
      expect(mockRes.setHeader).toHaveBeenCalledWith(
        "Content-Type",
        "text/event-stream; charset=utf-8",
      );
      expect(mockRes.setHeader).toHaveBeenCalledWith(
        "Cache-Control",
        "no-cache, no-transform",
      );

      // Assert the emitted SSE via the kit's expectStream, which parses the SSE
      // the handler actually wrote (captured by the mock response). toEmit pins
      // the real event ORDER; collect() lets us also pin the key payload values
      // structurally, not by brittle substring match.
      const stream = expectStream(mockRes);
      await stream.toEmit(
        "message_start",
        "status",
        "message_result",
        "query_result",
      );
      const events = await stream.collect();
      expect(events.find((e) => e.type === "message_start")).toMatchObject({
        conversationId: "new-conv-id",
      });
      expect(events.find((e) => e.type === "status")).toMatchObject({
        status: "ASKING_AI",
      });

      expect(mockRes.end).toHaveBeenCalled();
    });
  });

  describe("send message - follow-up", () => {
    test("should call createMessage with conversationId", async () => {
      const plugin = new GeniePlugin(config);
      const { router, getHandler } = createMockRouter();

      plugin.injectRoutes(router);

      const handler = getHandler("POST", "/:alias/messages");
      const mockReq = createMockRequest({
        params: { alias: "myspace" },
        body: {
          content: "Show me more details",
          conversationId: "existing-conv-id",
        },
        headers: {
          "x-forwarded-access-token": "user-token",
          "x-forwarded-user": "user-1",
        },
      });
      const mockRes = createMockResponse();

      await handler(mockReq, mockRes);

      expect(
        mockGenieService.genieCreateConversationMessage,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          spaceId: "test-space-id",
          conversationId: "existing-conv-id",
          content: "Show me more details",
        }),
      );

      expect(mockGenieService.genieStartConversation).not.toHaveBeenCalled();

      const writeCalls = mockRes.write.mock.calls.map((call: any[]) => call[0]);
      const allWritten = writeCalls.join("");

      expect(allWritten).toContain("message_start");
      expect(allWritten).toContain("existing-conv-id");
      expect(mockRes.end).toHaveBeenCalled();
    });
  });

  describe("multiple attachments", () => {
    test("should yield query_result for each query attachment", async () => {
      // Override startConversation to return multiple query attachments
      mockGenieService.genieStartConversation.mockImplementation(async () =>
        mockGenieService.register("multi-conv-id", "multi-msg-id", [
          {
            attachmentId: "att-q1",
            attachment: {
              $case: "query",
              query: {
                title: "Query 1",
                query: "SELECT 1",
                statementId: "stmt-q1",
              },
            },
          },
          {
            attachmentId: "att-q2",
            attachment: {
              $case: "query",
              query: {
                title: "Query 2",
                query: "SELECT 2",
                statementId: "stmt-q2",
              },
            },
          },
          {
            attachmentId: "att-text",
            attachment: {
              $case: "text",
              text: { content: "Some explanation" },
            },
          },
        ]),
      );

      mockGenieService.genieGetMessageAttachmentQueryResult
        .mockResolvedValueOnce({
          statementResponse: { result: { data: [["row1"]] } },
        })
        .mockResolvedValueOnce({
          statementResponse: { result: { data: [["row2"]] } },
        });

      const plugin = new GeniePlugin(config);
      const { router, getHandler } = createMockRouter();

      plugin.injectRoutes(router);

      const handler = getHandler("POST", "/:alias/messages");
      const mockReq = createMockRequest({
        params: { alias: "myspace" },
        body: { content: "Run two queries" },
        headers: {
          "x-forwarded-access-token": "user-token",
          "x-forwarded-user": "user-1",
        },
      });
      const mockRes = createMockResponse();

      await handler(mockReq, mockRes);

      // getMessageAttachmentQueryResult should be called twice (once per query attachment)
      expect(
        mockGenieService.genieGetMessageAttachmentQueryResult,
      ).toHaveBeenCalledTimes(2);

      expect(
        mockGenieService.genieGetMessageAttachmentQueryResult,
      ).toHaveBeenCalledWith(
        expect.objectContaining({ attachmentId: "att-q1" }),
      );
      expect(
        mockGenieService.genieGetMessageAttachmentQueryResult,
      ).toHaveBeenCalledWith(
        expect.objectContaining({ attachmentId: "att-q2" }),
      );

      const writeCalls = mockRes.write.mock.calls.map((call: any[]) => call[0]);
      const allWritten = writeCalls.join("");

      // Should have two query_result events
      const queryResultCount = (allWritten.match(/query_result/g) || []).length;
      expect(queryResultCount).toBeGreaterThanOrEqual(2);

      expect(mockRes.end).toHaveBeenCalled();
    });
  });

  describe("error handling", () => {
    test("should yield error event on SDK failure", async () => {
      mockGenieService.genieStartConversation.mockRejectedValue(
        new Error("Genie service unavailable"),
      );

      const plugin = new GeniePlugin(config);
      const { router, getHandler } = createMockRouter();

      plugin.injectRoutes(router);

      const handler = getHandler("POST", "/:alias/messages");
      const mockReq = createMockRequest({
        params: { alias: "myspace" },
        body: { content: "test question" },
        headers: {
          "x-forwarded-access-token": "user-token",
          "x-forwarded-user": "user-1",
        },
      });
      const mockRes = createMockResponse();

      await handler(mockReq, mockRes);

      const writeCalls = mockRes.write.mock.calls.map((call: any[]) => call[0]);
      const allWritten = writeCalls.join("");

      expect(allWritten).toContain("error");
      expect(allWritten).toContain("Genie service unavailable");

      expect(mockRes.end).toHaveBeenCalled();
    });
  });

  describe("getConversation", () => {
    function createConversationRequest(overrides: Record<string, any> = {}) {
      return createMockRequest({
        params: { alias: "myspace", conversationId: "conv-123" },
        query: {},
        headers: {
          "x-forwarded-access-token": "user-token",
          "x-forwarded-user": "user-1",
        },
        ...overrides,
      });
    }

    function mockMessages(messages: any[]) {
      mockGenieService.genieListConversationMessages.mockResolvedValue({
        messages,
        nextPageToken: undefined,
      });
    }

    test("should return 404 for unknown alias", async () => {
      const plugin = new GeniePlugin(config);
      const { router, getHandler } = createMockRouter();

      plugin.injectRoutes(router);

      const handler = getHandler(
        "GET",
        "/:alias/conversations/:conversationId",
      );
      const mockReq = createConversationRequest({
        params: { alias: "unknown", conversationId: "conv-123" },
      });
      const mockRes = createMockResponse();

      await handler(mockReq, mockRes);

      expect(mockRes.status).toHaveBeenCalledWith(404);
      expect(mockRes.json).toHaveBeenCalledWith({
        error: "Unknown space alias: unknown",
      });
    });

    test("should stream message_result events for each message", async () => {
      mockMessages([
        {
          messageId: "msg-1",
          conversationId: "conv-123",
          spaceId: "test-space-id",
          content: "What are the top customers?",
          status: "COMPLETED",
          attachments: [],
        },
        {
          messageId: "msg-2",
          conversationId: "conv-123",
          spaceId: "test-space-id",
          content: "Here are the results",
          status: "COMPLETED",
          attachments: [
            {
              attachmentId: "att-1",
              attachment: {
                $case: "query",
                query: {
                  title: "Top Customers",
                  query: "SELECT * FROM customers",
                  statementId: "stmt-1",
                },
              },
            },
          ],
        },
      ]);

      const plugin = new GeniePlugin(config);
      const { router, getHandler } = createMockRouter();

      plugin.injectRoutes(router);

      const handler = getHandler(
        "GET",
        "/:alias/conversations/:conversationId",
      );
      const mockReq = createConversationRequest();
      const mockRes = createMockResponse();

      await handler(mockReq, mockRes);

      expect(
        mockGenieService.genieListConversationMessages,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          spaceId: "test-space-id",
          conversationId: "conv-123",
          pageSize: genieConnectorDefaults.initialPageSize,
        }),
      );

      const writeCalls = mockRes.write.mock.calls.map((call: any[]) => call[0]);
      const allWritten = writeCalls.join("");

      // Should have two message_result events
      const messageResultCount = (
        allWritten.match(/"type":"message_result"/g) || []
      ).length;
      expect(messageResultCount).toBe(2);

      // Should have history_info event
      expect(allWritten).toContain("history_info");

      // Should contain message content
      expect(allWritten).toContain("What are the top customers?");
      expect(allWritten).toContain("Here are the results");

      expect(mockRes.end).toHaveBeenCalled();
    });

    test("should stream query_result events when includeQueryResults is true (default)", async () => {
      mockMessages([
        {
          messageId: "msg-1",
          conversationId: "conv-123",
          spaceId: "test-space-id",
          content: "Results",
          status: "COMPLETED",
          attachments: [
            {
              attachmentId: "att-1",
              attachment: {
                $case: "query",
                query: {
                  title: "Query 1",
                  query: "SELECT 1",
                  statementId: "stmt-1",
                },
              },
            },
          ],
        },
      ]);

      const plugin = new GeniePlugin(config);
      const { router, getHandler } = createMockRouter();

      plugin.injectRoutes(router);

      const handler = getHandler(
        "GET",
        "/:alias/conversations/:conversationId",
      );
      const mockReq = createConversationRequest();
      const mockRes = createMockResponse();

      await handler(mockReq, mockRes);

      expect(
        mockGenieService.genieGetMessageAttachmentQueryResult,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          spaceId: "test-space-id",
          conversationId: "conv-123",
          messageId: "msg-1",
          attachmentId: "att-1",
        }),
      );

      const writeCalls = mockRes.write.mock.calls.map((call: any[]) => call[0]);
      const allWritten = writeCalls.join("");

      expect(allWritten).toContain("message_result");
      expect(allWritten).toContain("query_result");
      expect(mockRes.end).toHaveBeenCalled();
    });

    test("should NOT stream query_result events when includeQueryResults is false", async () => {
      mockMessages([
        {
          messageId: "msg-1",
          conversationId: "conv-123",
          spaceId: "test-space-id",
          content: "Results",
          status: "COMPLETED",
          attachments: [
            {
              attachmentId: "att-1",
              attachment: {
                $case: "query",
                query: {
                  title: "Query 1",
                  query: "SELECT 1",
                  statementId: "stmt-1",
                },
              },
            },
          ],
        },
      ]);

      const plugin = new GeniePlugin(config);
      const { router, getHandler } = createMockRouter();

      plugin.injectRoutes(router);

      const handler = getHandler(
        "GET",
        "/:alias/conversations/:conversationId",
      );
      const mockReq = createConversationRequest({
        query: { includeQueryResults: "false" },
      });
      const mockRes = createMockResponse();

      await handler(mockReq, mockRes);

      expect(
        mockGenieService.genieGetMessageAttachmentQueryResult,
      ).not.toHaveBeenCalled();

      const writeCalls = mockRes.write.mock.calls.map((call: any[]) => call[0]);
      const allWritten = writeCalls.join("");

      expect(allWritten).toContain("message_result");
      expect(allWritten).not.toContain("query_result");
      expect(mockRes.end).toHaveBeenCalled();
    });

    test("should fetch only one page and emit history_info with nextPageToken", async () => {
      mockGenieService.genieListConversationMessages.mockResolvedValueOnce({
        messages: [
          {
            messageId: "msg-1",
            conversationId: "conv-123",
            spaceId: "test-space-id",
            content: "Most recent message",
            status: "COMPLETED",
            attachments: [],
          },
        ],
        nextPageToken: "page-2-token",
      });

      const plugin = new GeniePlugin(config);
      const { router, getHandler } = createMockRouter();

      plugin.injectRoutes(router);

      const handler = getHandler(
        "GET",
        "/:alias/conversations/:conversationId",
      );
      const mockReq = createConversationRequest({
        query: { includeQueryResults: "false" },
      });
      const mockRes = createMockResponse();

      await handler(mockReq, mockRes);

      // Should only fetch one page (lazy loading)
      expect(
        mockGenieService.genieListConversationMessages,
      ).toHaveBeenCalledTimes(1);

      expect(
        mockGenieService.genieListConversationMessages,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          spaceId: "test-space-id",
          conversationId: "conv-123",
          pageSize: genieConnectorDefaults.initialPageSize,
        }),
      );

      const writeCalls = mockRes.write.mock.calls.map((call: any[]) => call[0]);
      const allWritten = writeCalls.join("");

      expect(allWritten).toContain("Most recent message");
      // history_info should contain the nextPageToken
      expect(allWritten).toContain("history_info");
      expect(allWritten).toContain("page-2-token");
      expect(mockRes.end).toHaveBeenCalled();
    });

    test("should emit history_info with null nextPageToken when no more pages", async () => {
      mockMessages([
        {
          messageId: "msg-1",
          conversationId: "conv-123",
          spaceId: "test-space-id",
          content: "Only message",
          status: "COMPLETED",
          attachments: [],
        },
      ]);

      const plugin = new GeniePlugin(config);
      const { router, getHandler } = createMockRouter();

      plugin.injectRoutes(router);

      const handler = getHandler(
        "GET",
        "/:alias/conversations/:conversationId",
      );
      const mockReq = createConversationRequest({
        query: { includeQueryResults: "false" },
      });
      const mockRes = createMockResponse();

      await handler(mockReq, mockRes);

      const writeCalls = mockRes.write.mock.calls.map((call: any[]) => call[0]);
      const allWritten = writeCalls.join("");

      expect(allWritten).toContain("history_info");
      // nextPageToken should be null
      expect(allWritten).toContain('"nextPageToken":null');
      expect(mockRes.end).toHaveBeenCalled();
    });

    test("should handle empty conversation", async () => {
      mockMessages([]);

      const plugin = new GeniePlugin(config);
      const { router, getHandler } = createMockRouter();

      plugin.injectRoutes(router);

      const handler = getHandler(
        "GET",
        "/:alias/conversations/:conversationId",
      );
      const mockReq = createConversationRequest();
      const mockRes = createMockResponse();

      await handler(mockReq, mockRes);

      const writeCalls = mockRes.write.mock.calls.map((call: any[]) => call[0]);
      const allWritten = writeCalls.join("");

      expect(allWritten).not.toContain("message_result");
      expect(allWritten).not.toContain("query_result");
      expect(mockRes.end).toHaveBeenCalled();
    });

    test("should yield error event on SDK failure", async () => {
      mockGenieService.genieListConversationMessages.mockRejectedValue(
        new Error("Conversation not found"),
      );

      const plugin = new GeniePlugin(config);
      const { router, getHandler } = createMockRouter();

      plugin.injectRoutes(router);

      const handler = getHandler(
        "GET",
        "/:alias/conversations/:conversationId",
      );
      const mockReq = createConversationRequest();
      const mockRes = createMockResponse();

      await handler(mockReq, mockRes);

      const writeCalls = mockRes.write.mock.calls.map((call: any[]) => call[0]);
      const allWritten = writeCalls.join("");

      expect(allWritten).toContain("error");
      expect(allWritten).toContain("Conversation not found");
      expect(mockRes.end).toHaveBeenCalled();
    });

    test("should fetch query results in parallel for multiple attachments across messages", async () => {
      mockMessages([
        {
          messageId: "msg-1",
          conversationId: "conv-123",
          spaceId: "test-space-id",
          content: "First query",
          status: "COMPLETED",
          attachments: [
            {
              attachmentId: "att-1",
              attachment: {
                $case: "query",
                query: {
                  title: "Query 1",
                  query: "SELECT 1",
                  statementId: "stmt-1",
                },
              },
            },
          ],
        },
        {
          messageId: "msg-2",
          conversationId: "conv-123",
          spaceId: "test-space-id",
          content: "Second query",
          status: "COMPLETED",
          attachments: [
            {
              attachmentId: "att-2",
              attachment: {
                $case: "query",
                query: {
                  title: "Query 2",
                  query: "SELECT 2",
                  statementId: "stmt-2",
                },
              },
            },
          ],
        },
      ]);

      const plugin = new GeniePlugin(config);
      const { router, getHandler } = createMockRouter();

      plugin.injectRoutes(router);

      const handler = getHandler(
        "GET",
        "/:alias/conversations/:conversationId",
      );
      const mockReq = createConversationRequest();
      const mockRes = createMockResponse();

      await handler(mockReq, mockRes);

      expect(
        mockGenieService.genieGetMessageAttachmentQueryResult,
      ).toHaveBeenCalledTimes(2);

      expect(
        mockGenieService.genieGetMessageAttachmentQueryResult,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          messageId: "msg-1",
          attachmentId: "att-1",
        }),
      );
      expect(
        mockGenieService.genieGetMessageAttachmentQueryResult,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          messageId: "msg-2",
          attachmentId: "att-2",
        }),
      );

      const writeCalls = mockRes.write.mock.calls.map((call: any[]) => call[0]);
      const allWritten = writeCalls.join("");

      const queryResultCount = (
        allWritten.match(/"type":"query_result"/g) || []
      ).length;
      expect(queryResultCount).toBe(2);
      expect(mockRes.end).toHaveBeenCalled();
    });
  });

  describe("error classification", () => {
    test("should return user-friendly message for RESOURCE_DOES_NOT_EXIST error", async () => {
      mockGenieService.genieStartConversation.mockRejectedValue(
        new Error(
          "RESOURCE_DOES_NOT_EXIST: No Genie space found with id test-space-id",
        ),
      );

      const plugin = new GeniePlugin(config);
      const { router, getHandler } = createMockRouter();

      plugin.injectRoutes(router);

      const handler = getHandler("POST", "/:alias/messages");
      const mockReq = createMockRequest({
        params: { alias: "myspace" },
        body: { content: "test question" },
        headers: {
          "x-forwarded-access-token": "user-token",
          "x-forwarded-user": "user-1",
        },
      });
      const mockRes = createMockResponse();

      await handler(mockReq, mockRes);

      const writeCalls = mockRes.write.mock.calls.map((call: any[]) => call[0]);
      const allWritten = writeCalls.join("");

      expect(allWritten).toContain(
        "You don't have access to this Genie Space.",
      );
      expect(mockRes.end).toHaveBeenCalled();
    });

    test("should return user-friendly message for FAILED state error (table access denied)", async () => {
      mockGenieService.genieStartConversation.mockRejectedValue(
        new Error(
          "failed to reach COMPLETED state, got FAILED: [object Object]",
        ),
      );

      const plugin = new GeniePlugin(config);
      const { router, getHandler } = createMockRouter();

      plugin.injectRoutes(router);

      const handler = getHandler("POST", "/:alias/messages");
      const mockReq = createMockRequest({
        params: { alias: "myspace" },
        body: { content: "test question" },
        headers: {
          "x-forwarded-access-token": "user-token",
          "x-forwarded-user": "user-1",
        },
      });
      const mockRes = createMockResponse();

      await handler(mockReq, mockRes);

      const writeCalls = mockRes.write.mock.calls.map((call: any[]) => call[0]);
      const allWritten = writeCalls.join("");

      expect(allWritten).toContain(
        "You may not have access to the data tables. Please verify your table permissions.",
      );
      expect(mockRes.end).toHaveBeenCalled();
    });

    test("should return user-friendly message for RESOURCE_DOES_NOT_EXIST on getConversation", async () => {
      mockGenieService.genieListConversationMessages.mockRejectedValue(
        new Error(
          "RESOURCE_DOES_NOT_EXIST: No Genie space found with id test-space-id",
        ),
      );

      const plugin = new GeniePlugin(config);
      const { router, getHandler } = createMockRouter();

      plugin.injectRoutes(router);

      const handler = getHandler(
        "GET",
        "/:alias/conversations/:conversationId",
      );
      const mockReq = createMockRequest({
        params: { alias: "myspace", conversationId: "conv-123" },
        query: {},
        headers: {
          "x-forwarded-access-token": "user-token",
          "x-forwarded-user": "user-1",
        },
      });
      const mockRes = createMockResponse();

      await handler(mockReq, mockRes);

      const writeCalls = mockRes.write.mock.calls.map((call: any[]) => call[0]);
      const allWritten = writeCalls.join("");

      expect(allWritten).toContain(
        "You don't have access to this Genie Space.",
      );
      expect(mockRes.end).toHaveBeenCalled();
    });
  });

  describe("default spaces from DATABRICKS_GENIE_SPACE_ID", () => {
    test("should use env var as default space when spaces is omitted", async () => {
      process.env.DATABRICKS_GENIE_SPACE_ID = "env-space-id";

      const plugin = new GeniePlugin({ timeout: 5000 });
      const { router, getHandler } = createMockRouter();

      plugin.injectRoutes(router);

      const handler = getHandler("POST", "/:alias/messages");
      const mockReq = createMockRequest({
        params: { alias: "default" },
        body: { content: "test question" },
        headers: {
          "x-forwarded-access-token": "user-token",
          "x-forwarded-user": "user-1",
        },
      });
      const mockRes = createMockResponse();

      await handler(mockReq, mockRes);

      expect(mockRes.status).not.toHaveBeenCalledWith(404);
      expect(mockGenieService.genieStartConversation).toHaveBeenCalledWith(
        expect.objectContaining({
          spaceId: "env-space-id",
          content: "test question",
        }),
      );

      delete process.env.DATABRICKS_GENIE_SPACE_ID;
    });

    test("should 404 for any alias when spaces is omitted and env var is unset", async () => {
      delete process.env.DATABRICKS_GENIE_SPACE_ID;

      const plugin = new GeniePlugin({ timeout: 5000 });
      const { router, getHandler } = createMockRouter();

      plugin.injectRoutes(router);

      const handler = getHandler("POST", "/:alias/messages");
      const mockReq = createMockRequest({
        params: { alias: "default" },
        body: { content: "test question" },
        headers: {
          "x-forwarded-access-token": "user-token",
          "x-forwarded-user": "user-1",
        },
      });
      const mockRes = createMockResponse();

      await handler(mockReq, mockRes);

      expect(mockRes.status).toHaveBeenCalledWith(404);
      expect(mockRes.json).toHaveBeenCalledWith({
        error: "Unknown space alias: default",
      });
    });

    test("should throw at construction when an alias maps to undefined (e.g. unset process.env.X)", () => {
      // The IGenieConfig.spaces type accepts `string | undefined` so callers
      // can pass process.env values directly without a TS hoist-and-narrow,
      // but a missing env var is a code error — fail fast at construction
      // with a clear message rather than letting it surface as a 404 later.
      delete process.env.DATABRICKS_GENIE_SPACE_ID;

      expect(
        () =>
          new GeniePlugin({
            timeout: 5000,
            spaces: { wanderbricks: process.env.DATABRICKS_GENIE_SPACE_ID },
          }),
      ).toThrow(/"wanderbricks".*missing/i);
    });

    test("should throw at construction when an alias maps to an empty string", () => {
      // `process.env.X ?? ""` is a common pattern; treat it the same as
      // an undefined value rather than letting an empty ID hit the API.
      expect(
        () =>
          new GeniePlugin({
            timeout: 5000,
            spaces: { wanderbricks: "" },
          }),
      ).toThrow(/"wanderbricks".*missing/i);
    });

    test("should list all missing aliases in the construction error", () => {
      delete process.env.DATABRICKS_GENIE_SPACE_ID;

      expect(
        () =>
          new GeniePlugin({
            timeout: 5000,
            spaces: {
              foo: undefined,
              bar: "valid-id",
              baz: undefined,
            },
          }),
      ).toThrow(/"foo".*"baz"/);
    });
  });

  describe("getConversation with pageToken", () => {
    test("should pass pageToken through to streamConversation", async () => {
      mockGenieService.genieListConversationMessages.mockResolvedValueOnce({
        messages: [
          {
            messageId: "msg-old-1",
            conversationId: "conv-123",
            spaceId: "test-space-id",
            content: "Older message",
            status: "COMPLETED",
            attachments: [],
          },
        ],
        nextPageToken: "next-token-abc",
      });

      const plugin = new GeniePlugin(config);
      const { router, getHandler } = createMockRouter();

      plugin.injectRoutes(router);

      const handler = getHandler(
        "GET",
        "/:alias/conversations/:conversationId",
      );
      const mockReq = createMockRequest({
        params: { alias: "myspace", conversationId: "conv-123" },
        query: { pageToken: "some-page-token" },
        headers: {
          "x-forwarded-access-token": "user-token",
          "x-forwarded-user": "user-1",
        },
      });
      const mockRes = createMockResponse();

      await handler(mockReq, mockRes);

      expect(
        mockGenieService.genieListConversationMessages,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          spaceId: "test-space-id",
          conversationId: "conv-123",
          pageToken: "some-page-token",
        }),
      );

      const writeCalls = mockRes.write.mock.calls.map((call: any[]) => call[0]);
      const allWritten = writeCalls.join("");

      expect(allWritten).toContain("Older message");
      expect(allWritten).toContain("history_info");
      expect(allWritten).toContain("next-token-abc");
      expect(mockRes.end).toHaveBeenCalled();
    });

    test("should yield error event when paginated request fails", async () => {
      mockGenieService.genieListConversationMessages.mockRejectedValue(
        new Error("Page token expired"),
      );

      const plugin = new GeniePlugin(config);
      const { router, getHandler } = createMockRouter();

      plugin.injectRoutes(router);

      const handler = getHandler(
        "GET",
        "/:alias/conversations/:conversationId",
      );
      const mockReq = createMockRequest({
        params: { alias: "myspace", conversationId: "conv-123" },
        query: { pageToken: "expired-token" },
        headers: {
          "x-forwarded-access-token": "user-token",
          "x-forwarded-user": "user-1",
        },
      });
      const mockRes = createMockResponse();

      await handler(mockReq, mockRes);

      const writeCalls = mockRes.write.mock.calls.map((call: any[]) => call[0]);
      const allWritten = writeCalls.join("");

      expect(allWritten).toContain("error");
      expect(allWritten).toContain("Page token expired");
      expect(mockRes.end).toHaveBeenCalled();
    });
  });

  describe("SSE reconnection streamId", () => {
    let executeStreamSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      executeStreamSpy = vi.spyOn(Plugin.prototype as any, "executeStream");
      executeStreamSpy.mockResolvedValue(undefined);
    });

    afterEach(() => {
      executeStreamSpy.mockRestore();
    });

    test("sendMessage should use requestId query param as streamId", async () => {
      const plugin = new GeniePlugin(config);
      const { router, getHandler } = createMockRouter();

      plugin.injectRoutes(router);

      const handler = getHandler("POST", "/:alias/messages");
      const mockReq = createMockRequest({
        params: { alias: "myspace" },
        query: { requestId: "req-uuid-123" },
        body: {
          content: "follow-up question",
          conversationId: "conv-42",
        },
        headers: {
          "x-forwarded-access-token": "user-token",
          "x-forwarded-user": "user-1",
        },
      });
      const mockRes = createMockResponse();

      await handler(mockReq, mockRes);

      expect(executeStreamSpy).toHaveBeenCalledWith(
        mockRes,
        expect.any(Function),
        expect.objectContaining({
          stream: expect.objectContaining({
            streamId: "req-uuid-123",
            bufferSize: 100,
          }),
        }),
      );
    });

    test("sendMessage without requestId should generate a random streamId", async () => {
      const plugin = new GeniePlugin(config);
      const { router, getHandler } = createMockRouter();

      plugin.injectRoutes(router);

      const handler = getHandler("POST", "/:alias/messages");
      const mockReq = createMockRequest({
        params: { alias: "myspace" },
        body: { content: "new question" },
        headers: {
          "x-forwarded-access-token": "user-token",
          "x-forwarded-user": "user-1",
        },
      });
      const mockRes = createMockResponse();

      await handler(mockReq, mockRes);

      expect(executeStreamSpy).toHaveBeenCalledWith(
        mockRes,
        expect.any(Function),
        expect.objectContaining({
          stream: expect.objectContaining({
            streamId: expect.stringMatching(
              /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
            ),
            bufferSize: 100,
          }),
        }),
      );
    });

    test("getConversation should use requestId query param as streamId", async () => {
      const plugin = new GeniePlugin(config);
      const { router, getHandler } = createMockRouter();

      plugin.injectRoutes(router);

      const handler = getHandler(
        "GET",
        "/:alias/conversations/:conversationId",
      );
      const mockReq = createMockRequest({
        params: { alias: "myspace", conversationId: "conv-99" },
        query: { requestId: "req-uuid-456" },
        headers: {
          "x-forwarded-access-token": "user-token",
          "x-forwarded-user": "user-1",
        },
      });
      const mockRes = createMockResponse();

      await handler(mockReq, mockRes);

      expect(executeStreamSpy).toHaveBeenCalledWith(
        mockRes,
        expect.any(Function),
        expect.objectContaining({
          stream: expect.objectContaining({
            streamId: "req-uuid-456",
            bufferSize: 100,
          }),
        }),
      );
    });
  });
  describe("agent mode", () => {
    const userHeaders = {
      "x-forwarded-access-token": "user-token",
      "x-forwarded-user": "user-1",
    };

    function agentTurn(): Response {
      const events = [
        {
          type: "response.created",
          response: { id: "agent-msg", conversation_id: "agent-conv" },
        },
        {
          type: "response.output_item.done",
          item: {
            type: "reasoning",
            content: [{ type: "reasoning_text", text: "Counting franchises." }],
          },
        },
        {
          type: "response.output_item.done",
          item: {
            type: "message",
            role: "assistant",
            content: [{ type: "output_text", text: "Japan has the most." }],
          },
        },
        { type: "response.completed", response: { id: "agent-msg" } },
      ];
      return new Response(
        events.map((e) => `data:${JSON.stringify(e)}\n\n`).join(""),
      );
    }

    test("defines tools for agent aliases", () => {
      const plugin = new GeniePlugin({
        ...config,
        agents: { analyst: "agent-space-id" },
      });
      const names = plugin.getAgentTools().map((t) => t.name);

      expect(names).toContain("analyst.sendMessage");
      expect(names).toContain("analyst.getConversation");
      expect(names).toHaveLength(6);
    });

    test("throws at construction when an alias is both a space and an agent", () => {
      expect(
        () =>
          new GeniePlugin({ ...config, agents: { myspace: "agent-space-id" } }),
      ).toThrow(/"myspace" configured in both `spaces` and `agents`/);
    });

    test("throws at construction when an agent id is missing", () => {
      expect(
        () => new GeniePlugin({ ...config, agents: { analyst: undefined } }),
      ).toThrow(/alias "analyst" was configured with a missing Genie Space ID/);
    });

    test("sends messages to the agent responses endpoint", async () => {
      const plugin = new GeniePlugin({
        ...config,
        agents: { analyst: "agent-space-id" },
      });
      const { router, getHandler } = createMockRouter();
      plugin.injectRoutes(router);
      mockRequest.mockResolvedValue(agentTurn());
      mockGenieService.register("agent-conv", "agent-msg");

      const mockRes = createMockResponse();
      await getHandler("POST", "/:alias/messages")(
        createMockRequest({
          params: { alias: "analyst" },
          body: { content: "Franchises by country?" },
          headers: userHeaders,
        }),
        mockRes,
      );

      expect(mockGenieService.genieStartConversation).not.toHaveBeenCalled();
      expect(mockRequest).toHaveBeenCalledWith(
        expect.objectContaining({
          method: "POST",
          path: "/api/2.0/genie/agents/agent-space-id/responses",
        }),
      );
      const stream = expectStream(mockRes);
      await stream.toEmit("message_start", "reasoning", "message_result");
      const events = await stream.collect();
      expect(events.find((e) => e.type === "message_result")).toMatchObject({
        message: {
          reasoning: ["Counting franchises."],
          attachments: [{ text: { content: "Japan has the most." } }],
        },
      });
    });

    test("reads agent conversation history with the items endpoint", async () => {
      const plugin = new GeniePlugin({
        ...config,
        agents: { analyst: "agent-space-id" },
      });
      const { router, getHandler } = createMockRouter();
      plugin.injectRoutes(router);
      mockGenieService.genieListConversationMessages.mockResolvedValue({
        messages: [],
      });
      mockRequest.mockResolvedValue(Response.json({ data: [] }));

      await getHandler("GET", "/:alias/conversations/:conversationId")(
        createMockRequest({
          params: { alias: "analyst", conversationId: "agent-conv" },
          headers: userHeaders,
        }),
        createMockResponse(),
      );

      expect(mockRequest).toHaveBeenCalledWith(
        expect.objectContaining({
          path: "/api/2.0/genie/agents/agent-space-id/conversations/agent-conv/items",
        }),
      );
    });

    test("chat aliases keep using the chat API", async () => {
      const plugin = new GeniePlugin({
        ...config,
        agents: { analyst: "agent-space-id" },
      });
      const { router, getHandler } = createMockRouter();
      plugin.injectRoutes(router);

      await getHandler("POST", "/:alias/messages")(
        createMockRequest({
          params: { alias: "myspace" },
          body: { content: "Top customers?" },
          headers: userHeaders,
        }),
        createMockResponse(),
      );

      expect(mockGenieService.genieStartConversation).toHaveBeenCalled();
      expect(mockRequest).not.toHaveBeenCalled();
    });
  });

  describe("getVisualization", () => {
    const vizPath =
      "/:alias/conversations/:conversationId/messages/:messageId/attachments/:attachmentId/visualization";

    function vizRequest(params: Record<string, string>) {
      return createMockRequest({
        params: {
          alias: "myspace",
          conversationId: "conv-1",
          messageId: "msg-1",
          attachmentId: "viz-1_output",
          ...params,
        },
        headers: {
          "x-forwarded-access-token": "user-token",
          "x-forwarded-user": "user-1",
        },
      });
    }

    // A real Writable, so the handler can pipe the PNG into it.
    function streamResponse() {
      const res: any = new PassThrough();
      res.status = vi.fn().mockReturnValue(res);
      res.json = vi.fn().mockReturnValue(res);
      res.setHeader = vi.fn().mockReturnValue(res);
      return res;
    }

    async function readAll(res: PassThrough): Promise<Buffer> {
      const chunks: Buffer[] = [];
      for await (const chunk of res) chunks.push(chunk as Buffer);
      return Buffer.concat(chunks);
    }

    test("streams the PNG Genie rendered for the attachment", async () => {
      const plugin = new GeniePlugin(config);
      const { router, getHandler } = createMockRouter();
      plugin.injectRoutes(router);
      const png = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
      mockGenieService.downloadMessageAttachmentVisualization.mockResolvedValue(
        {
          contents: new Response(png).body,
        },
      );
      const res = streamResponse();

      await getHandler("GET", vizPath)(vizRequest({}), res);

      expect(await readAll(res)).toEqual(png);
      expect(res.setHeader).toHaveBeenCalledWith("Content-Type", "image/png");
      expect(res.setHeader).toHaveBeenCalledWith(
        "X-Content-Type-Options",
        "nosniff",
      );
      expect(
        mockGenieService.downloadMessageAttachmentVisualization,
      ).toHaveBeenCalledWith(
        {
          name: "spaces/test-space-id/conversations/conv-1/messages/msg-1/attachments/viz-1_output",
        },
        expect.anything(),
      );
    });

    test("cancels the download when the client goes away", async () => {
      const plugin = new GeniePlugin(config);
      const { router, getHandler } = createMockRouter();
      plugin.injectRoutes(router);
      const cancel = vi.fn();
      mockGenieService.downloadMessageAttachmentVisualization.mockResolvedValue(
        {
          // Sends one chunk, then stalls like a slow upstream.
          contents: new ReadableStream({
            start(controller) {
              controller.enqueue(new Uint8Array([0x89]));
            },
            cancel,
          }),
        },
      );
      const res = streamResponse();
      res.once("data", () => res.destroy());

      await getHandler("GET", vizPath)(vizRequest({}), res);

      expect(cancel).toHaveBeenCalled();
    });

    test("returns 400 for ids that could change the resource path", async () => {
      const plugin = new GeniePlugin(config);
      const { router, getHandler } = createMockRouter();
      plugin.injectRoutes(router);
      const res = streamResponse();

      await getHandler("GET", vizPath)(
        vizRequest({ attachmentId: "../../x" }),
        res,
      );

      expect(res.status).toHaveBeenCalledWith(400);
      expect(
        mockGenieService.downloadMessageAttachmentVisualization,
      ).not.toHaveBeenCalled();
    });

    test("returns 404 for an unknown alias", async () => {
      const plugin = new GeniePlugin(config);
      const { router, getHandler } = createMockRouter();
      plugin.injectRoutes(router);
      const res = streamResponse();

      await getHandler("GET", vizPath)(vizRequest({ alias: "unknown" }), res);

      expect(res.status).toHaveBeenCalledWith(404);
    });

    test("passes on Genie's status when the attachment isn't a visualization", async () => {
      const plugin = new GeniePlugin(config);
      const { router, getHandler } = createMockRouter();
      plugin.injectRoutes(router);
      mockGenieService.downloadMessageAttachmentVisualization.mockRejectedValue(
        Object.assign(new Error(""), { statusCode: 404 }),
      );
      const res = streamResponse();

      await getHandler("GET", vizPath)(vizRequest({}), res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({
        error: "Visualization not available",
      });
    });
  });
});
