import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { currentViewer, managedViewer } from "../managed-viewer";

const host = "https://workspace.example";
vi.mock("../host-policy", async (original) => ({
  ...(await original<typeof import("../host-policy")>()),
  assertResolvedHostSafe: vi.fn(),
}));
const send = vi.fn<typeof fetch>();
function viewer(token: string) {
  return managedViewer(
    {
      authenticate: async (headers) => {
        headers.set("Authorization", "Bearer " + token);
      },
    },
    host,
    null,
  );
}
function answer(data: object) {
  return Response.json({
    id: 2,
    result: { content: [{ type: "text", text: JSON.stringify(data) }] },
  });
}
function initialize() {
  send
    .mockResolvedValueOnce(Response.json({ id: 1, result: {} }))
    .mockResolvedValueOnce(new Response(null, { status: 202 }));
}
beforeEach(() => {
  send.mockReset();
  vi.stubGlobal("fetch", send);
  vi.stubEnv("DATABRICKS_HOST", host);
  vi.stubEnv("DATABRICKS_WORKSPACE_ID", "42");
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

test("rejects app identity even in development", async () => {
  vi.stubEnv("NODE_ENV", "development");
  await expect(currentViewer(null)).rejects.toThrow("missing_viewer");
  expect(send).not.toHaveBeenCalled();
});

test("binds each session and all messages to one viewer", async () => {
  const api = host;
  send.mockImplementation(async (url, options) => {
    expect(url).toBe(api + "/ai-gateway/mcp-services/system.ai.google_drive");
    expect(options?.redirect).toBe("error");
    const headers = new Headers(options?.headers);
    expect(headers.get("x-databricks-org-id")).toBe("42");
    const actor = headers.get("authorization");
    if (!actor || typeof options?.body !== "string")
      throw new Error("missing request");
    const message = JSON.parse(options.body);
    if (message.method === "initialize")
      return Response.json(
        { id: 1, result: {} },
        { headers: { "Mcp-Session-Id": actor } },
      );
    expect(headers.get("mcp-session-id")).toBe(actor);
    if (message.method === "notifications/initialized")
      return new Response(null, { status: 202 });
    expect(message.params).toEqual({
      name: "google_drive_list_recent",
      arguments: { max_results: 10, include_folders: false },
    });
    return answer({
      items: [
        {
          id: "doc",
          name: actor,
          modifiedTime: "2026-12-01T00:00:00Z",
          owner: "private",
        },
      ],
    });
  });
  const alice = viewer("alice").googleDrive;
  const bob = viewer("bob").googleDrive;
  expect(alice.signInUrl).toBe(
    host + "/mcp-service-login?name=system.ai.google_drive&o=42",
  );
  const results = await Promise.all([alice.listRecent(), bob.listRecent()]);
  expect(results).toEqual(
    ["alice", "bob"].map((actor) => [
      {
        name: "Bearer " + actor,
        link: "https://drive.google.com/open?id=doc",
        modifiedTime: "2026-12-01T00:00:00Z",
      },
    ]),
  );
  expect(send).toHaveBeenCalledTimes(6);
});
test("discovery accepts streamable MCP and never reads files", async () => {
  initialize();
  send.mockResolvedValueOnce(
    new Response(
      'data: {"id":2,"result":{"tools":[{"name":"google_drive_list_recent"}]}}\n\n',
      { headers: { "content-type": "text/event-stream" } },
    ),
  );
  await viewer("token").googleDrive.check();
  expect(send).toHaveBeenCalledTimes(3);
  expect(send.mock.calls[2]?.[1]?.body).toContain("tools/list");
});
test("GitHub limits reads to open pull requests and constructs links", async () => {
  const github = viewer("token").github;
  await expect(
    github.listPullRequests({ owner: "test", repo: "../bad" }),
  ).rejects.toThrow("invalid_input");
  expect(send).not.toHaveBeenCalled();
  initialize();
  send.mockResolvedValueOnce(
    answer([{ title: "change", number: 1, body: "private" }]),
  );
  expect(
    await github.listPullRequests({ owner: "test", repo: "sample" }),
  ).toEqual([
    {
      title: "change",
      number: 1,
      link: "https://github.com/test/sample/pull/1",
    },
  ]);
  expect(send.mock.calls[2]?.[0]).toBe(
    host + "/ai-gateway/mcp-services/system.ai.github",
  );
  expect(send.mock.calls[2]?.[1]?.body).toContain(
    '"state":"open","perPage":10',
  );
});
test("distinguishes sign-in, denied access and upstream failure", async () => {
  const git = viewer("token").github;
  for (const challenged of [true, false]) {
    const headers = new Headers();
    if (challenged)
      headers.set(
        "www-authenticate",
        'Bearer resource_metadata="https://workspace.example/.well-known/oauth-protected-resource/ai-gateway/mcp-services/system.ai.github"',
      );
    send.mockResolvedValueOnce(
      Response.json(
        { id: 1, error: { code: -32006 } },
        { status: 401, headers },
      ),
    );
    await expect(git.check()).rejects.toThrow(
      challenged ? "needs_login" : "denied",
    );
  }
  send.mockResolvedValueOnce(new Response(null, { status: 403 }));
  await expect(git.check()).rejects.toThrow("denied");
  send.mockResolvedValueOnce(
    Response.json({
      id: 1,
      error: {
        code: -32042,
        data: {
          elicitations: [{ mode: "url", url: "https://elsewhere.example" }],
        },
      },
    }),
  );
  await expect(git.check()).rejects.toThrow("denied");
  initialize();
  send.mockResolvedValueOnce(answer({ files: [] }));
  await expect(viewer("token").googleDrive.listRecent()).rejects.toThrow(
    "unavailable",
  );
});

test("repository search uses the managed endpoint and returns typed results", async () => {
  const git = viewer("viewer").github;
  await expect(git.searchRepositories(" ")).rejects.toThrow("invalid_input");
  expect(send).not.toHaveBeenCalled();
  initialize();
  send.mockResolvedValueOnce(
    answer({
      items: [
        {
          full_name: "acme/example",
          private: true,
          stargazers_count: 3,
          language: "Go",
          html_url: "https://ignored.example",
          owner: { email: "private" },
        },
      ],
    }),
  );
  expect(await git.searchRepositories("example")).toEqual([
    {
      owner: "acme",
      repo: "example",
      isPrivate: true,
      stars: 3,
      description: null,
      language: "Go",
      link: "https://github.com/acme/example",
    },
  ]);
  expect(send.mock.calls[2]?.[0]).toBe(
    host + "/ai-gateway/mcp-services/system.ai.github",
  );
  expect(send.mock.calls[2]?.[1]?.body).toContain(
    '"name":"search_repositories"',
  );
});
test("browsing reads a single directory or text resource and never follows links", async () => {
  const git = viewer("viewer").github;
  const repo = { owner: "acme", repo: "example" };
  for (const path of ["../bad", "src/*", "//", "src/../test", "bad\\path"]) {
    await expect(git.getContents({ ...repo, path })).rejects.toThrow(
      "invalid_input",
    );
  }
  expect(send).not.toHaveBeenCalled();
  initialize();
  const entry = { name: "example.txt", type: "file", path: "example.txt" };
  send.mockResolvedValueOnce(
    answer([{ ...entry, download_url: "https://ignored.example" }]),
  );
  expect(await git.getContents({ ...repo, path: "/" })).toEqual({
    kind: "directory",
    entries: [{ ...entry, canOpen: true }],
  });
  expect(send.mock.calls[2]?.[1]?.body).toContain('"name":"get_file_contents"');
  initialize();
  send.mockResolvedValueOnce(
    Response.json({
      id: 2,
      result: {
        content: [
          { type: "text", text: "status" },
          {
            type: "resource",
            resource: { text: "<example>", uri: "repo://example" },
          },
        ],
      },
    }),
  );
  expect(await git.getContents({ ...repo, path: entry.path })).toEqual({
    kind: "file",
    text: "<example>",
  });
  initialize();
  send.mockResolvedValueOnce(
    Response.json({
      id: 2,
      result: {
        content: [
          { type: "text", text: "status" },
          { type: "resource", resource: { blob: "AAAA" } },
        ],
      },
    }),
  );
  await expect(git.getContents({ ...repo, path: "file.bin" })).rejects.toThrow(
    "unavailable",
  );
  expect(send).toHaveBeenCalledTimes(9);
});

function discovery(name: string, readOnlyHint: boolean) {
  initialize();
  send.mockResolvedValueOnce(
    Response.json({
      id: 2,
      result: {
        tools: [
          {
            name,
            inputSchema: { type: "object" },
            annotations: { readOnlyHint },
          },
        ],
      },
    }),
  );
}

test("checks read annotations before calling a mail tool and drops extra fields", async () => {
  const mail = viewer("alice").gmail;
  discovery("gmail_search", false);
  await expect(mail.search("project")).rejects.toThrow("denied");
  expect(send).toHaveBeenCalledTimes(3);
  discovery("gmail_search", true);
  send.mockResolvedValueOnce(
    Response.json({
      id: 3,
      result: {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              items: [
                {
                  id: "1",
                  subject: "hello",
                  from: "team",
                  snippet: "snippet",
                  date: "",
                  body: "omit",
                },
                { id: "2", error: "Failed to load message details" },
              ],
            }),
          },
        ],
      },
    }),
  );
  expect(await mail.search("project")).toEqual([
    {
      kind: "message",
      id: "1",
      subject: "hello",
      sender: "team",
      snippet: "snippet",
      date: null,
    },
    { kind: "unavailable", id: "2" },
  ]);
});

