import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
// @ts-expect-error -- Vitest resolves this virtual module to the rendered Go template.
import * as page from "virtual:mcp-template-page";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@databricks/appkit-ui/react", () => ({
  Card: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  CardContent: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  CardHeader: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  CardTitle: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  Skeleton: () => <div />,
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const reply = {
  jsonrpc: "2.0",
  id: 1,
  result: { tools: [{ name: "fresh_tool" }] },
};
const json = () =>
  new Response(JSON.stringify(reply), {
    headers: { "content-type": "application/json" },
  });

describe("template MCP page", () => {
  it("reads through other events until the matching response and cancels an open stream", async () => {
    let cancelled = false;
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(
          new TextEncoder().encode(
            ': ping\n\ndata: {"jsonrpc":"2.0","id":2,"result":{"tools":[{"name":"wrong_tool"}]}}\n\n',
          ),
        );
        controller.enqueue(
          new TextEncoder().encode(`data: ${JSON.stringify(reply)}\n\n`),
        );
      },
      cancel() {
        cancelled = true;
      },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(stream, {
          headers: { "content-type": "text/event-stream" },
        }),
      ),
    );
    render(<page.McpPage />);
    await waitFor(
      () => expect(screen.queryByText("fresh_tool")).not.toBeNull(),
      { timeout: 500 },
    );
    expect(screen.queryByText("wrong_tool")).toBeNull();
    expect(cancelled).toBe(true);
  });

  it("ignores a stale failure after Strict Mode effect cleanup", async () => {
    const pending: Array<{
      resolve: (response: Response) => void;
      reject: (error: Error) => void;
    }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise<Response>((resolve, reject) =>
            pending.push({ resolve, reject }),
          ),
      ),
    );
    render(
      <StrictMode>
        <page.McpPage />
      </StrictMode>,
    );
    expect(pending).toHaveLength(2);
    pending[1].resolve(json());
    await waitFor(() =>
      expect(screen.queryByText("fresh_tool")).not.toBeNull(),
    );
    pending[0].reject(new Error("stale request failed"));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.queryByText(/stale request failed/)).toBeNull();
  });

  it("ignores a stale success after Strict Mode effect cleanup", async () => {
    const pending: Array<(response: Response) => void> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise<Response>((resolve) => pending.push(resolve))),
    );
    render(
      <StrictMode>
        <page.McpPage />
      </StrictMode>,
    );
    expect(pending).toHaveLength(2);
    pending[1](json());
    await waitFor(() =>
      expect(screen.queryByText("fresh_tool")).not.toBeNull(),
    );
    pending[0](
      new Response(
        JSON.stringify({
          ...reply,
          result: { tools: [{ name: "stale_tool" }] },
        }),
        { headers: { "content-type": "application/json" } },
      ),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.queryByText("stale_tool")).toBeNull();
    expect(screen.queryByText("fresh_tool")).not.toBeNull();
  });

  it("aborts the pending request on unmount", () => {
    const fetch = vi.fn(
      (_url: string, _init: RequestInit) => new Promise<Response>(() => {}),
    );
    vi.stubGlobal("fetch", fetch);
    const { unmount } = render(<page.McpPage />);
    unmount();
    expect(fetch.mock.calls[0]?.[1].signal?.aborted).toBe(true);
  });
});

describe("shared JSON/SSE response decoder", () => {
  const decoder = () =>
    vi.importActual<{
      readRpcResponse: (
        response: Response,
        id: number,
      ) => Promise<typeof reply>;
    }>("virtual:mcp-rpc");
  const decode = async (response: Response) => {
    const { readRpcResponse } = await decoder();
    return readRpcResponse(response, 1);
  };
  it("decodes plain JSON", async () => {
    expect(await decode(json())).toEqual(reply);
  });
  it("decodes comment-prefixed SSE", async () => {
    const response = new Response(
      `: ping\n\ndata: ${JSON.stringify(reply)}\n\n`,
      { headers: { "content-type": "text/event-stream" } },
    );
    expect(await decode(response)).toEqual(reply);
  });
  it("rejects malformed input", async () => {
    const { readRpcResponse } = await decoder();
    await expect(
      readRpcResponse(
        new Response("{oops", {
          headers: { "content-type": "application/json" },
        }),
        1,
      ),
    ).rejects.toThrow();
  });
  it("reads an open SSE stream whatever the media type's case", async () => {
    const { readRpcResponse } = await decoder();
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(
          new TextEncoder().encode(`data: ${JSON.stringify(reply)}\n\n`),
        );
      },
    });
    const response = new Response(stream, {
      headers: { "content-type": "Text/Event-Stream" },
    });
    expect(await readRpcResponse(response, 1)).toEqual(reply);
  }, 1000);
  it("rejects a stream that ends without the matching response", async () => {
    const { readRpcResponse } = await decoder();
    const response = new Response(
      `: keepalive\n\ndata: ${JSON.stringify({ ...reply, id: 2 })}\n\n`,
      { headers: { "content-type": "text/event-stream" } },
    );
    await expect(readRpcResponse(response, 1)).rejects.toThrow(
      /ended before a matching response/,
    );
  });
  it("rejects a malformed SSE data event", async () => {
    const { readRpcResponse } = await decoder();
    const response = new Response("data: {oops\n\n", {
      headers: { "content-type": "text/event-stream" },
    });
    await expect(readRpcResponse(response, 1)).rejects.toThrow();
  });
  it("decodes a response split across CRLF stream chunks", async () => {
    const { readRpcResponse } = await decoder();
    const bytes = new TextEncoder().encode(
      `: keepalive\r\n\r\ndata: ${JSON.stringify(reply)}\r\n\r\n`,
    );
    const stream = new ReadableStream({
      start(controller) {
        for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
        controller.close();
      },
    });
    const response = new Response(stream, {
      headers: { "content-type": "text/event-stream" },
    });
    expect(await readRpcResponse(response, 1)).toEqual(reply);
  });
  it("decodes an open stream with CR-only event separators", async () => {
    const { readRpcResponse } = await decoder();
    let cancelled = false;
    const bytes = new TextEncoder().encode(
      `: ping\r\ndata: {"jsonrpc":"2.0",\rdata: "id":1,"result":{"tools":[{"name":"fresh_tool"}]}}\r\r`,
    );
    const stream = new ReadableStream({
      start(controller) {
        for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
      },
      cancel() {
        cancelled = true;
      },
    });
    const response = new Response(stream, {
      headers: { "content-type": "text/event-stream" },
    });
    expect(await readRpcResponse(response, 1)).toEqual(reply);
    expect(cancelled).toBe(true);
  }, 1000);
});
