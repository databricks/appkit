import {
  connectorWire,
  type ConnectorRead,
  type ConnectorName,
  type ConnectorFailure,
} from "shared";
import { z } from "zod";

import { readSseEvents } from "../../stream/sse-reader";
import type { ManagedEndpoint } from "./managed-endpoint";

const services: Record<ConnectorName, string> = {
  asana: "asana",
  box: "box",
  github: "github",
  gmail: "gmail",
  googleCalendar: "google_calendar",
  googleDrive: "google_drive",
  microsoft365: "microsoft_365",
  powerBi: "powerbi",
  salesforce: "salesforce",
  slack: "slack",
  tableau: "tableau",
  workiq: "workiq",
};
function serviceName(name: ConnectorName) {
  return "system.ai." + services[connectorWire.connectorName.parse(name)];
}
export const readTools: Record<ConnectorRead, string> = {
  "gmail.search": "gmail_search",
  "googleCalendar.listEvents": "calendar_event_list",
  "github.searchRepositories": "search_repositories",
  "github.getContents": "get_file_contents",
  "github.listBranches": "list_branches",
  "github.listCommits": "list_commits",
  "github.listPullRequests": "list_pull_requests",
  "googleDrive.listRecent": "google_drive_list_recent",
};
export const limit = 10;
const objectSchema = z.record(z.string(), z.json());
export type ToolArguments = z.output<typeof objectSchema>;
export type ToolRead<I extends ToolArguments, O> = {
  name: string;
  input: z.ZodType<I>;
  output: z.ZodType<O>;
  arguments: I;
};
const listing = z.object({
  tools: z.array(
    z
      .object({
        name: z.string().min(1),
        inputSchema: objectSchema.nullish().transform((value) => value ?? null),
        outputSchema: objectSchema
          .nullish()
          .transform((value) => value ?? null),
        annotations: z
          .object({
            readOnlyHint: z.boolean().nullish(),
            destructiveHint: z.boolean().default(false),
          })
          .nullish(),
      })
      .transform((tool) => ({
        name: tool.name,
        inputSchema: tool.inputSchema,
        outputSchema: tool.outputSchema,
        writable: tool.annotations?.readOnlyHint === false,
        readOnly:
          tool.annotations?.readOnlyHint === true &&
          !tool.annotations.destructiveHint,
      })),
  ),
  nextCursor: z
    .string()
    .min(1)
    .nullish()
    .transform((value) => value ?? null),
});
type ToolPage = z.output<typeof listing>;

export function requireReadable(tools: ToolPage["tools"], name: string): void {
  const tool = tools.find((item) => item.name === name);
  if (!tool?.readOnly || tool.inputSchema === null)
    throw new ConnectorError("denied");
}

const toolSuccess = z.object({
  isError: z.literal(false).default(false),
  content: z.array(objectSchema),
  structuredContent: objectSchema.nullish().transform((value) => value ?? null),
});
export type ConnectorToolResult = z.output<typeof toolSuccess>;
export const result = z.object({
  isError: z.literal(false).default(false),
  content: z.tuple([z.object({ type: z.literal("text"), text: z.string() })]),
});
const login = z.object({
  elicitations: z.tuple([
    z.object({ mode: z.literal("url"), url: z.string() }),
  ]),
});

/** Safe for an app to map to a viewer-facing state. Never contains provider data. */
export class ConnectorError extends Error {
  constructor(readonly code: ConnectorFailure["code"]) {
    super(code);
  }
}

export function origin(host: string): string {
  const url = URL.parse(host.includes("://") ? host : "https://" + host);
  if (
    !url ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== "/" ||
    url.protocol !== "https:"
  ) {
    throw new ConnectorError("unavailable");
  }
  return url.origin;
}

