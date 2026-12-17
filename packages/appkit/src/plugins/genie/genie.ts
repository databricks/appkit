import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";

import type express from "express";
import type {
  AgentToolDefinition,
  IAppRouter,
  StreamExecutionSettings,
  ToolProvider,
} from "shared";
import { z } from "zod";

import { GenieConnector, isGenieId } from "../../connectors";
import { getWorkspaceClient } from "../../context";
import { buildToolkitEntries } from "../../core/agent/build-toolkit";
import {
  defineTool,
  executeFromRegistry,
  type ToolRegistry,
  toolsFromRegistry,
} from "../../core/agent/tools/define-tool";
import { toOutputJSONSchema } from "../../core/agent/tools/json-schema";
import { createLogger } from "../../logging";
import { Plugin, toPlugin } from "../../plugin";
import { defineManifest } from "../../registry";
import { genieStreamDefaults } from "./defaults";
import manifest from "./manifest.json";
import type {
  GenieConversationHistoryResponse,
  GenieSendMessageRequest,
  GenieStreamEvent,
  IGenieConfig,
} from "./types";

const logger = createLogger("genie");

// What `<space>.sendMessage` (the stream's events) and `.getConversation` return.
const genieSendMessageOutput = z.array(z.looseObject({ type: z.string() }));
const genieConversationOutput = z.looseObject({
  conversationId: z.string(),
  spaceId: z.string(),
  messages: z.array(z.looseObject({})),
});

export class GeniePlugin extends Plugin implements ToolProvider {
  static manifest = defineManifest<"genie">(manifest);

  protected static description =
    "AI/BI Genie space integration for natural language data queries";
  declare protected config: IGenieConfig;

  private readonly genieConnector: GenieConnector;
  private tools: ToolRegistry = {};

  constructor(config: IGenieConfig) {
    super(config);
    this.config = {
      ...config,
      spaces: config.spaces ?? this.defaultSpaces(),
    };
    this.genieConnector = new GenieConnector({
      timeout: this.config.timeout,
      maxMessages: 200,
    });

    const spaces = this.config.spaces ?? {};
    const agents = this.config.agents ?? {};
    const missingAliases = [
      ...Object.entries(spaces),
      ...Object.entries(agents),
    ]
      .filter(([, id]) => !id)
      .map(([alias]) => alias);
    if (missingAliases.length > 0) {
      const plural = missingAliases.length > 1;
      throw new Error(
        `GeniePlugin: space ${plural ? "aliases" : "alias"} ${missingAliases
          .map((a) => `"${a}"`)
          .join(
            ", ",
          )} ${plural ? "were" : "was"} configured with a missing Genie Space ID. ` +
          "This usually means an environment variable used to populate the config is unset. " +
          "Set the env var, or remove the alias from the config.",
      );
    }

    const sharedAliases = Object.keys(agents).filter((alias) =>
      Object.hasOwn(spaces, alias),
    );
    if (sharedAliases.length > 0) {
      throw new Error(
        `GeniePlugin: ${sharedAliases.map((a) => `"${a}"`).join(", ")} ` +
          "configured in both `spaces` and `agents`. An alias is either a chat space or an agent; " +
          "use a different alias for the agent.",
      );
    }

    for (const alias of [...Object.keys(spaces), ...Object.keys(agents)]) {
      Object.assign(this.tools, this._defineSpaceTools(alias));
    }
  }