test("rejects invalid ranges locally and preserves all-day calendar dates", async () => {
  const calendar = viewer("alice").googleCalendar;
  const from = "2026-01-01T00:00:00Z",
    to = "2026-01-02T00:00:00Z";
  await expect(calendar.listEvents({ from: to, to: from })).rejects.toThrow(
    "invalid_input",
  );
  expect(send).not.toHaveBeenCalled();
  discovery("calendar_event_list", true);
  send.mockResolvedValueOnce(
    Response.json({
      id: 3,
      result: {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              items: [
                {
                  id: "1",
                  summary: "holiday",
                  start: { date: "2026-01-01" },
                  end: { date: "2026-01-02" },
                },
              ],
            }),
          },
        ],
      },
    }),
  );
  expect(await calendar.listEvents({ from, to })).toEqual([
    {
      id: "1",
      title: "holiday",
      start: { kind: "date", value: "2026-01-01" },
      end: { kind: "date", value: "2026-01-02" },
    },
  ]);
});

test("limits the total streamed payload across notifications", async () => {
  initialize();
  send.mockResolvedValueOnce(
    new Response(
      ": " +
        "x".repeat(1024 * 1024) +
        '\n\ndata: {"id":2,"result":{"tools":[]}}\n\n',
      { headers: { "content-type": "text/event-stream" } },
    ),
  );
  await expect(viewer("alice").mcp("slack").listTools()).rejects.toThrow(
    "unavailable",
  );
});

