import {
  type App,
  type McpUiTheme,
  useApp,
  useAutoResize,
  useHostStyles,
} from "@modelcontextprotocol/ext-apps/react";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useState,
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

const McpViewContext = createContext<ToolResult | null>(null);

/**
 * Connects an MCP view to its host. Put it at the root of a view entry; the view reads the tool
 * result with `useToolResult`.
 */
export function McpViewProvider({ children }: { children: ReactNode }) {
  const [args, setArgs] = useState<Record<string, unknown>>();
  const [structuredContent, setStructuredContent] = useState<unknown>();
  const [isError, setIsError] = useState(false);
  const [theme, setTheme] = useState<McpUiTheme>();

  const { app } = useApp({
    appInfo: { name: "appkit-mcp-view", version: "1.0.0" },
    capabilities: {},
    // Resizing is done by useAutoResize below.
    autoResize: false,
    onAppCreated: (created) => {
      // New input starts a new call: drop the previous call's result.
      created.ontoolinput = (params) => {
        setArgs(params.arguments);
        setStructuredContent(undefined);
        setIsError(false);
      };
      created.ontoolresult = (params) => {
        setStructuredContent(params.structuredContent);
        setIsError(!!params.isError);
      };
      created.onhostcontextchanged = (params) => {
        if (params.theme) setTheme(params.theme);
      };
    },
  });
  useHostStyles(app, app?.getHostContext());
  useAutoResize(app);

  // The initial theme arrives with the connection, not as a host-context-changed event.
  useEffect(() => {
    if (app) setTheme(app.getHostContext()?.theme);
  }, [app]);

  // appkit-ui styles dark mode with `.dark` (and `.light` to opt out of the OS setting) on <html>.
  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle("dark", theme === "dark");
    root.classList.toggle("light", theme === "light");
  }, [theme]);

  const value: ToolResult = {
    structuredContent,
    args,
    isError,
    theme,
    callTool: async (name, toolArgs) => {
      if (!app)
        throw new Error(
          "callTool() called before the view connected to its host",
        );
      return app.callServerTool({ name, arguments: toolArgs });
    },
  };

  return (
    <McpViewContext.Provider value={value}>{children}</McpViewContext.Provider>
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
