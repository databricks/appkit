// MCP Apps view hooks. Their own subpath (like appkit's `./beta/database-tooling`)
// so importing react/beta does not pull in the ext-apps SDK.
export {
  McpViewProvider,
  type ToolResult,
  useToolResult,
} from "../mcp/use-tool-result";
