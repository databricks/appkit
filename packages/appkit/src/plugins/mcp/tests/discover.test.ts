import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Plugins } from "../../../core/agent/types";
import { loadMcpDir } from "../discover";

let cwd: string;
beforeEach(() => {
  cwd = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-discover-"));
});
afterEach(() => {
  fs.rmSync(cwd, { recursive: true, force: true });
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

function write(rel: string, content: string) {
  const file = path.join(cwd, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

// A plain FunctionTool shape, so the temp module needs no imports.
const toolFile = (text: string) =>
  `export default { type: "function", description: ${JSON.stringify(text)}, execute: () => ${JSON.stringify(text)} };\n`;

function fakePlugins() {
  const toolkit = vi.fn((opts?: object) => ({
    [`genie.${JSON.stringify(opts ?? null)}`]: { __toolkitRef: true },
  }));
  const queries = vi.fn((opts: { only: string[] }) =>
    Object.fromEntries(opts.only.map((n) => [`query.${n}`, { query: n }])),
  );
  const plugins = {
    genie: { toolkit },
    files: { toolkit },
    lakebase: { toolkit },
    analytics: { toolkit, queries },
  } as unknown as Plugins;
  return { plugins, queries };
}

describe("loadMcpDir", () => {
  it("returns undefined without server/mcp/", async () => {
    expect(await loadMcpDir(cwd)).toBeUndefined();
  });

  it("fails instead of treating an unreadable server/mcp/ as absent", async () => {
    write("server/mcp/mcp.md", "---\nname: sales\n---\n");
    // A permission check needs a non-root user; root reads the folder anyway.
    if (process.getuid?.() === 0) return;
    fs.chmodSync(path.join(cwd, "server"), 0o000);
    try {
      await expect(loadMcpDir(cwd)).rejects.toThrow(/EACCES/);
    } finally {
      fs.chmodSync(path.join(cwd, "server"), 0o755);
    }
  });

  it("reads frontmatter fields and the body as instructions", async () => {
    write(
      "server/mcp/mcp.md",
      "---\nname: sales\ndescription: Sales tools\nallowedOrigins: [https://a.example]\n---\n\nUse these tools for sales.\n",
    );
    expect(await loadMcpDir(cwd)).toMatchObject({
      name: "sales",
      description: "Sales tools",
      allowedOrigins: ["https://a.example"],
      instructions: "Use these tools for sales.",
    });
  });

  it("rejects fields of the wrong type", async () => {
    write("server/mcp/mcp.md", "---\nname: [a]\n---\n");
    await expect(loadMcpDir(cwd)).rejects.toThrow(
      "invalid 'name:': expected a string",
    );
  });

  it("parses tools: like agents and maps queries: to analytics.queries()", async () => {
    write(
      "server/mcp/mcp.md",
      [
        "---",
        "tools:",
        "  - plugin:genie",
        "  - plugin:files: [uploads.read]",
        "  - plugin:lakebase: { prefix: db., rename: { query: q }, runAs: app }",
        "queries: [apps_list, untagged_apps]",
        "---",
      ].join("\n"),
    );
    const found = await loadMcpDir(cwd);
    const { plugins, queries } = fakePlugins();
    expect(Object.keys(found?.tools(plugins) ?? {})).toEqual([
      "genie.null",
      'genie.{"only":["uploads.read"]}',
      'genie.{"prefix":"db.","rename":{"query":"q"},"runAs":"app"}',
      "query.apps_list",
      "query.untagged_apps",
    ]);
    expect(queries).toHaveBeenCalledWith({
      only: ["apps_list", "untagged_apps"],
    });
  });

  it.each(["geni", "constructor"])(
    "names an unregistered plugin:%s instead of crashing",
    async (name) => {
      write("server/mcp/mcp.md", `---\ntools: [plugin:${name}]\n---\n`);
      const found = await loadMcpDir(cwd);
      expect(() => found?.tools(fakePlugins().plugins)).toThrow(
        `references 'plugin:${name}', but plugin '${name}' is not registered. Available: genie, files, lakebase, analytics`,
      );
    },
  );

  it("rejects a bare tool name and queries: without analytics", async () => {
    write("server/mcp/mcp.md", "---\ntools: [get_weather]\n---\n");
    await expect(loadMcpDir(cwd)).rejects.toThrow(
      "only 'plugin:NAME' entries are allowed",
    );
    write("server/mcp/mcp.md", "---\nqueries: [apps_list]\n---\n");
    const found = await loadMcpDir(cwd);
    expect(() => found?.tools({} as Plugins)).toThrow(
      "the analytics plugin is not registered",
    );
  });

  it.each([
    ["{ only: null }", "invalid 'only': expected a list of tool names"],
    ["{ only: writer }", "invalid 'only': expected a list of tool names"],
    ["[read, 1]", "invalid 'only': expected a list of tool names"],
    ["{ except: x }", "invalid 'except': expected a list of tool names"],
    ["{ prefix: [a] }", "invalid 'prefix': expected a string"],
    ["{ rename: { a: [b] } }", "invalid 'rename'"],
    ["{ runAs: 1 }", "invalid 'runAs'"],
    ["{ onlyy: [a] }", "unknown option 'onlyy'"],
    ["{ constructor: [a] }", "unknown option 'constructor'"],
  ])("rejects malformed toolkit options %s", async (opts, message) => {
    write("server/mcp/mcp.md", `---\ntools:\n  - plugin:files: ${opts}\n---\n`);
    await expect(loadMcpDir(cwd)).rejects.toThrow(message);
  });

  it("serves each tool file by its file name, skipping subfolders and declarations", async () => {
    write("server/mcp/tools/whoami.ts", toolFile("source"));
    // Not importable as a tool: importing it would fail setup.
    write(
      "server/mcp/tools/whoami.d.ts",
      "export declare const value: number;\n",
    );
    write("server/mcp/tools/nested/skip.ts", toolFile("nested"));
    write("server/mcp/tools/notes.md", "not a tool");
    const found = await loadMcpDir(cwd);
    const tools = found?.tools({} as Plugins) ?? {};
    expect(Object.keys(tools)).toEqual(["whoami"]);
    expect(found?.instructions).toBeUndefined();
  });

  it("skips a built tool whose source is a symlink, as development does", async () => {
    write("server/mcp/tools/whoami.ts", toolFile("source"));
    write("elsewhere/linked.ts", toolFile("linked"));
    fs.symlinkSync(
      path.join(cwd, "elsewhere/linked.ts"),
      path.join(cwd, "server/mcp/tools/linked.ts"),
    );
    const served = async () =>
      Object.keys((await loadMcpDir(cwd))?.tools({} as Plugins) ?? {});
    expect(await served()).toEqual(["whoami"]);
    // A glob build follows the link and emits it; production must not serve it either.
    write("dist/mcp/tools/whoami.js", toolFile("dist"));
    write("dist/mcp/tools/linked.js", toolFile("linked"));
    expect(await served()).toEqual(["whoami"]);
  });

  it("skips compiled output whose source was deleted, also with no tools/ folder left, with a warning", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    write("server/mcp/tools/whoami.ts", toolFile("source"));
    write("dist/mcp/tools/whoami.js", toolFile("dist"));
    write("dist/mcp/tools/removed.js", toolFile("stale"));
    const served = async () =>
      Object.keys((await loadMcpDir(cwd))?.tools({} as Plugins) ?? {});
    expect(await served()).toEqual(["whoami"]);
    expect(warn.mock.calls.flat().join("\n")).toContain(
      "dist/mcp/tools/removed.js",
    );
    // server/mcp/ still ships (mcp.md is read from it), so leftover output isn't served.
    fs.rmSync(path.join(cwd, "server/mcp/tools"), { recursive: true });
    expect(await served()).toEqual([]);
  });

  it("in development serves the .ts sources even when compiled output exists", async () => {
    vi.stubEnv("NODE_ENV", "development");
    write("server/mcp/tools/whoami.ts", toolFile("source"));
    write("server/mcp/tools/added.ts", toolFile("added"));
    write("dist/mcp/tools/whoami.js", toolFile("dist"));
    const run = async () => {
      const tools = (await loadMcpDir(cwd))?.tools({} as Plugins) ?? {};
      return Object.fromEntries(
        Object.entries(tools).map(([key, value]) => [
          key,
          (value as { description: string }).description,
        ]),
      );
    };
    // New source with no compiled copy is picked up too.
    expect(await run()).toEqual({ whoami: "source", added: "added" });
  });

  it("in production warns about a source tool with no compiled copy", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    write("server/mcp/tools/whoami.ts", toolFile("source"));
    write("server/mcp/tools/added.ts", toolFile("added"));
    write("dist/mcp/tools/whoami.js", toolFile("dist"));
    const served = async () =>
      Object.keys((await loadMcpDir(cwd))?.tools({} as Plugins) ?? {});
    expect(await served()).toEqual(["whoami"]);
    const warned = warn.mock.calls.flat().join("\n");
    expect(warned).toContain("server/mcp/tools/added.ts");
    expect(warned).toContain("no compiled copy");
  });

  it("prefers dist/ then build/ over source", async () => {
    write("server/mcp/tools/whoami.ts", toolFile("source"));
    write("build/mcp/tools/whoami.mjs", toolFile("build"));
    write("build/mcp/tools/whoami.d.mjs", "export {};\n");
    const run = async () => {
      const tools = (await loadMcpDir(cwd))?.tools({} as Plugins) ?? {};
      return (tools.whoami as { description: string }).description;
    };
    expect(await run()).toBe("build");
    write("dist/mcp/tools/whoami.js", toolFile("dist"));
    expect(await run()).toBe("dist");
  });

  it("rejects a tool file without a tool() default export", async () => {
    write("server/mcp/tools/bad.ts", "export const value = 1;\n");
    await expect(loadMcpDir(cwd)).rejects.toThrow(
      "must default-export a tool()",
    );
  });

  it("rejects a name served twice", async () => {
    write("server/mcp/mcp.md", "---\nqueries: [whoami]\n---\n");
    write("server/mcp/tools/query.whoami.ts", toolFile("file"));
    const found = await loadMcpDir(cwd);
    expect(() => found?.tools(fakePlugins().plugins)).toThrow(
      'MCP tool "query.whoami" is defined twice',
    );
  });

  it("rejects a tool file named __proto__ instead of dropping it, and keeps constructor", async () => {
    write("server/mcp/tools/__proto__.ts", toolFile("__proto__"));
    const found = await loadMcpDir(cwd);
    expect(() => found?.tools({} as Plugins)).toThrow(
      'MCP tool name "__proto__" is reserved',
    );
    fs.rmSync(path.join(cwd, "server/mcp/tools/__proto__.ts"));
    write("server/mcp/tools/constructor.ts", toolFile("constructor"));
    const kept = await loadMcpDir(cwd);
    expect(Object.keys(kept?.tools({} as Plugins) ?? {})).toEqual([
      "constructor",
    ]);
  });
});
