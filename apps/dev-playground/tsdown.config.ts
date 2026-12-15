import { existsSync, readdirSync } from "node:fs";

import { defineConfig } from "tsdown";

// MCP tool files are listed one by one, as the @databricks/appkit/tsdown preset does:
// a glob would follow a symlink that MCP discovery skips in development.
const mcpTools = existsSync("server/mcp/tools")
  ? readdirSync("server/mcp/tools", { withFileTypes: true })
      .filter(
        (e) =>
          e.isFile() && e.name.endsWith(".ts") && !e.name.endsWith(".d.ts"),
      )
      .map((e) => `server/mcp/tools/${e.name}`)
  : [];

export default defineConfig({
  entry: [
    "server/index.ts",
    "server/agents/*/agent.ts",
    ...mcpTools,
    "server/database/routes.gen.ts",
  ],
  outDir: "build",
});
