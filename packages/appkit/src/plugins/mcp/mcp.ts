import { AsyncLocalStorage } from "node:async_hooks";
import { existsSync } from "node:fs";
import path from "node:path";

import {
  registerAppResource,
  registerAppTool,
  RESOURCE_MIME_TYPE,
} from "@modelcontextprotocol/ext-apps/server";
import { toNodeHandler } from "@modelcontextprotocol/node";
import {
  createMcpHandler,
  fromJsonSchema,
  McpServer,
  type ServerContext,
  type StandardSchemaWithJSON,
} from "@modelcontextprotocol/server";
import type express from "express";
import type { Request, RequestHandler } from "express";
import { type BasePluginConfig, camelToKebab } from "shared";

import packageJson from "../../../package.json";
import { toolFailureMessage } from "../../core/agent/tool-plugins";
import { httpStatusOf } from "../../errors/http-status";
import { createLogger } from "../../logging/logger";
import { Plugin, toPlugin } from "../../plugin";
import { defineManifest } from "../../registry";
import { loadMcpDir } from "./discover";
import { formatIssue, mcpErrorHandler, originGuard } from "./http";
import manifest from "./manifest.json";
import { checkScopes, resolveTools } from "./tools";

type ResolvedTool = ReturnType<typeof resolveTools>[number];
import type { McpPluginConfig } from "./types";
import { checkViews, readView, viewUri } from "./views";

const logger = createLogger("mcp");
const MCP_MD = "server/mcp/mcp.md";
type InternalConfig = McpPluginConfig & { serverName?: string };
export class McpPlugin extends Plugin {
  declare protected config: InternalConfig;
  /** The tools `endpoint()` serves as routes, and their advertised input schemas. */
  private endpoints: {
    tool: ResolvedTool;
    schema: StandardSchemaWithJSON<Record<string, unknown>>;
  }[] = [];

  constructor(config: BasePluginConfig) {
    super(config);
    this.config = config as InternalConfig;
  }
  static manifest = defineManifest<"mcp">(manifest);
  static phase = "deferred" as const;

  async setup(): Promise<void> {
    if (!this.context) throw new Error("MCP plugin requires a plugin context");
    // Discovery is off with mcp({ tools }): say so rather than drop mcp.md's settings silently.
    if (this.config.tools && existsSync(path.join(process.cwd(), MCP_MD)))
      logger.warn(
        `mcp({ tools }) is set, so ${MCP_MD} is ignored: its name, description, allowedOrigins, ` +
          "instructions and tools/queries, and the files in server/mcp/tools/, are not used. " +
          "Set them in mcp({ ... }).",
      );
    const found = this.config.tools
      ? undefined
      : await loadMcpDir(process.cwd());
    const build = this.config.tools ?? found?.tools;
    if (!build) {
      logger.warn(
        "No server/mcp/ folder and no mcp({ tools }): /mcp serves no tools",
      );
      return;
    }
    const name = this.config.serverName ?? found?.name;
    if (!name)
      throw new Error(
        this.config.tools
          ? `MCP server has no name: set mcp({ name }) (${MCP_MD} is not read when mcp({ tools }) is given)`
          : `MCP server has no name: set \`name\` in ${MCP_MD} or mcp({ name })`,
      );
    const description =
      this.config.description ??
      found?.description ??
      process.env.DATABRICKS_APP_NAME;
    const allowedOrigins = this.config.allowedOrigins ?? found?.allowedOrigins;
    const tools = resolveTools(this.context, build);
    await checkScopes(tools);
    const cwd = process.cwd();
    const views = [...new Set(tools.flatMap((tool) => tool.view ?? []))];
    checkViews(cwd, views);
    const store = new AsyncLocalStorage<Request>();
    const descriptors = tools.map((tool) => ({
      tool,
      schema: fromJsonSchema<Record<string, unknown>>(tool.parameters),
    }));
    const factory = () => {
      const server = new McpServer(
        { name, version: packageJson.version, description },
        { instructions: found?.instructions },
      );
      // shortcut: the SDK keeps tools in a plain {} (private field, pinned 2.4.0), so names such as
      // "constructor" collide with Object.prototype; a prototype-free registry serves them. Revisit on SDK upgrade.
      (server as unknown as { _registeredTools: object })._registeredTools =
        Object.create(null);
      for (const view of views)
        registerAppResource(
          server,
          view,
          viewUri(name, view),
          {},
          async () => ({
            contents: [
              {
                uri: viewUri(name, view),
                mimeType: RESOURCE_MIME_TYPE,
                text: await readView(cwd, view),
              },
            ],
          }),
        );
      for (const { tool, schema } of descriptors) {
        const config = {
          description: tool.description,
          inputSchema: schema,
          annotations: tool.annotations,
          outputSchema: tool.outputSchema,
        };
        const handler = (args: Record<string, unknown>, ctx: ServerContext) => {
          const req = store.getStore();
          if (!req) throw new Error("MCP request context missing");
          return tool.run(req, args, ctx.mcpReq.signal);
        };
        if (tool.view || tool.visibility)
          registerAppTool(
            server,
            tool.name,
            {
              ...config,
              _meta: {
                ui: {
                  ...(tool.view
                    ? { resourceUri: viewUri(name, tool.view) }
                    : {}),
                  ...(tool.visibility ? { visibility: [tool.visibility] } : {}),
                },
              },
            },
            handler,
          );
        else server.registerTool(tool.name, config, handler);
      }
      return server;
    };
    // Build once at startup so an invalid or duplicate tool name fails setup, not the first request.
    factory();
    const handler = toNodeHandler(
      createMcpHandler(factory, { legacy: "stateless" }),
    );
    this.context.addRoute(
      "all",
      "/mcp",
      originGuard(allowedOrigins),
      (req, res, next) => {
        Promise.resolve(
          store.run(req, () => handler(req, res, req.body)),
        ).catch(next);
      },
    );
    this.context.addMiddleware(
      "/mcp",
      mcpErrorHandler(allowedOrigins) as unknown as RequestHandler,
    );
    const names = new Map<string, string>();
    for (const descriptor of descriptors) {
      const { tool } = descriptor;
      if (!tool.route) continue;
      // Express matches routes case-insensitively.
      const other = names.get(tool.name.toLowerCase());
      if (other !== undefined)
        throw new Error(
          `MCP tools "${other}" and "${tool.name}" would share the route ${this.routeOf(tool.name)}`,
        );
      names.set(tool.name.toLowerCase(), tool.name);
      logger.info(
        'Tool "%s" is also served at POST %s',
        tool.name,
        this.routeOf(tool.name),
      );
      this.endpoints.push(descriptor);
    }
  }

