import type { BasePluginConfig } from "shared";

import type { AgentTools, Plugins } from "../../core/agent/types";

/** Configuration for the beta {@link mcp} plugin. */
export interface McpPluginConfig extends BasePluginConfig {
  /** MCP server name reported to clients in `serverInfo`. */
  name: string;
  /** MCP server description reported to clients in `serverInfo`. */
  description?: string;
  /** Returns exactly the tools `/mcp` serves: toolkit entries and `tool()` definitions. */
  tools: (plugins: Plugins) => AgentTools;
  /** Cross-origin browser origins to accept, e.g. `https://portal.example.com`. */
  allowedOrigins?: string[];
}
