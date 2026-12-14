import type { McpPluginConfig } from "@databricks/appkit/beta";

import counter from "./mcp/tools/counter";
import counterIncrement from "./mcp/tools/counter_increment";
import counterReset from "./mcp/tools/counter_reset";
import fail from "./mcp/tools/fail";
import greet from "./mcp/tools/greet";
import topPickupZones from "./mcp/tools/top_pickup_zones";
import whoami from "./mcp/tools/whoami";

// The same tools as the server/mcp/ discovery form, configured in code.
// Served when PLAYGROUND_MCP=code (see index.ts). Each toolkit/queries call
// below mirrors exactly one mcp.md `tools:`/`queries:` entry, so the two
// forms can be compared side by side. Code mode turns discovery off:
// mcp.md is not read, so name and description live here.
export const mcpCodeConfig: McpPluginConfig = {
  name: "dev-playground-code",
  description: "dev-playground tools, declared in code",
  // mcp.md: allowedOrigins (index.ts swaps in basic-host's origin in development)
  allowedOrigins: ["https://dev-playground.example"],
  tools(plugins) {
    return {
      greet,
      counter,
      counter_increment: counterIncrement,
      counter_reset: counterReset,
      fail,
      top_pickup_zones: topPickupZones,
      whoami,
      // mcp.md: - plugin:genie
      ...plugins.genie.toolkit(),
      // mcp.md: - plugin:files: [public_read.list, public_read.upload]
      ...plugins.files.toolkit({
        only: ["public_read.list", "public_read.upload"],
      }),
      // mcp.md: - plugin:genie: { prefix: taxi., only: [...], except: [...], rename: {...}, runAs: user }
      ...plugins.genie.toolkit({
        prefix: "taxi.",
        only: ["demo.sendMessage", "demo.getConversation", "agent.sendMessage"],
        except: ["agent.sendMessage"],
        rename: { "demo.sendMessage": "taxi.ask" },
        runAs: "user",
      }),
      // mcp.md: queries: [apps_list, untagged_apps]
      ...plugins.analytics.queries({ only: ["apps_list", "untagged_apps"] }),
    };
  },
};