  private routeOf(name: string): string {
    return `/api/${camelToKebab(this.name)}/${name}`;
  }

  /** The `endpoint()` tools' routes, mounted where AppKit mounts every plugin's routes. */
  injectRoutes(router: express.Router): void {
    // The request check /mcp runs before its transport, without allowedOrigins: endpoint routes are same-origin only.
    const guard = originGuard();
    for (const { tool, schema } of this.endpoints)
      router.post(`/${tool.name}`, (req, res, next) =>
        guard(req, res, () => {
          const reply = (status: number, body: unknown) =>
            res.status(status).json(body);
          // As the MCP transport requires of a POST, with its message; compared as written, since the
          // server's JSON parser reads only a lowercase "json" type and leaves any other body unparsed.
          const type = req.header("content-type")?.split(";")[0].trim();
          if (type !== "application/json") {
            reply(415, {
              error:
                "Unsupported Media Type: Content-Type must be application/json",
            });
            return;
          }
          const controller = new AbortController();
          res.on("close", () => controller.abort());
          Promise.resolve(schema["~standard"].validate(req.body ?? {}))
            .then((checked) => {
              // The same check and message as the MCP SDK's, which validates the advertised JSON Schema first.
              if (checked.issues) {
                reply(400, {
                  error: `Input validation error: Invalid arguments for tool ${tool.name}: ${checked.issues.map(formatIssue).join(", ")}`,
                });
                return;
              }
              return tool.call(
                req,
                checked.value,
                controller.signal,
                ({ result, inputError }) =>
                  inputError === undefined
                    ? reply(200, result ?? null)
                    : reply(400, { error: inputError }),
              );
            })
            .catch((error: unknown) => {
              const status = httpStatusOf(error) ?? 500;
              reply(status >= 400 ? status : 500, {
                error: toolFailureMessage(error, {
                  name: tool.name,
                  scopes: tool.scopes,
                  req,
                  logger,
                }),
              });
            })
            .catch(next);
        }),
      );
  }
}

/**
 * Serve one MCP server at `POST /mcp` (stateless streamable HTTP), for
 * registration as a Unity Catalog MCP Service. It serves the tools returned by
 * `config.tools(plugins)`, or, without `tools`, the server discovered from
 * `server/mcp/`: `mcp.md` and one `tool()` per file in `tools/`.
 */
export function mcp(config: McpPluginConfig = {}) {
  return toPlugin(McpPlugin)({ ...config, serverName: config.name });
}
