import type { BasePluginConfig } from "shared";

import type { AgentTools, Plugins } from "../../core/agent/types";

/**
 * Configuration for the beta {@link mcp} plugin. Without `tools`, the server
 * is discovered from `server/mcp/` (`mcp.md` and `tools/*.ts`), and the other
 * fields set here override its frontmatter.
 */
export interface McpPluginConfig extends BasePluginConfig {
  /** MCP server name reported to clients in `serverInfo`. Overrides `name` in `server/mcp/mcp.md`; one of them is required. */
  name?: string;
  /**
   * MCP server description reported to clients in `serverInfo`. Overrides
   * `description` in `server/mcp/mcp.md`; defaults to `DATABRICKS_APP_NAME`.
   */
  description?: string;
  /**
   * Returns exactly the tools `/mcp` serves: toolkit entries and `tool()` definitions.
   * Setting it turns `server/mcp/` discovery off.
   */
  tools?: (plugins: Plugins) => AgentTools;
  /** Cross-origin browser origins to accept, e.g. `https://portal.example.com`. Overrides `allowedOrigins` in `server/mcp/mcp.md`. */
  allowedOrigins?: string[];
}
