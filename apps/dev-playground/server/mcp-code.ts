import type { McpPluginConfig } from "@databricks/appkit/beta";

import counter from "./mcp/tools/counter";
import counterIncrement from "./mcp/tools/counter_increment";
import counterReset from "./mcp/tools/counter_reset";
import fail from "./mcp/tools/fail";
import greet from "./mcp/tools/greet";
import topPickupZones from "./mcp/tools/top_pickup_zones";
import whoami from "./mcp/tools/whoami";

// The same tools as the server/mcp/ discovery form, configured in code.
// Served when PLAYGROUND_MCP=code (see index.ts), so the two forms can be
// compared side by side. Code mode turns discovery off: mcp.md is not read,
// so name and description live here.
export const mcpCodeConfig: McpPluginConfig = {
  name: "dev-playground-code",
  description: "dev-playground tools, declared in code",
  tools(plugins) {
    return {
      greet,
      counter,
      counter_increment: counterIncrement,
      counter_reset: counterReset,
      fail,
      top_pickup_zones: topPickupZones,
      whoami,
      // only: the demo space's tools, under the default "genie." prefix.
      ...plugins.genie.toolkit({
        only: ["demo.sendMessage", "demo.getConversation"],
      }),
      // prefix, and naming the write tool in only publishes it.
      ...plugins.files.toolkit({
        prefix: "v.",
        only: ["files.list", "files.upload"],
      }),
      ...plugins.analytics.queries({ only: ["apps_list", "untagged_apps"] }),
    };
  },
};