async function envelope(
  response: Response,
  id: number | null,
  signal: AbortSignal,
) {
  const rpc = z.union([
    z.object({
      id: z.literal(id),
      error: z.object({ code: z.number(), data: z.unknown().default(null) }),
    }),
    z.object({ id: z.literal(id), result: z.unknown().nonoptional() }),
  ]);
  if (!response.body) throw new ConnectorError("unavailable");
  // Limit the whole stream, including any notifications preceding the reply.
  let remaining = 1024 * 1024;
  const stream = response.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(bytes, controller) {
        remaining -= bytes.byteLength;
        if (remaining < 0) throw new ConnectorError("unavailable");
        controller.enqueue(bytes);
      },
    }),
    { signal },
  );
  const type =
    response.headers
      .get("content-type")
      ?.split(";")
      .at(0)
      ?.trim()
      .toLowerCase() ?? null;
  try {
    if (type === "text/event-stream") {
      for await (const { data } of readSseEvents(stream, signal)) {
        let message: unknown;
        try {
          message = JSON.parse(data);
        } catch {
          continue;
        }
        const frame = rpc.safeParse(message);
        if (frame.success) return frame.data;
      }
      throw new ConnectorError("unavailable");
    }
    const payload: unknown = await new Response(stream).json();
    return rpc.parse(payload);
  } finally {
    // A streaming service may keep the connection open after its reply.
    if (!stream.locked)
      void stream.cancel().catch(() => {
        /* already closed */
      });
  }
}

export type ViewerContext = {
  endpoint: ManagedEndpoint;
  signal: AbortSignal | null;
};

function transport({ endpoint, signal: caller }: ViewerContext, name: string) {
  const loginUrl = new URL("/mcp-service-login", endpoint.workspace);
  loginUrl.searchParams.set("name", name);
  const org = process.env.DATABRICKS_WORKSPACE_ID;
  if (org) loginUrl.searchParams.set("o", org);
  const signInUrl = loginUrl.href;

  // One viewer and one operation per session, including initialize and discovery.
  async function session() {
    const timeout = AbortSignal.timeout(30000);
    const signal = caller ? AbortSignal.any([caller, timeout]) : timeout;
    const headers = new Headers({
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    });
    // A unified workspace host otherwise redirects to workspace selection.
    // Like the sign-in URL, every RPC must target the configured workspace.
    if (org) headers.set("X-Databricks-Org-Id", org);
    const url = await endpoint.authorize(name, headers);
    async function post(
      id: number | null,
      method: string,
      params: object | null,
    ) {
      signal.throwIfAborted();
      const response = await fetch(url, {
        method: "POST",
        headers: new Headers(headers),
        signal,
        redirect: "error",
        body: JSON.stringify({
          jsonrpc: "2.0",
          method,
          id: id ?? undefined,
          params: params ?? undefined,
        }),
      });
      // A runtime can reject an expired viewer handle before MCP sees the
      // request. A valid MCP challenge is handled separately below.
      const unauthorized = endpoint.proxied ? "missing_viewer" : "denied";
      if (
        signal.aborted ||
        id === null ||
        (!response.ok && response.status !== 401)
      ) {
        void response.body?.cancel().catch(() => {
          // Cancellation is best effort; keep the HTTP error classification.
        });
        signal.throwIfAborted();
        if (response.status === 401) throw new ConnectorError(unauthorized);
        if (response.status === 403) throw new ConnectorError("denied");
        if (!response.ok) throw new ConnectorError("unavailable");
        return null;
      }
      const reply = await envelope(response, id, signal).catch(() => {
        signal.throwIfAborted();
        throw new ConnectorError(
          response.status === 401 ? unauthorized : "unavailable",
        );
      });
      signal.throwIfAborted();
      if ("error" in reply) {
        const { code, data } = reply.error;
        if (code === -32006) {
          // A plain 401 can be an expired Databricks identity. Only the
          // gateway's protected-resource challenge indicates provider setup.
          const challenge = response.headers.get("www-authenticate");
          const setup =
            response.status === 401 &&
            challenge?.startsWith('Bearer resource_metadata="');
          throw new ConnectorError(setup ? "needs_login" : "denied");
        }
        if (code === -32042) {
          const challenge = login.safeParse(data);
          if (
            challenge.success &&
            challenge.data.elicitations[0].url === signInUrl
          ) {
            throw new ConnectorError("needs_login");
          }
          throw new ConnectorError("denied");
        }
        throw new ConnectorError(
          [-32002, -32003, -32004, -32007].includes(code)
            ? "denied"
            : "unavailable",
        );
      }
      if (!response.ok) throw new ConnectorError("denied");
      const session = response.headers.get("mcp-session-id");
      if (session) headers.set("Mcp-Session-Id", session);
      return reply.result;
    }
    await post(1, "initialize", {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "databricks-appkit", version: "1.0.0" },
    });
    await post(null, "notifications/initialized", null);
    let nextId = 2;
    async function listTools() {
      const tools: ToolPage["tools"] = [];
      const seen = new Set<string>();
      const cursors = new Set<string>();
      let cursor: string | null = null;
      for (let page = 0; page < 20; page++) {
        const batch: ToolPage = listing.parse(
          await post(nextId++, "tools/list", cursor === null ? {} : { cursor }),
        );
        for (const tool of batch.tools) {
          if (seen.has(tool.name)) throw new ConnectorError("unavailable");
          seen.add(tool.name);
          tools.push(tool);
        }
        cursor = batch.nextCursor;
        if (cursor === null) return tools;
        if (cursors.has(cursor)) break;
        cursors.add(cursor);
      }
      throw new ConnectorError("unavailable");
    }
    function call(tool: string, args: object) {
      return post(nextId++, "tools/call", { name: tool, arguments: args });
    }
    return { listTools, call };
  }
  return { session, signInUrl };
}

