import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
} from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { useConnector, useConnectorQuery } from "../use-connector";
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
test("only the latest explicit query can update the view", async () => {
  const send = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", send);
  const { result } = renderHook(() =>
    useConnectorQuery(useConnector("github").searchRepositories),
  );
  expect(send).not.toHaveBeenCalled();
  vi.useFakeTimers();
  const first = new Promise<Response>((resolve) =>
    setTimeout(() => resolve(Response.json({})), 100),
  );
  send.mockReturnValueOnce(first).mockResolvedValueOnce(Response.json([]));
  let stale: Promise<void> | null = null;
  act(() => {
    stale = result.current.run("first");
  });
  await act(async () => result.current.run("second"));
  expect(send.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(100);
    await stale;
  });
  expect(result.current.result).toEqual({ kind: "success", data: [] });
});
function Panel() {
  const github = useConnector("github");
  const link = github.connectProps("tab");
  return (
    <>
      <button onClick={() => void github.refresh()}>Check</button>
      {link && <a {...link}>Connect</a>}
      <span>{github.waiting ? "waiting" : github.state.kind}</span>
    </>
  );
}
test("tab sign-in rechecks status without issuing any data requests", async () => {
  const open = vi.spyOn(window, "open").mockReturnValue(null);
  const send = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      Response.json(
        {
          code: "needs_login",
          signInUrl:
            "https://workspace.example/mcp-service-login?name=system.ai.github",
        },
        { status: 409 },
      ),
    )
    .mockResolvedValueOnce(Response.json({ available: true, signInUrl: null }));
  vi.stubGlobal("fetch", send);
  render(<Panel />);
  fireEvent.click(screen.getByRole("button"));
  const link = await screen.findByRole("link");
  vi.useFakeTimers();
  fireEvent.click(link);
  expect(open).not.toHaveBeenCalled();
  expect(screen.getByText("waiting")).toBeTruthy();
  fireEvent.focus(window);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(400);
  });
  expect(screen.getByText("available")).toBeTruthy();
  expect(send.mock.calls.map(([url]) => url)).toEqual(
    Array(2).fill("/api/github/status"),
  );
});

test("losing the viewer clears private results across services", async () => {
  const send = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      Response.json([
        {
          name: "Example",
          link: "https://drive.google.com/open?id=1",
          modifiedTime: "2026-01-01T00:00:00Z",
        },
      ]),
    )
    .mockResolvedValueOnce(
      Response.json(
        { code: "missing_viewer", signInUrl: null },
        { status: 401 },
      ),
    );
  vi.stubGlobal("fetch", send);
  const { result } = renderHook(() => ({
    files: useConnectorQuery(useConnector("googleDrive").listRecent),
    github: useConnector("github"),
  }));
  await act(async () => result.current.files.run(null));
  expect(result.current.files.result.kind).toBe("success");
  await act(async () => result.current.github.refresh());
  expect(result.current.files.result.kind).toBe("idle");
  expect(send.mock.calls.map(([url]) => url)).toEqual([
    "/api/google-drive/listRecent",
    "/api/github/status",
  ]);
});

test("changing service clears the previous sign-in link", async () => {
  const send = vi.fn<typeof fetch>().mockResolvedValueOnce(
    Response.json({
      available: true,
      signInUrl:
        "https://workspace.example/mcp-service-login?name=system.ai.slack",
    }),
  );
  vi.stubGlobal("fetch", send);
  const { result, rerender } = renderHook(
    ({ next }: { next: boolean }) =>
      useConnector(next ? "googleCalendar" : "slack"),
    { initialProps: { next: false } },
  );
  await act(async () => result.current.refresh());
  expect(result.current.connectProps("popup")?.href).toContain("slack");
  rerender({ next: true });
  expect(result.current.connectProps("popup")).toBeNull();
  expect(result.current.state.kind).toBe("idle");
  expect(send).toHaveBeenCalledOnce();
});

test("commit history is explicit and can be narrowed after each pending state", async () => {
  const send = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", send);
  const git = renderHook(() =>
    useConnectorQuery(useConnector("github").listCommits),
  );
  const sha = "a".repeat(40);
  const row = {
    sha,
    subject: "First",
    link: "https://github.com/org/app/commit/" + sha,
  };
  const input = { owner: "org", repo: "app", page: 2, sha };
  expect(send).not.toHaveBeenCalled();
  send.mockResolvedValueOnce(Response.json([row]));
  await act(async () => git.result.current.run(input));
  expect(send.mock.calls[0]?.[0]).toEqual("/api/github/listCommits");
  const result = git.result.current.result;
  if (
    result.kind === "idle" ||
    result.kind === "loading" ||
    result.kind === "error"
  ) {
    throw new Error("Expected history");
  }
  expect(result.data[0]?.subject).toBe("First");
});
