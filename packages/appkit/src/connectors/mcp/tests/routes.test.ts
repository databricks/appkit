import { afterEach, expect, test, vi } from "vitest";

import { github } from "../../../plugins/github";
import { googleDrive } from "../../../plugins/google-drive";
import { slack } from "../../../plugins/slack";
import { createTestApp, createMockRequest } from "../../../testing";
import { managedViewer } from "../managed-viewer";

vi.mock("../host-policy", async (original) => ({
  ...(await original<typeof import("../host-policy")>()),
  assertResolvedHostSafe: vi.fn(),
}));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

test("live managed text envelope preserves JSON file text and rejects incomplete success blocks", async () => {
  vi.stubEnv("DATABRICKS_HOST", "https://workspace.example");
  const send = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", send);
  const viewer = managedViewer(
    {
      authenticate: async (h) => {
        h.set("Authorization", "Bearer test");
      },
    },
    "https://workspace.example",
    null,
  );
  const text = '[{"name":"file"}]\n';
  for (const success of [true, false]) {
    send
      .mockResolvedValueOnce(Response.json({ id: 1, result: {} }))
      .mockResolvedValueOnce(new Response(null, { status: 202 }))
      .mockResolvedValueOnce(
        Response.json({
          id: 2,
          result: {
            isError: !success,
            content: [
              {
                type: "text",
                text:
                  "successfully downloaded text file (SHA: " +
                  "a".repeat(40) +
                  ")\n" +
                  text,
              },
            ],
          },
        }),
      );
    const result = viewer.github.getContents({
      owner: "org",
      repo: "project",
      path: "file.json",
    });
    if (success) expect(await result).toEqual({ kind: "file", text });
    else await expect(result).rejects.toThrow("unavailable");
  }
});

test("mounts only selected reads and verifies their tools for the viewer", async () => {
  const app = await createTestApp({
    plugins: [github({ reads: ["getContents"] }), googleDrive(), slack()],
  });
  try {
    const local = fetch;
    const send = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", send);
    const call = (path: string, viewer: boolean) =>
      local(app.baseUrl + "/api/" + path, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-AppKit-Connector": "1",
          ...(viewer
            ? {
                "x-forwarded-user": "alice",
                "x-forwarded-access-token": "test",
              }
            : {}),
        },
        body: JSON.stringify({ input: null }),
      });
    expect((await call("github/listPullRequests", true)).status).toBe(404);
    expect((await call("google-drive/listRecent", true)).status).toBe(404);
    expect((await call("gmail/status", true)).status).toBe(404);
    expect((await call("slack/callTool", true)).status).toBe(404);
    expect((await call("github/status", false)).status).toBe(401);
    expect((await call("github/getContents", true)).status).toBe(400);
    await expect(
      app.plugins.github.getContents({
        owner: "org",
        repo: "example",
        path: "/",
      }),
    ).rejects.toThrow("missing_viewer");
    expect(send).not.toHaveBeenCalled();
    send
      .mockResolvedValueOnce(Response.json({ id: 1, result: {} }))
      .mockResolvedValueOnce(new Response(null, { status: 202 }))
      .mockResolvedValueOnce(
        Response.json({
          id: 2,
          result: { tools: [{ name: "get_file_contents" }] },
        }),
      );
    const reply = await call("github/status", true);
    expect(reply.headers.get("cache-control")).toBe("private, no-store");
    expect(await reply.json()).toEqual({
      available: true,
      signInUrl: expect.stringContaining("name=system.ai.github"),
    });
    expect(send).toHaveBeenCalledTimes(3);
    expect(send.mock.calls[2]?.[1]?.body).toContain("tools/list");
    send
      .mockResolvedValueOnce(Response.json({ id: 1, result: {} }))
      .mockResolvedValueOnce(new Response(null, { status: 202 }))
      .mockResolvedValueOnce(
        Response.json({
          id: 2,
          result: { content: [{ type: "text", text: "[]" }] },
        }),
      );
    const user = app.plugins.asUser(createMockRequest({ obo: true }));
    expect(
      await user.github.getContents({
        owner: "org",
        repo: "project",
        path: "/",
      }),
    ).toEqual({ kind: "directory", entries: [] });
  } finally {
    await app.close();
  }
});
