import {
  act,
  cleanup,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  app: {
    callServerTool: vi.fn(),
    getHostContext: vi.fn(),
    ontoolinput: undefined as ((params: unknown) => void) | undefined,
    ontoolresult: undefined as ((params: unknown) => void) | undefined,
    onhostcontextchanged: undefined as ((params: unknown) => void) | undefined,
  },
}));

vi.mock("@modelcontextprotocol/ext-apps/react", () => ({
  // The real hook calls onAppCreated before connecting; the mock does the same and
  // reports the app as connected from the first render.
  useApp: (options: { onAppCreated?: (app: unknown) => void }) => {
    options.onAppCreated?.(mocks.app);
    return { app: mocks.app, isConnected: true, error: null };
  },
  useHostStyles: vi.fn(),
  useAutoResize: vi.fn(),
}));

import { McpViewProvider, useToolResult } from "../use-tool-result";

function View() {
  const { structuredContent, args, theme, isError, callTool } = useToolResult<{
    zones: string[];
  }>();
  return (
    <div>
      <span data-testid="zones">
        {structuredContent?.zones.join(",") ?? "none"}
      </span>
      <span data-testid="args">{JSON.stringify(args ?? null)}</span>
      <span data-testid="theme">{theme ?? "unset"}</span>
      <span data-testid="error">{String(isError)}</span>
      <button onClick={() => void callTool("top_zones", { limit: 5 })}>
        call
      </button>
    </div>
  );
}

async function renderView() {
  render(
    <McpViewProvider>
      <View />
    </McpViewProvider>,
  );
  // The provider's ext-apps chunk loads after the first paint.
  await screen.findByTestId("zones");
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  mocks.app.getHostContext.mockReturnValue(undefined);
  document.documentElement.classList.remove("dark", "light");
});

describe("useToolResult", () => {
  test("reads structuredContent, args and isError from the host events", async () => {
    await renderView();
    expect(screen.getByTestId("zones").textContent).toBe("none");

    act(() => mocks.app.ontoolinput?.({ arguments: { limit: 5 } }));
    act(() =>
      mocks.app.ontoolresult?.({
        content: [],
        structuredContent: { zones: ["a", "b"] },
        isError: false,
      }),
    );

    expect(screen.getByTestId("args").textContent).toBe('{"limit":5}');
    expect(screen.getByTestId("zones").textContent).toBe("a,b");
    expect(screen.getByTestId("error").textContent).toBe("false");

    act(() =>
      mocks.app.ontoolresult?.({
        content: [{ type: "text", text: "boom" }],
        isError: true,
      }),
    );
    expect(screen.getByTestId("error").textContent).toBe("true");

    // A new call's input clears the previous call's result.
    act(() => mocks.app.ontoolinput?.({ arguments: { limit: 25 } }));
    expect(screen.getByTestId("args").textContent).toBe('{"limit":25}');
    expect(screen.getByTestId("zones").textContent).toBe("none");
    expect(screen.getByTestId("error").textContent).toBe("false");
  });

  test("callTool forwards to callServerTool with arguments", async () => {
    const result = { content: [], isError: false };
    mocks.app.callServerTool.mockResolvedValue(result);
    const { result: hook } = renderHook(() => useToolResult(), {
      wrapper: ({ children }) => <McpViewProvider>{children}</McpViewProvider>,
    });
    // The provider's ext-apps chunk loads after the first paint.
    await waitFor(() => expect(hook.current).not.toBeNull());

    await expect(
      hook.current.callTool("top_zones", { limit: 5 }),
    ).resolves.toBe(result);
    expect(mocks.app.callServerTool).toHaveBeenCalledWith({
      name: "top_zones",
      arguments: { limit: 5 },
    });
  });

  test("the host theme follows the dark class on <html>", async () => {
    mocks.app.getHostContext.mockReturnValue({ theme: "dark" });
    await renderView();
    expect(screen.getByTestId("theme").textContent).toBe("dark");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(document.documentElement.classList.contains("light")).toBe(false);

    act(() => mocks.app.onhostcontextchanged?.({ theme: "light" }));
    expect(screen.getByTestId("theme").textContent).toBe("light");
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    expect(document.documentElement.classList.contains("light")).toBe(true);
  });

  test("a host that reports no theme sets neither class", async () => {
    await renderView();
    expect(screen.getByTestId("theme").textContent).toBe("unset");
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    expect(document.documentElement.classList.contains("light")).toBe(false);
  });

  test("throws outside McpViewProvider", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => renderHook(() => useToolResult())).toThrow(
      "useToolResult() must be used inside <McpViewProvider>",
    );
    spy.mockRestore();
  });
});