  /**
   * Builds the registry entries for a single Genie space alias.
   * One set of tools per configured space, keyed by `${alias}.${method}`.
   */
  private _defineSpaceTools(alias: string): ToolRegistry {
    return {
      [`${alias}.sendMessage`]: defineTool({
        description: `Send a natural language question to the Genie space "${alias}" and get data analysis results`,
        schema: z.object({
          content: z.string().describe("The natural language question to ask"),
          conversationId: z
            .string()
            .optional()
            .describe(
              "Optional conversation ID to continue an existing conversation",
            ),
        }),
        outputSchema: toOutputJSONSchema(genieSendMessageOutput),
        annotations: { effect: "read", requiresUserContext: true },
        execute: async (args, signal) => {
          const events: GenieStreamEvent[] = [];
          for await (const event of this.sendMessage(
            alias,
            args.content,
            args.conversationId,
            { signal },
          )) {
            events.push(event);
          }
          return events;
        },
      }),
      [`${alias}.getConversation`]: defineTool({
        description: `Retrieve the conversation history from the Genie space "${alias}"`,
        schema: z.object({
          conversationId: z
            .string()
            .describe("The conversation ID to retrieve"),
        }),
        outputSchema: toOutputJSONSchema(genieConversationOutput),
        annotations: { effect: "read", requiresUserContext: true },
        autoInheritable: true,
        execute: (args, signal) =>
          this.getConversation(alias, args.conversationId, signal),
      }),
    };
  }

  private defaultSpaces(): Record<string, string | undefined> {
    const spaceId = process.env.DATABRICKS_GENIE_SPACE_ID;
    return spaceId ? { default: spaceId } : {};
  }

  private resolveSpaceId(alias: string): string | null {
    return this.config.spaces?.[alias] ?? this.config.agents?.[alias] ?? null;
  }

  /** Whether the alias uses Genie agent mode (an `agents` entry). */
  private isAgent(alias: string): boolean {
    return Object.hasOwn(this.config.agents ?? {}, alias);
  }

  /**
   * Every route runs on behalf of the requesting user, whatever auth mode the
   * genie_space resource is bound with. That is why manifest.json declares the
   * plugin-level `scopes: ["genie"]`: the user token always needs the genie
   * scope, even when the space is bound to the service principal. If these
   * routes ever follow the resource's auth mode (as analytics does with
   * `.obo.sql`), drop that plugin-level scope and let the resource-level scope
   * from SCOPE_BY_TYPE cover it.
   */
  injectRoutes(router: IAppRouter) {
    this.route(router, {
      name: "sendMessage",
      method: "post",
      path: "/:alias/messages",
      handler: async (req: express.Request, res: express.Response) => {
        await this._asUserScoped(req)._handleSendMessage(req, res);
      },
    });

    this.route(router, {
      name: "getConversation",
      method: "get",
      path: "/:alias/conversations/:conversationId",
      handler: async (req: express.Request, res: express.Response) => {
        await this._asUserScoped(req)._handleGetConversation(req, res);
      },
    });

    this.route(router, {
      name: "getMessage",
      method: "get",
      path: "/:alias/conversations/:conversationId/messages/:messageId",
      handler: async (req: express.Request, res: express.Response) => {
        await this._asUserScoped(req)._handleGetMessage(req, res);
      },
    });

    this.route(router, {
      name: "getVisualization",
      method: "get",
      path: "/:alias/conversations/:conversationId/messages/:messageId/attachments/:attachmentId/visualization",
      handler: async (req: express.Request, res: express.Response) => {
        await this._asUserScoped(req)._handleGetVisualization(req, res);
      },
    });
  }

  async _handleSendMessage(
    req: express.Request,
    res: express.Response,
  ): Promise<void> {
    const { alias } = req.params;
    const spaceId = this.resolveSpaceId(alias);

    if (!spaceId) {
      res.status(404).json({ error: `Unknown space alias: ${alias}` });
      return;
    }

    const { content, conversationId } = req.body as GenieSendMessageRequest;

    if (!content) {
      res.status(400).json({ error: "content is required" });
      return;
    }

    logger.debug(
      "Sending message to space %s (alias=%s, conversationId=%s)",
      spaceId,
      alias,
      conversationId ?? "new",
    );

    const timeout = this.config.timeout ?? 120_000;
    const requestId =
      (typeof req.query.requestId === "string" && req.query.requestId) ||
      randomUUID();

    const streamSettings: StreamExecutionSettings = {
      ...genieStreamDefaults,
      default: {
        ...genieStreamDefaults.default,
        timeout,
      },
      stream: {
        ...genieStreamDefaults.stream,
        streamId: requestId,
      },
    };

    const workspaceClient = getWorkspaceClient();

    await this.executeStream<GenieStreamEvent>(
      res,
      (signal) =>
        this.isAgent(alias)
          ? this.genieConnector.streamAgentResponse(
              workspaceClient,
              spaceId,
              content,
              conversationId,
              { timeout, signal },
            )
          : this.genieConnector.streamSendMessage(
              workspaceClient,
              spaceId,
              content,
              conversationId,
              { timeout, signal },
            ),
      streamSettings,
    );
  }

