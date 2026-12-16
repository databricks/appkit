import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import express from "express";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { AppKitMcpClient } from "../../../connectors/mcp/client";
import { getCallerContext } from "../../../context/execution-context";
import {
  defineTool,
  executeFromRegistry,
} from "../../../core/agent/tools/define-tool";
import { tool } from "../../../core/agent/tools/tool";
import { AuthenticationError } from "../../../errors";
import { createTestPluginContext } from "../../../testing/test-plugin-context";
import { McpPlugin } from "../mcp";

// A plugin tool registry whose schema check fails only in zod (the JSON Schema allows odd numbers).
const reportsRegistry = {
  count: defineTool({
    description: "count",
    schema: z.object({ n: z.number().refine((n) => n % 2 === 0) }),
    execute: ({ n }) => `even ${n}`,
  }),
};

const token = {
  "x-forwarded-access-token": "token",
  "x-forwarded-user": "alice",
};
const headers = {
  "content-type": "application/json",
  accept: "application/json, text/event-stream",
  "mcp-protocol-version": "2025-03-26",
};

describe("MCP HTTP", () => {
  let server: Server;
  let url: string;
  let fake: ReturnType<typeof createTestPluginContext>;
  beforeEach(async () => {
    fake = createTestPluginContext(
      {
        lakebase: {
          query: () => getCallerContext()?.principal.userId ?? "app",
        },
        reports: {
          count: (args: unknown) =>
            executeFromRegistry(reportsRegistry, "count", args),
        },
      },
      {
        env: { NODE_ENV: "test", DATABRICKS_HOST: "https://workspace.example" },
      },
    );
    const definition = fake.providers.get("lakebase")?.tools[0];
    if (!definition) throw new Error("Missing Lakebase definition");
    definition.annotations = { effect: "read" };
    const app = express();
    app.use((req, _res, next) =>
      req.headers["x-test-401"]
        ? next(
            new AuthenticationError("secret", {
              clientMessage: "Login required",
            }),
          )
        : next(),
    );
    app.use((req, _res, next) =>
      req.headers["x-test-500"]
        ? next(new Error("sensitive server failure"))
        : next(),
    );
    app.use(express.json({ limit: "1kb" }));
    fake.ctx.registerAsRouteTarget({ addExtension: (fn) => fn(app) });
    const plugin = new McpPlugin({
      name: "mcp",
      serverName: "test",
      context: fake.ctx,
      allowedOrigins: ["https://allowed.example"],
      tools: (plugins: any) => ({
        ...plugins.lakebase.toolkit({ runAs: "app" }),
        ...plugins.reports.toolkit({ only: ["count"], runAs: "app" }),
        even: tool({
          description: "even",
          schema: z.object({ n: z.number().refine((n) => n % 2 === 0) }),
          runAs: "app",
          annotations: { effect: "read" },
          execute: ({ n }) => `even ${n}`,
        }),
        // Legitimate output that happens to read like a validation failure.
        echo: tool({
          description: "echo",
          schema: z.object({}),
          runAs: "app",
          annotations: { effect: "read" },
          execute: () =>
            "Invalid arguments for nothing: this is the tool's real output",
        }),
        user: tool({
          description: "user",
          schema: z.object({}),
          scopes: ["sql"],
          execute: () => getCallerContext()?.principal.userId ?? "app",
        }),
        app: tool({
          description: "app",
          schema: z.object({}),
          runAs: "app",
          annotations: { effect: "read" },
          execute: () => getCallerContext()?.principal.userId ?? "app",
        }),
        scope: tool({
          description: "scope",
          schema: z.object({}),
          runAs: "app",
          execute: () => {
            throw new Error("required scopes: sql [ReqId: private]");
          },
        }),
        failure: tool({
          description: "failure",
          schema: z.object({}),
          runAs: "app",
          execute: () => {
            throw new Error("private detail");
          },
        }),
        // Keys that exist on Object.prototype are still valid tool names.
        constructor: tool({
          description: "constructor",
          schema: z.object({}),
          runAs: "app",
          annotations: { effect: "read" },
          execute: () => "built",
        }),
        toString: tool({
          description: "toString",
          schema: z.object({}),
          runAs: "app",
          annotations: { effect: "read" },
          execute: () => "text",
        }),
      }),
    });
    await plugin.setup();
    server = await new Promise((resolve) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });
    url = `http://127.0.0.1:${(server.address() as { port: number }).port}/mcp`;
  });
  afterEach(async () => {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve())),
    );
    fake.restore?.();
    vi.restoreAllMocks();
  });
  async function rpc(
    method: string,
    params: object = {},
    extra: Record<string, string> = {},
  ) {
    const response = await fetch(url, {
      method: "POST",
      headers: { ...headers, ...extra },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    const text = await response.text();
    const payload = text.startsWith("event:")
      ? (
          text.split("\n").find((line) => line.startsWith("data: ")) ?? ""
        ).slice(6)
      : text;
    return { response, body: JSON.parse(payload) as any };
  }
  async function call(name: string, extra: Record<string, string> = {}) {
    return (await rpc("tools/call", { name, arguments: {} }, extra)).body
      .result;
  }
  it("runs user and app tools on one endpoint; Lakebase remains app with a caller", async () => {
    expect((await call("user", token)).content[0].text).toBe("alice");
    expect((await call("app", token)).content[0].text).toBe("app");
    expect((await call("lakebase.query", token)).content[0].text).toBe("app");
    const missing = await call("user");
    expect(missing.isError).toBe(true);
    expect(missing.content[0].text).toContain("sql");
    const noUser = await call("user", {
      "x-forwarded-access-token": "token",
    });
    expect(noUser.isError).toBe(true);
    expect(noUser.content[0].text).toBe(
      'Tool "user" received a user token without a user ID (x-forwarded-user).',
    );
    expect((await call("app")).content[0].text).toBe("app");
  });
  it("sanitizes errors and returns missing scope", async () => {
    const log = vi.spyOn(console, "error");
    expect((await call("scope")).content[0].text).toContain("sql");
    const failure = await call("failure");
    expect(failure.isError).toBe(true);
    expect(failure.content[0].text).toBe('Tool "failure" failed.');
    expect(log.mock.calls.flat().join(" ")).toContain("private detail");
  });
  it("returns a tool's own argument rejection as isError, without guessing from text", async () => {
    const run = async (name: string, args: object) =>
      (await rpc("tools/call", { name, arguments: args })).body.result;
    // tool(): the zod refinement fails after the JSON Schema check passed.
    const developer = await run("even", { n: 3 });
    expect(developer.isError).toBe(true);
    expect(developer.content[0].text).toContain(
      "Invalid arguments for tool: n",
    );
    expect(await run("even", { n: 4 })).toEqual({
      content: [{ type: "text", text: "even 4" }],
    });
    // A plugin toolkit tool validated by executeFromRegistry.
    const plugin = await run("reports.count", { n: 3 });
    expect(plugin.isError).toBe(true);
    expect(plugin.content[0].text).toContain("Invalid arguments for count: n");
    expect((await run("reports.count", { n: 2 })).isError).toBeUndefined();
    // Text alone never makes a result an error.
    const echo = await run("echo", {});
    expect(echo.isError).toBeUndefined();
    expect(echo.content[0].text).toContain("this is the tool's real output");
  });
  it("lists names and annotations", async () => {
    const { body } = await rpc("tools/list");
    expect(body.result.tools.map((t: any) => t.name)).toEqual([
      "lakebase.query",
      "reports.count",
      "even",
      "echo",
      "user",
      "app",
      "scope",
      "failure",
      "constructor",
      "toString",
    ]);
    expect((await call("constructor")).content[0].text).toBe("built");
    expect((await call("toString")).content[0].text).toBe("text");
    // An unregistered name that exists on Object.prototype is still unknown.
    expect(
      (await rpc("tools/call", { name: "hasOwnProperty", arguments: {} })).body
        .error.code,
    ).toBe(-32602);
    expect(
      body.result.tools.find((t: any) => t.name === "app").annotations
        .readOnlyHint,
    ).toBe(true);
  });
  it("maps parser and authentication errors", async () => {
    const bad = await fetch(url, { method: "POST", headers, body: "{" });
    expect(bad.status).toBe(400);
    const allowedBad = await fetch(url, {
      method: "POST",
      headers: { ...headers, origin: "https://allowed.example" },
      body: "{",
    });
    expect(allowedBad.status).toBe(400);
    expect(allowedBad.headers.get("access-control-allow-origin")).toBe(
      "https://allowed.example",
    );
    expect(((await bad.json()) as any).error.code).toBe(-32700);
    const large = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify({ value: "x".repeat(2000) }),
    });
    expect(large.status).toBe(413);
    expect(((await large.json()) as any).error.code).toBe(-32600);
    const auth = await fetch(url, {
      method: "POST",
      headers: { ...headers, "x-test-401": "1" },
      body: "{}",
    });
    expect(auth.status).toBe(401);
    expect(((await auth.json()) as any).error).toEqual({
      code: -32000,
      message: "Login required",
    });
  });
  it("applies Origin policy and GET/DELETE return 405", async () => {
    expect(
      (
        await rpc(
          "tools/list",
          {},
          {
            origin: "https://public.example",
            "x-forwarded-host": "public.example",
            "x-forwarded-proto": "https",
          },
        )
      ).response.status,
    ).toBe(200);
    // A chain of proxies: the first X-Forwarded-Host is the one the browser saw.
    expect(
      (
        await rpc(
          "tools/list",
          {},
          {
            origin: "https://public.example",
            "x-forwarded-host": "public.example, inner.proxy",
            "x-forwarded-proto": "https",
          },
        )
      ).response.status,
    ).toBe(200);
    for (const origin of [
      undefined,
      new URL(url).origin,
      "https://allowed.example",
    ])
      expect(
        (await rpc("tools/list", {}, origin ? { origin } : {})).response.status,
      ).toBe(200);
    for (const origin of ["https://foreign.example", "null", "not a url", ""])
      expect((await rpc("tools/list", {}, { origin })).response.status).toBe(
        403,
      );
    const allowed = "https://allowed.example";
    expect(
      (await rpc("tools/list", {}, { origin: allowed })).response.headers.get(
        "access-control-allow-origin",
      ),
    ).toBe(allowed);
    expect(
      (
        await rpc("tools/list", {}, { origin: new URL(url).origin })
      ).response.headers.get("access-control-allow-origin"),
    ).toBeNull();
    const preflight = await fetch(url, {
      method: "OPTIONS",
      headers: {
        origin: allowed,
        "access-control-request-method": "POST",
        "access-control-request-headers":
          "content-type, mcp-protocol-version, x-forwarded-access-token",
      },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBe(allowed);
    expect(preflight.headers.get("access-control-allow-methods")).toBe("POST");
    const allowHeaders = preflight.headers.get("access-control-allow-headers");
    expect(allowHeaders).toContain("content-type");
    expect(allowHeaders).toContain("mcp-protocol-version");
    // Sent by the pinned SDK's modern requests.
    expect(allowHeaders).toContain("mcp-method");
    expect(allowHeaders).toContain("mcp-name");
    // Identity headers are never allowed, whatever the preflight asks for.
    expect(allowHeaders).not.toContain("x-forwarded");
    // Same host as the request but another scheme: cross-origin, so a listed one gets CORS.
    const otherScheme = {
      origin: allowed,
      "x-forwarded-host": "allowed.example",
      "x-forwarded-proto": "http",
    };
    expect(
      (await rpc("tools/list", {}, otherScheme)).response.headers.get(
        "access-control-allow-origin",
      ),
    ).toBe(allowed);
    const otherSchemePreflight = await fetch(url, {
      method: "OPTIONS",
      headers: { ...otherScheme, "access-control-request-method": "POST" },
    });
    expect(otherSchemePreflight.status).toBe(204);
    expect(
      otherSchemePreflight.headers.get("access-control-allow-origin"),
    ).toBe(allowed);
    // Truly same origin (scheme included) needs no CORS headers.
    expect(
      (
        await rpc(
          "tools/list",
          {},
          { ...otherScheme, "x-forwarded-proto": "https" },
        )
      ).response.headers.get("access-control-allow-origin"),
    ).toBeNull();
    const foreignPreflight = await fetch(url, {
      method: "OPTIONS",
      headers: {
        origin: "https://foreign.example",
        "access-control-request-method": "POST",
      },
    });
    expect(foreignPreflight.status).toBe(403);
    expect(
      foreignPreflight.headers.get("access-control-allow-origin"),
    ).toBeNull();
    for (const method of ["GET", "DELETE"]) {
      const res = await fetch(url, { method });
      expect(res.status).toBe(405);
      expect(res.headers.get("allow")).toBe("POST");
    }
  });
  it("works with AppKitMcpClient 2025-03-26", async () => {
    const client = new AppKitMcpClient(
      "https://workspace.example",
      async () => ({}),
      {
        workspaceHostname: "workspace.example",
        trustedHosts: new Set(),
        allowLocalhost: true,
      },
    );
    await client.connect({ name: "local", url });
    expect(client.getAllToolDefinitions().map((t) => t.name)).toContain(
      "mcp.local.app",
    );
    expect(await client.callTool("mcp.local.app", {})).toBe("app");
    await client.close();
  });
});

