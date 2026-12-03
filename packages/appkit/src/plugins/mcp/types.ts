import type { BasePluginConfig } from "shared";

import type { AgentTools, Plugins } from "../../core/agent/types";

export interface McpPluginConfig extends BasePluginConfig {
  name: string;
  description?: string;
  tools: (plugins: Plugins) => AgentTools;
  allowedOrigins?: string[];
}
