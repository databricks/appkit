import { afterEach, expect, test, vi } from "vitest";
import { z } from "zod";

import { github } from "../../../plugins/github";
import { gmail } from "../../../plugins/gmail";
import { createMockRequest, createTestApp } from "../../../testing";
import { parseConnectorResult } from "../managed";

vi.mock("../host-policy", async (original) => ({
  ...(await original<typeof import("../host-policy")>()),
  assertResolvedHostSafe: vi.fn(),
}));

afterEach(() => {
  vi.unstubAllGlobals();
});

const repo = { owner: "example", repo: "project" };
const comment = { ...repo, issue_number: 42, body: "Example" };

function gateway(name: string, annotations: object) {
  const send = vi.fn<typeof fetch>();
  send
    .mockResolvedValueOnce(Response.json({ id: 1, result: {} }))
    .mockResolvedValueOnce(new Response(null, { status: 202 }))
    .mockResolvedValueOnce(
      Response.json({
        id: 2,
        result: {
          tools: [
            {
              name,
              inputSchema: { type: "object" },
              annotations,
            },
          ],
        },
      }),
    );
  vi.stubGlobal("fetch", send);
  return send;
}

test("checks the generated arguments and executes a viewer-scoped, server-only read", async () => {
  const app = await createTestApp({ plugins: [github()] });
  try {
    const local = fetch;
    const user = app.plugins.asUser(createMockRequest({ obo: true }));
    const send = gateway("list_issues", { readOnlyHint: true });
    const bad = { ...repo, perPage: 101 };
    await expect(user.github.readTool("list_issues", bad)).rejects.toThrow(
      "invalid_input",
    );
    const extra = { ...repo, endpoint: "ignored" };
    await expect(user.github.readTool("list_issues", extra)).rejects.toThrow(
      "invalid_input",
    );
    await expect(app.plugins.github.readTool("get_me", {})).rejects.toThrow(
      "missing_viewer",
    );
    await expect(
      user.github.writeTool("add_issue_comment", comment),
    ).rejects.toThrow("denied");
    expect(send).not.toHaveBeenCalled();
    send.mockResolvedValueOnce(
      Response.json({
        id: 3,
        result: {
          content: [{ type: "text", text: "[]" }],
          structuredContent: { issues: [] },
        },
      }),
    );
    const result = await user.github.readTool("list_issues", {
      ...repo,
      state: "OPEN",
      perPage: 5,
    });
    const issues = z.object({ issues: z.array(z.string()) });
    expect(parseConnectorResult(result, issues)).toEqual({ issues: [] });
    expect(
      parseConnectorResult(
        { ...result, structuredContent: null },
        z.array(z.string()),
      ),
    ).toEqual([]);
    expect(() =>
      parseConnectorResult(
        { ...result, structuredContent: { private: "hidden" } },
        issues,
      ),
    ).toThrow(/^unavailable$/);
    for (const [url, init] of send.mock.calls) {
      expect(String(url)).toMatch(
        /\/ai-gateway\/mcp-services\/system.ai.github$/,
      );
      expect(new Headers(init?.headers).get("authorization")).toBe(
        "Bearer test-token",
      );
    }
    for (const path of [
      "readTool",
      "writeTool",
      "list_issues",
      "add_issue_comment",
    ]) {
      const response = await local(app.baseUrl + "/api/github/" + path, {
        method: "POST",
      });
      expect(response.status).toBe(404);
    }
    expect(send).toHaveBeenCalledTimes(4);
  } finally {
    await app.close();
  }
});

