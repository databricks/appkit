// Keep MCP Apps view hooks separate so react/beta does not pull in the ext-apps SDK.
export {
  McpViewProvider,
  type ToolResult,
  useToolResult,
} from "../mcp/use-tool-result";
