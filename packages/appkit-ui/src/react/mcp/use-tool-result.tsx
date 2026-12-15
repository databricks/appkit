import type { App, McpUiTheme } from "@modelcontextprotocol/ext-apps/react";
import {
  createContext,
  lazy,
  type ReactNode,
  Suspense,
  useContext,
} from "react";

type ToolCallResult = Awaited<ReturnType<App["callServerTool"]>>;

/** What a view reads from the tool call that rendered it. */
export interface ToolResult<T = unknown> {
  /** `structuredContent` of the tool result, undefined until the result arrives */
  structuredContent: T | undefined;
  /** Arguments the host passed to the tool call */
  args: Record<string, unknown> | undefined;
  /** Calls a tool on the same server; the host rejects tools hidden from views (`visibility: ["model"]`). */
  callTool: (
    name: string,
    args?: Record<string, unknown>,
  ) => Promise<ToolCallResult>;
  /** Host theme, undefined when the host does not report one */
  theme: McpUiTheme | undefined;
  /** Whether the tool result was an error */
  isError: boolean;
}

export const McpViewContext = createContext<ToolResult | null>(null);

// The provider's implementation loads lazily so apps importing react/beta
// without MCP views never download the ext-apps SDK (and its transitive deps).
const McpViewHost = lazy(() => import("./view-provider"));

/**
 * Connects an MCP view to its host. Put it at the root of a view entry; the view reads the tool
 * result with `useToolResult`.
 */
export function McpViewProvider({ children }: { children: ReactNode }) {
  return (
    <Suspense fallback={null}>
      <McpViewHost>{children}</McpViewHost>
    </Suspense>
  );
}

/** Reads the tool result, arguments, theme and `callTool` of the enclosing `McpViewProvider`. */
export function useToolResult<T = unknown>(): ToolResult<T> {
  const context = useContext(McpViewContext);
  if (!context) {
    throw new Error("useToolResult() must be used inside <McpViewProvider>");
  }
  return context as ToolResult<T>;
}