  async _handleGetConversation(
    req: express.Request,
    res: express.Response,
  ): Promise<void> {
    const { alias, conversationId } = req.params;
    const spaceId = this.resolveSpaceId(alias);

    if (!spaceId) {
      res.status(404).json({ error: `Unknown space alias: ${alias}` });
      return;
    }

    const includeQueryResults = req.query.includeQueryResults !== "false";
    const pageToken =
      typeof req.query.pageToken === "string" ? req.query.pageToken : undefined;
    const requestId =
      (typeof req.query.requestId === "string" && req.query.requestId) ||
      randomUUID();

    logger.debug(
      "Fetching conversation %s from space %s (alias=%s, includeQueryResults=%s, pageToken=%s)",
      conversationId,
      spaceId,
      alias,
      includeQueryResults,
      pageToken ?? "none",
    );

    const streamSettings: StreamExecutionSettings = {
      ...genieStreamDefaults,
      stream: {
        ...genieStreamDefaults.stream,
        streamId: requestId,
      },
    };

    const workspaceClient = getWorkspaceClient();

    await this.executeStream<GenieStreamEvent>(
      res,
      (signal) =>
        this.genieConnector.streamConversation(
          workspaceClient,
          spaceId,
          conversationId,
          {
            includeQueryResults,
            pageToken,
            signal,
            agent: this.isAgent(alias),
          },
        ),
      streamSettings,
    );
  }

  async _handleGetMessage(
    req: express.Request,
    res: express.Response,
  ): Promise<void> {
    const { alias, conversationId, messageId } = req.params;
    const spaceId = this.resolveSpaceId(alias);

    if (!spaceId) {
      res.status(404).json({ error: `Unknown space alias: ${alias}` });
      return;
    }

    const requestId =
      (typeof req.query.requestId === "string" && req.query.requestId) ||
      randomUUID();

    logger.debug(
      "Polling message %s in conversation %s from space %s (alias=%s)",
      messageId,
      conversationId,
      spaceId,
      alias,
    );

    const timeout = this.config.timeout ?? 120_000;
    const streamSettings: StreamExecutionSettings = {
      ...genieStreamDefaults,
      default: {
        ...genieStreamDefaults.default,
        timeout,
      },
      stream: {
        ...genieStreamDefaults.stream,
        streamId: requestId,
      },
    };

    const workspaceClient = getWorkspaceClient();

    await this.executeStream<GenieStreamEvent>(
      res,
      (signal) =>
        this.genieConnector.streamGetMessage(
          workspaceClient,
          spaceId,
          conversationId,
          messageId,
          { timeout, signal, agent: this.isAgent(alias) },
        ),
      streamSettings,
    );
  }

