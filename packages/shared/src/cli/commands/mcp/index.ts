import { Command } from "commander";

import { mcpRegisterCommand } from "./register";
import { mcpUnregisterCommand } from "./unregister";

/**
 * Stopgap until Asset Bundles can declare an App-backed MCP Service: delete
 * this folder and its one line in ../../index.ts then (move databricks-cli.ts
 * out first: ../builder uses it).
 */
export const mcpCommand = new Command("mcp")
  .description("Register AppKit apps as Unity Catalog MCP Services")
  .addCommand(mcpRegisterCommand)
  .addCommand(mcpUnregisterCommand);
