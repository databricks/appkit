import {
  type McpUiTheme,
  useApp,
  useAutoResize,
  useHostStyles,
} from "@modelcontextprotocol/ext-apps/react";
import { type ReactNode, useEffect, useState } from "react";

import { McpViewContext, type ToolResult } from "./use-tool-result";

/**
 * Implementation of `McpViewProvider`; dynamically imported by it so the
 * ext-apps SDK stays out of the `react/beta` initial bundle.
 */
export default function McpViewHost({ children }: { children: ReactNode }) {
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
