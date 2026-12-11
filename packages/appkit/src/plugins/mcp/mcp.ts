import { AsyncLocalStorage } from "node:async_hooks";

import { toNodeHandler } from "@modelcontextprotocol/node";
import {
  createMcpHandler,
  fromJsonSchema,
  McpServer,
} from "@modelcontextprotocol/server";
import type { Request, RequestHandler } from "express";
import type { BasePluginConfig } from "shared";

import packageJson from "../../../package.json";
import { Plugin, toPlugin } from "../../plugin";
import { defineManifest } from "../../registry";
import { mcpErrorHandler, originGuard } from "./http";
import manifest from "./manifest.json";
import { checkScopes, resolveTools } from "./tools";
import type { McpPluginConfig } from "./types";

type InternalConfig = McpPluginConfig & { serverName: string };
export class McpPlugin extends Plugin {
  declare protected config: InternalConfig;

  constructor(config: BasePluginConfig) {
    super(config);
    this.config = config as InternalConfig;
  }
  static manifest = defineManifest<"mcp">(manifest);
  static phase = "deferred" as const;

  async setup(): Promise<void> {
    if (!this.context) throw new Error("MCP plugin requires a plugin context");
    const tools = resolveTools(this.context, this.config.tools);
    await checkScopes(tools);
    const store = new AsyncLocalStorage<Request>();
    const descriptors = tools.map((tool) => ({
      tool,
      schema: fromJsonSchema<Record<string, unknown>>(tool.parameters),
    }));
    const factory = () => {
      const server = new McpServer({
        name: this.config.serverName,
        version: packageJson.version,
        description: this.config.description,
      });
      // shortcut: the SDK keeps tools in a plain {} (private field, pinned 2.4.0), so names such as
      // "constructor" collide with Object.prototype; a prototype-free registry serves them. Revisit on SDK upgrade.
      (server as unknown as { _registeredTools: object })._registeredTools =
        Object.create(null);
      for (const { tool, schema } of descriptors)
        server.registerTool(
          tool.name,
          {
            description: tool.description,
            inputSchema: schema,
            annotations: tool.annotations,
          },
          (args, ctx) => {
            const req = store.getStore();
            if (!req) throw new Error("MCP request context missing");
            return tool.run(req, args, ctx.mcpReq.signal);
          },
        );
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
      originGuard(this.config.allowedOrigins),
      (req, res, next) => {
        Promise.resolve(
          store.run(req, () => handler(req, res, req.body)),
        ).catch(next);
      },
    );
    this.context.addMiddleware(
      "/mcp",
      mcpErrorHandler(this.config.allowedOrigins) as unknown as RequestHandler,
    );
  }
}

/**
 * Serve the tools returned by `config.tools(plugins)` as one MCP server at `POST /mcp`
 * (stateless streamable HTTP), for registration as a Unity Catalog MCP Service.
 */
export function mcp(config: McpPluginConfig) {
  return toPlugin(McpPlugin)({ ...config, serverName: config.name });
}