test("follows tool discovery cursors but rejects a repeated one", async () => {
  initialize();
  for (const id of [2, 3])
    send.mockResolvedValueOnce(
      Response.json({ id, result: { tools: [], nextCursor: "same" } }),
    );
  await expect(viewer("alice").mcp("slack").listTools()).rejects.toThrow(
    "unavailable",
  );
  expect(send).toHaveBeenCalledTimes(4);
  expect(send.mock.calls[3]?.[1]?.body).toContain('"cursor":"same"');
});

test("browses an immutable branch snapshot and projects only the commit subject", async () => {
  const git = viewer("alice").github;
  const repo = { owner: "org", repo: "sample" };
  const sha = "a".repeat(40);
  initialize();
  const branch = { name: "feature/test", sha, protected: false };
  send.mockResolvedValueOnce(answer([{ ...branch, extra: "private" }]));
  expect(await git.listBranches({ ...repo, page: 2 })).toEqual([branch]);
  initialize();
  send.mockResolvedValueOnce(
    answer([
      {
        sha,
        commit: {
          message: "Fix a bug\r\n\r\nprivate details",
          author: { email: "private" },
        },
        html_url: "https://ignored.example",
      },
    ]),
  );
  expect(await git.listCommits({ ...repo, sha, page: 1 })).toEqual([
    {
      sha,
      subject: "Fix a bug",
      link: "https://github.com/org/sample/commit/" + sha,
    },
  ]);
  initialize();
  send.mockResolvedValueOnce(answer([]));
  await git.getContents({ ...repo, sha, path: "src" });
  initialize();
  send.mockResolvedValueOnce(answer([]));
  await git.listCommits({ ...repo, sha: null, page: 2 });
  const calls = send.mock.calls.flatMap(([, init]) => {
    if (typeof init?.body !== "string") return [];
    const message = JSON.parse(init.body);
    return message.method === "tools/call" ? [message.params] : [];
  });
  expect(calls).toEqual([
    { name: "list_branches", arguments: { ...repo, page: 2, perPage: 10 } },
    { name: "list_commits", arguments: { ...repo, page: 1, sha, perPage: 10 } },
    { name: "get_file_contents", arguments: { ...repo, path: "src", sha } },
    { name: "list_commits", arguments: { ...repo, page: 2, perPage: 10 } },
  ]);
});

test("rejects malformed snapshots, extra parameters and upstream contract drift", async () => {
  const git = viewer("alice").github;
  const repo = { owner: "org", repo: "project" };
  for (const sha of ["main", "a".repeat(39), "x".repeat(40)]) {
    await expect(git.getContents({ ...repo, path: "/", sha })).rejects.toThrow(
      "invalid_input",
    );
    await expect(git.listCommits({ ...repo, sha, page: 1 })).rejects.toThrow(
      "invalid_input",
    );
  }
  for (const page of [0, 1.5, 101]) {
    await expect(git.listBranches({ ...repo, page })).rejects.toThrow(
      "invalid_input",
    );
    await expect(
      git.searchRepositories({ query: "project", page }),
    ).rejects.toThrow("invalid_input");
    await expect(git.listPullRequests({ ...repo, page })).rejects.toThrow(
      "invalid_input",
    );
  }
  const extra = { ...repo, page: 1, perPage: 100 };
  await expect(git.listBranches(extra)).rejects.toThrow("invalid_input");
  expect(send).not.toHaveBeenCalled();
  initialize();
  send.mockResolvedValueOnce(
    answer([{ name: "main", sha: "bad", protected: true }]),
  );
  await expect(git.listBranches({ ...repo, page: 1 })).rejects.toThrow(
    "unavailable",
  );
  initialize();
  send.mockResolvedValueOnce(
    answer([{ sha: "a".repeat(40), message: "wrong shape" }]),
  );
  await expect(
    git.listCommits({ ...repo, page: 1, sha: null }),
  ).rejects.toThrow("unavailable");
});