describe("MCP through AppKit", () => {
  async function rpc(
    app: { post: (path: string, options: object) => Promise<Response> },
    method: string,
    params: object = {},
  ) {
    const response = await app.post("/mcp", {
      headers,
      body: { jsonrpc: "2.0", id: 1, method, params },
    });
    const raw = await response.text();
    const data = raw.startsWith("event:")
      ? (raw.split("\n").find((line) => line.startsWith("data: ")) ?? "").slice(
          6,
        )
      : raw;
    return JSON.parse(data);
  }
  const initialize = {
    protocolVersion: "2025-03-26",
    capabilities: {},
    clientInfo: { name: "test", version: "1" },
  };

  // Discovery reads <cwd>/server/mcp, so these run in a temp cwd.
  let restoreCwd: (() => void) | undefined;
  afterEach(() => {
    restoreCwd?.();
    restoreCwd = undefined;
  });
  function chdirWithMcp(files: Record<string, string>) {
    const tmp = mkdtempSync(join(tmpdir(), "mcp-app-"));
    for (const [rel, content] of Object.entries(files)) {
      mkdirSync(dirname(join(tmp, rel)), { recursive: true });
      writeFileSync(join(tmp, rel), content);
    }
    const prior = process.cwd();
    process.chdir(tmp);
    restoreCwd = () => {
      process.chdir(prior);
      rmSync(tmp, { recursive: true, force: true });
    };
  }
  const discovered = {
    "server/mcp/mcp.md": "---\nname: sales\n---\n\nAnswer sales questions.\n",
    "server/mcp/tools/hello.ts":
      'export default { type: "function", description: "hello", runAs: "app", execute: () => "world" };\n',
  };

  it("discovers server/mcp/: name, instructions, app-name description and file tools", async () => {
    chdirWithMcp(discovered);
    const { createTestApp } = await import("../../../testing/create-test-app");
    const { mcp } = await import("../mcp");
    const app = await createTestApp({
      plugins: [mcp()],
      env: { DATABRICKS_APP_NAME: "sales-app" },
    });
    try {
      const { result } = await rpc(app, "initialize", initialize);
      expect(result.serverInfo).toMatchObject({
        name: "sales",
        description: "sales-app",
      });
      expect(result.instructions).toBe("Answer sales questions.");
      const list = (await rpc(app, "tools/list")).result.tools;
      expect(list.map((t: any) => t.name)).toEqual(["hello"]);
    } finally {
      await app.close();
    }
  });

  it("serves only code tools when mcp({ tools }) is set, warning once that mcp.md is ignored", async () => {
    chdirWithMcp(discovered);
    const warn = vi.spyOn(console, "warn");
    const { createTestApp } = await import("../../../testing/create-test-app");
    const { mcp } = await import("../mcp");
    const app = await createTestApp({
      plugins: [
        mcp({
          name: "code",
          tools: () => ({
            fromCode: tool({
              description: "code",
              schema: z.object({}),
              runAs: "app",
              execute: () => "code",
            }),
          }),
        }),
      ],
    });
    try {
      const { result } = await rpc(app, "initialize", initialize);
      expect(result.serverInfo.name).toBe("code");
      expect(result.instructions).toBeUndefined();
      const list = (await rpc(app, "tools/list")).result.tools;
      expect(list.map((t: any) => t.name)).toEqual(["fromCode"]);
      const ignored = warn.mock.calls
        .flat()
        .filter((line) => line.includes("server/mcp/mcp.md is ignored"));
      expect(ignored).toHaveLength(1);
      expect(ignored[0]).toContain("allowedOrigins");
      expect(ignored[0]).toContain("server/mcp/tools/");
    } finally {
      await app.close();
    }
  });

  it("points at mcp({ name }) when tools are given without a name", async () => {
    chdirWithMcp({});
    const { createTestApp } = await import("../../../testing/create-test-app");
    const { mcp } = await import("../mcp");
    const err = await createTestApp({
      plugins: [mcp({ tools: () => ({}) })],
    }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toContain("set mcp({ name })");
    expect((err as Error).message).not.toContain(
      "set `name` in server/mcp/mcp.md",
    );
  });

  it("warns and leaves /mcp unmounted without server/mcp/ or tools", async () => {
    chdirWithMcp({});
    const warn = vi.spyOn(console, "warn");
    const { createTestApp } = await import("../../../testing/create-test-app");
    const { mcp } = await import("../mcp");
    const app = await createTestApp({ plugins: [mcp()] });
    try {
      expect(warn.mock.calls.flat().join(" ")).toContain(
        "No server/mcp/ folder and no mcp({ tools }): /mcp serves no tools",
      );
      expect((await app.post("/mcp", { headers, body: {} })).status).toBe(404);
    } finally {
      await app.close();
    }
  });

  it("preserves the configured server name and catches the server parser's 413", async () => {
    const { createTestApp } = await import("../../../testing/create-test-app");
    const { mcp } = await import("../mcp");
    const app = await createTestApp({
      plugins: [
        mcp({
          name: "sales",
          tools: () => ({
            hello: tool({
              description: "hello",
              schema: z.object({}),
              runAs: "app",
              execute: () => "world",
            }),
          }),
        }),
      ],
    });
    try {
      const response = await app.post("/mcp", {
        headers,
        body: {
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-03-26",
            capabilities: {},
            clientInfo: { name: "test", version: "1" },
          },
        },
      });
      const raw = await response.text();
      const data = raw.startsWith("event:")
        ? (
            raw.split("\n").find((line) => line.startsWith("data: ")) ?? ""
          ).slice(6)
        : raw;
      expect(JSON.parse(data).result.serverInfo.name).toBe("sales");
      const large = await app.post("/mcp", {
        headers,
        body: { data: "x".repeat(1_100_000) },
      });
      expect(large.status).toBe(413);
      expect(((await large.json()) as any).error.code).toBe(-32600);
    } finally {
      await app.close();
    }
  });
});