export function managedService(
  context: ViewerContext,
  name: ConnectorName,
  toolName: string,
) {
  const client = transport(context, serviceName(name));
  return {
    signInUrl: client.signInUrl,
    async check(...reads: ConnectorRead[]) {
      await sanitized(async () => {
        const tools = await (await client.session()).listTools();
        const expected = reads.length
          ? reads.map((read) => readTools[read])
          : [toolName];
        if (!expected.every((name) => tools.some((tool) => tool.name === name)))
          throw new ConnectorError("unavailable");
      });
    },
    async invoke(args: Record<string, string | number | boolean>) {
      return (await client.session()).call(toolName, args);
    },
  };
}

// Server-only. Callers declare an operation with reviewed schemas in application code.
// The read hint is an additional check, never a substitute for an app or UC permission.
export function managedMcp(context: ViewerContext, name: ConnectorName) {
  const client = transport(context, serviceName(name));
  // Keep discovery and execution in the same viewer session. Never retry a call
  // after dispatch: an interrupted write may already have reached the provider.
  async function execute(tool: string, args: object, mode: "read" | "write") {
    const input = objectSchema.safeParse(args);
    if (!input.success) throw new ConnectorError("invalid_input");
    const session = await client.session();
    const tools = await session.listTools();
    if (mode === "read") requireReadable(tools, tool);
    else {
      const definition = tools.find((candidate) => candidate.name === tool);
      if (!definition?.writable || !definition.inputSchema)
        throw new ConnectorError("denied");
    }
    return toolSuccess.parse(await session.call(tool, input.data));
  }
  return {
    signInUrl: client.signInUrl,
    listTools: () =>
      sanitized(async () => (await client.session()).listTools()),
    execute,
    callTool<I extends ToolArguments, O>(operation: ToolRead<I, O>) {
      return sanitized(async () => {
        const input = operation.input.safeParse(operation.arguments);
        if (!input.success) throw new ConnectorError("invalid_input");
        return operation.output.parse(
          await execute(operation.name, input.data, "read"),
        );
      });
    },
  };
}

export function decodeText(reply: unknown): unknown {
  return JSON.parse(result.parse(reply).content[0].text);
}

/** Parse structured output or one JSON text block, using the app's reviewed response shape. */
export function parseConnectorResult<T>(
  reply: ConnectorToolResult,
  schema: z.ZodType<T>,
): T {
  try {
    return schema.parse(reply.structuredContent ?? decodeText(reply));
  } catch {
    throw new ConnectorError("unavailable");
  }
}

export async function sanitized<T>(action: () => Promise<T>): Promise<T> {
  try {
    return await action();
  } catch (error) {
    if (error instanceof ConnectorError) throw error;
    throw new ConnectorError("unavailable");
  }
}