test("checks the exact write opt-in, live access classification, and never replays a failed write", async () => {
  const app = await createTestApp({
    plugins: [github({ serverWrites: ["add_issue_comment"] })],
  });
  try {
    const git = app.plugins.asUser(createMockRequest({ obo: true })).github;
    const send = gateway("add_issue_comment", { readOnlyHint: false });
    await expect(
      git.writeTool("create_branch", { ...repo, branch: "feature" }),
    ).rejects.toThrow("denied");
    await expect(
      git.writeTool("add_issue_comment", { ...comment, body: "" }),
    ).rejects.toThrow("invalid_input");
    expect(send).not.toHaveBeenCalled();
    send.mockResolvedValueOnce(
      Response.json({
        id: 3,
        result: { content: [{ type: "text", text: "ok" }] },
      }),
    );
    await expect(
      git.writeTool("add_issue_comment", comment),
    ).resolves.toMatchObject({ content: [{ type: "text", text: "ok" }] });
    expect(send.mock.calls[3]?.[1]?.body).toEqual(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "tools/call",
        id: 3,
        params: {
          name: "add_issue_comment",
          arguments: { body: comment.body, issue_number: 42, ...repo },
        },
      }),
    );
    for (const annotations of [
      {},
      { readOnlyHint: true },
      { readOnlyHint: true, destructiveHint: true },
    ]) {
      const drift = gateway("add_issue_comment", annotations);
      await expect(git.writeTool("add_issue_comment", comment)).rejects.toThrow(
        "denied",
      );
      expect(drift).toHaveBeenCalledTimes(3);
    }
    const changed = gateway("list_issues", { readOnlyHint: false });
    await expect(git.readTool("list_issues", repo)).rejects.toThrow("denied");
    expect(changed).toHaveBeenCalledTimes(3);
    const lost = gateway("add_issue_comment", { readOnlyHint: false });
    lost.mockRejectedValueOnce(new Error("private details"));
    await expect(git.writeTool("add_issue_comment", comment)).rejects.toThrow(
      /^unavailable$/,
    );
    expect(lost).toHaveBeenCalledTimes(4);
  } finally {
    await app.close();
  }
});

test("application-defined read schemas cannot upgrade a tool to a write", async () => {
  const app = await createTestApp({ plugins: [github()] });
  try {
    const git = app.plugins.asUser(createMockRequest({ obo: true })).github;
    const send = gateway("add_issue_comment", { readOnlyHint: false });
    await expect(
      git.callTool({
        name: "add_issue_comment",
        input: z.strictObject({ body: z.string() }),
        arguments: { body: "no" },
        output: z.object({}),
      }),
    ).rejects.toThrow("denied");
    expect(send).toHaveBeenCalledTimes(3);
  } finally {
    await app.close();
  }
});

test("a locally generated catalog keeps viewer identity and obeys the plugin allowlist", async () => {
  const app = await createTestApp({
    plugins: [gmail({ serverWrites: ["save_draft"] })],
  });
  const toolSchemas = {
    find: z.strictObject({ query: z.string() }),
    save_draft: z.strictObject({ subject: z.string() }),
    send: z.strictObject({ id: z.string() }),
  };
  const toolAccess = {
    find: "read",
    save_draft: "write",
    send: "write",
  } satisfies Record<keyof typeof toolSchemas, "read" | "write">;
  try {
    const mail = app.plugins
      .asUser(createMockRequest({ obo: true }))
      .gmail.bindTools({ toolAccess, toolSchemas });
    const send = gateway("find", { readOnlyHint: true });
    await expect(mail.writeTool("send", { id: "test" })).rejects.toThrow(
      "denied",
    );
    expect(send).not.toHaveBeenCalled();
    send.mockResolvedValueOnce(
      Response.json({ id: 3, result: { content: [] } }),
    );
    await expect(
      mail.readTool("find", { query: "example" }),
    ).resolves.toMatchObject({ content: [] });
    const save = gateway("save_draft", { readOnlyHint: false });
    save.mockResolvedValueOnce(
      Response.json({ id: 3, result: { content: [] } }),
    );
    await expect(
      mail.writeTool("save_draft", { subject: "example" }),
    ).resolves.toMatchObject({ content: [] });
  } finally {
    await app.close();
  }
});
