import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { useConnectorSignIn } from "../use-connector-sign-in";

const url = "https://workspace.example/mcp-service-login?name=system.ai.github";
const available = vi.fn();
const check = vi.fn<(signal: AbortSignal) => Promise<boolean>>();
function Link({ mode }: { mode: "return" | "untilAvailable" }) {
  const { onClick, waiting } = useConnectorSignIn({
    check,
    onAvailable: available,
    mode,
  });
  return (
    <a href={url} onClick={onClick} target="_blank" rel="noopener noreferrer">
      {waiting ? "Waiting" : "Connect"}
    </a>
  );
}
function tick(ms: number) {
  return act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}
beforeEach(() => {
  vi.useFakeTimers();
  available.mockReset();
  check.mockReset().mockResolvedValue(false);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

test("a blocked popup preserves the link and coalesces duplicate return signals", async () => {
  const open = vi.spyOn(window, "open").mockReturnValue(null);
  render(<Link mode="untilAvailable" />);
  expect(check).not.toHaveBeenCalled();
  expect(fireEvent.click(screen.getByRole("link"))).toBe(true);
  expect(open).toHaveBeenCalledOnce();
  expect(screen.getByRole("link").getAttribute("target")).toBe("_blank");
  fireEvent.focus(window);
  fireEvent(document, new Event("visibilitychange"));
  await tick(350);
  expect(check).toHaveBeenCalledOnce();
  expect(available).not.toHaveBeenCalled();
  check.mockResolvedValue(true);
  await tick(5000);
  expect(available).toHaveBeenCalledOnce();
  expect(screen.getByRole("link").textContent).toBe("Connect");
  fireEvent.focus(window);
  await tick(30000);
  expect(check).toHaveBeenCalledTimes(2);
});

test("uses a popup and refreshes without the opener receiving a message", async () => {
  const popup = document.createElement("iframe");
  document.body.append(popup);
  const child = popup.contentWindow;
  if (!child) throw new Error("Missing browser window");
  const open = vi.spyOn(window, "open").mockReturnValue(child);
  render(<Link mode="untilAvailable" />);
  const link = screen.getByRole("link");
  // jsdom can only navigate within a document. Keep its location unchanged.
  const replace = vi
    .spyOn(HTMLAnchorElement.prototype, "href", "get")
    .mockReturnValue("about:blank#test");
  expect(fireEvent.click(link)).toBe(false);
  replace.mockRestore();
  expect(open).toHaveBeenCalledWith(
    "about:blank",
    "_blank",
    expect.stringContaining("popup"),
  );
  expect(child.opener).toBeNull();
  check.mockResolvedValue(true);
  await tick(5000);
  expect(available).toHaveBeenCalledOnce();
  popup.remove();
});

test("return-only mode waits for focus and cancels in-flight work on unmount", async () => {
  vi.spyOn(window, "open").mockReturnValue(null);
  const { unmount } = render(<Link mode="return" />);
  fireEvent.click(screen.getByRole("link"));
  await tick(10000);
  expect(check).not.toHaveBeenCalled();
  check.mockImplementation(() => new Promise<boolean>(() => {}));
  fireEvent.focus(window);
  await tick(400);
  expect(check).toHaveBeenCalledOnce();
  unmount();
  expect(check.mock.calls[0][0].aborted).toBe(true);
  await tick(200000);
  expect(available).not.toHaveBeenCalled();
});

test("a canceled sign-in times out without reporting success", async () => {
  vi.spyOn(window, "open").mockReturnValue(null);
  render(<Link mode="untilAvailable" />);
  fireEvent.click(screen.getByRole("link"));
  await tick(181000);
  expect(available).not.toHaveBeenCalled();
  expect(screen.getByRole("link").textContent).toBe("Connect");
  const calls = check.mock.calls.length;
  fireEvent.focus(window);
  await tick(6000);
  expect(check.mock.calls).toHaveLength(calls);
});