  /** Streams the PNG Genie rendered for a visualization attachment, so the UI can show it in an `<img>`. */
  async _handleGetVisualization(
    req: express.Request,
    res: express.Response,
  ): Promise<void> {
    const { alias, conversationId, messageId, attachmentId } = req.params;
    const spaceId = this.resolveSpaceId(alias);

    if (!spaceId) {
      res.status(404).json({ error: `Unknown space alias: ${alias}` });
      return;
    }
    if (![conversationId, messageId, attachmentId].every(isGenieId)) {
      res
        .status(400)
        .json({ error: "Invalid conversation, message or attachment id" });
      return;
    }

    const workspaceClient = getWorkspaceClient();
    const result = await this.execute(
      (signal) =>
        this.genieConnector.downloadVisualization(
          workspaceClient,
          spaceId,
          conversationId,
          messageId,
          attachmentId,
          signal,
        ),
      { default: genieStreamDefaults.default },
    );

    if (!result.ok) {
      // The SDK leaves the message empty for Genie's `{"error": {...}}` bodies.
      res
        .status(result.status)
        .json({ error: result.message || "Visualization not available" });
      return;
    }

    res.setHeader("Content-Type", "image/png");
    res.setHeader("X-Content-Type-Options", "nosniff");
    // The chart of a completed message never changes.
    res.setHeader("Cache-Control", "private, max-age=3600");
    if (!result.data) {
      res.end();
      return;
    }
    try {
      // Unlike pipe(), pipeline() also cancels the download when the client goes away.
      await pipeline(Readable.fromWeb(result.data as NodeReadableStream), res);
    } catch (error) {
      if (
        (error as NodeJS.ErrnoException).code !== "ERR_STREAM_PREMATURE_CLOSE"
      ) {
        logger.error("Visualization stream error: %O", error);
      }
    }
  }

  async getConversation(
    alias: string,
    conversationId: string,
    signal?: AbortSignal,
  ): Promise<GenieConversationHistoryResponse> {
    // Honour an already-cancelled stream before paying any I/O cost. The
    // underlying connector's pagination loop is signal-agnostic today, so
    // this catches the common case (tool dispatched after the user
    // cancelled) without a deeper connector change.
    signal?.throwIfAborted();
    const spaceId = this.resolveSpaceId(alias);

    if (!spaceId) {
      throw new Error(`Unknown space alias: ${alias}`);
    }

    const workspaceClient = getWorkspaceClient();

    return this.genieConnector.getConversation(
      workspaceClient,
      spaceId,
      conversationId,
      { agent: this.isAgent(alias) },
    );
  }

  /**
   * Send a message and consume events as a stream (message_start, status,
   * message_result, query_result, error).
   */
  async *sendMessage(
    alias: string,
    content: string,
    conversationId?: string,
    options?: { timeout?: number; signal?: AbortSignal },
  ): AsyncGenerator<GenieStreamEvent> {
    options?.signal?.throwIfAborted();
    const spaceId = this.resolveSpaceId(alias);
    if (!spaceId) {
      throw new Error(`Unknown space alias: ${alias}`);
    }
    const workspaceClient = getWorkspaceClient();
    const timeout = options?.timeout ?? this.config.timeout ?? 120_000;
    if (this.isAgent(alias)) {
      yield* this.genieConnector.streamAgentResponse(
        workspaceClient,
        spaceId,
        content,
        conversationId,
        { timeout, signal: options?.signal },
      );
      return;
    }
    yield* this.genieConnector.streamSendMessage(
      workspaceClient,
      spaceId,
      content,
      conversationId,
      { timeout, signal: options?.signal },
    );
  }

  async shutdown(): Promise<void> {
    this.streamManager.abortAll();
  }

  getAgentTools(): AgentToolDefinition[] {
    return toolsFromRegistry(this.tools);
  }

  async executeAgentTool(
    name: string,
    args: unknown,
    signal?: AbortSignal,
  ): Promise<unknown> {
    return executeFromRegistry(this.tools, name, args, signal);
  }

  toolkit(opts?: import("../../core/agent/types").ToolkitOptions) {
    return buildToolkitEntries(this.name, this.tools, opts);
  }

  exports() {
    return {
      sendMessage: this.sendMessage,
      getConversation: this.getConversation,
    };
  }
}

/**
 * @internal
 */
export const genie = toPlugin(GeniePlugin);
