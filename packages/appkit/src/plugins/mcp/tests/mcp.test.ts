import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import express from "express";
import type { PluginManifest } from "shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { AppKitMcpClient } from "../../../connectors/mcp/client";
import { getCallerContext } from "../../../context/execution-context";
import {
  defineTool,
  executeFromRegistry,
} from "../../../core/agent/tools/define-tool";
import { endpoint } from "../../../core/agent/tools/endpoint";
import { tool } from "../../../core/agent/tools/tool";
import { AuthenticationError } from "../../../errors";
import { Plugin, toPlugin } from "../../../plugin";
import { createTestPluginContext } from "../../../testing/test-plugin-context";
import { errorHandlerMiddleware } from "../../server";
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

// A plugin set up before mcp() whose middleware denies requests that carry x-deny: an access check.
class GatePlugin extends Plugin {
  static manifest = {
    name: "gate",
    displayName: "gate",
    version: "0.0.0",
    description: "denies requests that carry x-deny",
    resources: { required: [] },
  } as unknown as PluginManifest;
  async setup(): Promise<void> {
    this.context?.addMiddleware("/", (req, res, next) => {
      if (req.header("x-deny")) res.status(403).json({ error: "denied" });
      else next();
    });
  }
}
const gate = toPlugin(GatePlugin);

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
    expect(((await large.json()) as any).error).toEqual({
      code: -32600,
      message: "Request too large",
    });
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
  it("returns CORS headers on parser errors only for allowed origins", async () => {
    for (const origin of [
      "https://allowed.example",
      "https://foreign.example",
    ]) {
      const response = await fetch(url, {
        method: "POST",
        headers: { ...headers, origin },
        body: JSON.stringify({ value: "x".repeat(2000) }),
      });
      expect(response.status).toBe(413);
      expect(((await response.json()) as any).error.message).toBe(
        "Request too large",
      );
      expect(response.headers.get("access-control-allow-origin")).toBe(
        origin === "https://allowed.example" ? origin : null,
      );
      expect(
        response.headers.get("access-control-allow-credentials"),
      ).toBeNull();
      if (origin === "https://allowed.example")
        expect(response.headers.get("vary")).toContain("Origin");
    }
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

  it("answers CORS for allowedOrigins and leaves same-origin alone", async () => {
    const posted = await rpc(
      "tools/list",
      {},
      { origin: "https://allowed.example" },
    );
    expect(posted.response.status).toBe(200);
    expect(posted.response.headers.get("access-control-allow-origin")).toBe(
      "https://allowed.example",
    );
    expect(posted.response.headers.get("vary")).toContain("Origin");
    expect(
      posted.response.headers.get("access-control-allow-credentials"),
    ).toBeNull();

    // A listed origin on the same host gets CORS too: its scheme may differ.
    const sameHost = await fetch(url, {
      method: "OPTIONS",
      headers: {
        origin: "https://allowed.example",
        "x-forwarded-host": "allowed.example",
        "access-control-request-method": "POST",
      },
    });
    expect(sameHost.status).toBe(204);
    expect(sameHost.headers.get("access-control-allow-origin")).toBe(
      "https://allowed.example",
    );

    // Same-origin and no-Origin requests get no CORS headers.
    const noCorsHeaders: Record<string, string>[] = [
      { origin: new URL(url).origin },
      {},
    ];
    for (const extra of noCorsHeaders) {
      const sameOrigin = await rpc("tools/list", {}, extra);
      expect(sameOrigin.response.status).toBe(200);
      expect(
        sameOrigin.response.headers.get("access-control-allow-origin"),
      ).toBeNull();
    }

    // A disallowed origin is still 403, preflight included.
    for (const method of ["OPTIONS", "POST"] as const) {
      const denied = await fetch(url, {
        method,
        headers: {
          ...headers,
          origin: "https://foreign.example",
          ...(method === "OPTIONS"
            ? { "access-control-request-method": "POST" }
            : {}),
        },
        ...(method === "POST" ? { body: "{}" } : {}),
      });
      expect(denied.status).toBe(403);
      expect(denied.headers.get("access-control-allow-origin")).toBeNull();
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

  it("serves an endpoint() route through the server, behind the same middleware as /mcp", async () => {
    const { createTestApp } = await import("../../../testing/create-test-app");
    const { mcp } = await import("../mcp");
    const app = await createTestApp({
      plugins: [
        gate(),
        mcp({
          name: "weather",
          allowedOrigins: ["https://allowed.example"],
          tools: () => ({
            get_weather: endpoint({
              description: "weather",
              schema: z.object({ city: z.string() }),
              runAs: "app",
              annotations: { effect: "read" },
              execute: ({ city }) => ({ city, temp: 21 }),
            }),
          }),
        }),
      ],
    });
    try {
      const route = await app.post("/api/mcp/get_weather", {
        body: { city: "Lisbon" },
      });
      expect(await route.json()).toEqual({ city: "Lisbon", temp: 21 });
      const { result } = await rpc(app, "tools/call", {
        name: "get_weather",
        arguments: { city: "Lisbon" },
      });
      expect(JSON.parse(result.content[0].text)).toEqual({
        city: "Lisbon",
        temp: 21,
      });
      const preflight = await fetch(
        new URL("/api/mcp/get_weather", app.baseUrl),
        {
          method: "OPTIONS",
          headers: {
            origin: "https://allowed.example",
            "access-control-request-method": "POST",
          },
        },
      );
      expect(preflight.status).toBe(204);
      expect(preflight.headers.get("access-control-allow-origin")).toBe(
        "https://allowed.example",
      );
      // The other plugin's access check runs first on both paths.
      const denied = await app.post("/api/mcp/get_weather", {
        headers: { "x-deny": "1" },
        body: { city: "Lisbon" },
      });
      expect(denied.status).toBe(403);
      const mcpDenied = await app.post("/mcp", {
        headers: { ...headers, "x-deny": "1" },
        body: { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
      });
      expect(mcpDenied.status).toBe(403);
    } finally {
      await app.close();
    }
  });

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

  describe("views and structured output", () => {
    const views = {
      "client/mcp/views/pickup.tsx": "export default null;\n",
      "dist/mcp/views/pickup.html": "<html>pickup</html>",
    };
    async function appWith(
      tools: Record<string, ReturnType<typeof tool>>,
      name = "sales team",
    ) {
      const { createTestApp } =
        await import("../../../testing/create-test-app");
      const { mcp } = await import("../mcp");
      return createTestApp({ plugins: [mcp({ name, tools: () => tools })] });
    }

    it("preserves allOf, recursive refs, string outputs and method formatters over MCP", async () => {
      const intersection = tool({
        name: "intersection",
        description: "returns an object",
        schema: z.object({ id: z.string() }),
        runAs: "app",
        execute: ({ id }) => ({ id }),
      });
      const objectSchema = {
        type: "object",
        properties: { id: { type: "string" } },
        allOf: [{ required: ["id"] }, { $ref: "#/$defs/limit" }, true],
        $defs: { limit: { maxProperties: 1 } },
      };
      intersection.parameters = objectSchema;
      intersection.outputSchema = objectSchema;
      const recursive = tool({
        description: "recursive",
        schema: z.object({}),
        runAs: "app",
        execute: () => ["a", ["b"]],
      });
      recursive.outputSchema = {
        type: "array",
        items: { anyOf: [{ type: "string" }, { $ref: "#" }] },
      };
      const text = tool({
        name: "text",
        description: "string output",
        schema: z.object({}),
        runAs: "app",
        execute: () => "hello",
      });
      text.outputSchema = { type: "string" };
      const formatter = tool({
        name: "formatter",
        description: "method formatter",
        schema: z.object({}),
        runAs: "app",
        execute: () => ({ id: "42" }),
      });
      formatter.outputSchema = {
        type: "object",
        properties: { id: { type: "string" } },
        required: ["id"],
      };
      formatter.text = function (result) {
        return `${this.name}:${(result as { id: string }).id}`;
      };
      const app = await appWith({ intersection, recursive, text, formatter });
      try {
        const list = (await rpc(app, "tools/list")).result.tools as Array<{
          name: string;
          inputSchema: object;
          outputSchema: object;
        }>;
        expect(
          list.find((entry) => entry.name === "intersection")?.outputSchema,
        ).toMatchObject(objectSchema);
        expect(
          list.find((entry) => entry.name === "intersection")?.inputSchema,
        ).toMatchObject(objectSchema);
        expect(
          list.find((entry) => entry.name === "recursive")?.outputSchema,
        ).toMatchObject({
          properties: {
            result: {
              items: {
                anyOf: [{ type: "string" }, { $ref: "#/properties/result" }],
              },
            },
          },
        });
        const call = async (name: string, args: object = {}) =>
          (await rpc(app, "tools/call", { name, arguments: args })).result;
        expect(await call("intersection", { id: "a" })).toMatchObject({
          structuredContent: { id: "a" },
        });
        expect((await call("recursive")).structuredContent).toEqual({
          result: ["a", ["b"]],
        });
        expect(await call("text")).toMatchObject({
          content: [{ text: "hello" }],
          structuredContent: { result: "hello" },
        });
        expect((await call("formatter")).content[0].text).toBe("formatter:42");
      } finally {
        await app.close();
      }
    });

    it("publishes outputSchema and _meta.ui, lists each view once and checks results", async () => {
      chdirWithMcp(views);
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      const wrong: unknown = { count: "many" };
      const app = await appWith({
        zones: tool({
          description: "zones",
          schema: z.object({ limit: z.number() }),
          runAs: "app",
          output: z.object({ count: z.number() }),
          text: (result) => `${result.count} zones`,
          view: "pickup",
          execute: ({ limit }) => ({ count: limit }),
        }),
        again: tool({
          description: "again",
          schema: z.object({}),
          runAs: "app",
          output: z.object({ count: z.number() }),
          view: "pickup",
          execute: () => ({ count: 0 }),
        }),
        hidden: tool({
          description: "hidden",
          schema: z.object({}),
          runAs: "app",
          visibility: "app",
          execute: () => "hidden",
        }),
        broken: tool({
          description: "broken",
          schema: z.object({}),
          runAs: "app",
          output: z.object({ count: z.number() }),
          execute: () => wrong as { count: number },
        }),
      });
      try {
        const list = (await rpc(app, "tools/list")).result.tools as any[];
        const zones = list.find((t) => t.name === "zones");
        expect(zones.outputSchema.properties.count.type).toBe("number");
        expect(zones._meta.ui).toEqual({
          resourceUri: "ui://sales%20team/pickup.html",
        });
        expect(list.find((t) => t.name === "hidden")._meta.ui).toEqual({
          visibility: ["app"],
        });
        expect(
          list.find((t) => t.name === "hidden")._meta.ui,
        ).not.toHaveProperty("resourceUri");
        expect(list.find((t) => t.name === "plain")).toBeUndefined();

        const resources = (await rpc(app, "resources/list")).result.resources;
        expect(
          resources.filter(
            (r: any) => r.uri === "ui://sales%20team/pickup.html",
          ),
        ).toHaveLength(1);

        const read = (
          await rpc(app, "resources/read", {
            uri: "ui://sales%20team/pickup.html",
          })
        ).result.contents[0];
        expect(read).toMatchObject({
          uri: "ui://sales%20team/pickup.html",
          mimeType: "text/html;profile=mcp-app",
          text: "<html>pickup</html>",
        });
        expect(read._meta).toBeUndefined();

        const ok = (
          await rpc(app, "tools/call", {
            name: "zones",
            arguments: { limit: 2 },
          })
        ).result;
        expect(ok.structuredContent).toEqual({ count: 2 });
        expect(ok.content[0].text).toBe("2 zones");

        const bad = (
          await rpc(app, "tools/call", { name: "broken", arguments: {} })
        ).result;
        expect(bad.isError).toBe(true);
        expect(bad.content[0].text).toBe(
          'Tool "broken" returned output that does not match its output schema.',
        );
        expect(error.mock.calls.flat().join(" ")).toContain("broken");
      } finally {
        await app.close();
      }
    });

    it("fails setup for an unknown or invalid view name", async () => {
      chdirWithMcp({});
      const view = (name: string) =>
        tool({
          description: name,
          schema: z.object({}),
          view: name,
          execute: () => "",
        });
      await expect(appWith({ a: view("missing") })).rejects.toThrow(
        'MCP view "missing" not found',
      );
      await expect(appWith({ a: view("../secret") })).rejects.toThrow(
        "must match",
      );
    });

    it("reports a view whose HTML is not built on resources/read", async () => {
      chdirWithMcp({ "client/mcp/views/pickup.tsx": "export default null;\n" });
      const app = await appWith({
        zones: tool({
          description: "zones",
          schema: z.object({}),
          view: "pickup",
          execute: () => "",
        }),
      });
      try {
        const { error } = await rpc(app, "resources/read", {
          uri: "ui://sales%20team/pickup.html",
        });
        expect(error.message).toContain("view not built: run the client build");
      } finally {
        await app.close();
      }
    });
  });
});

describe("endpoint(): one definition as a REST route and an MCP tool", () => {
  let server: Server;
  let base: string;
  let fake: ReturnType<typeof createTestPluginContext>;
  const endpoints = {
    weather: endpoint({
      description: "weather",
      schema: z.object({ city: z.string() }),
      runAs: "app",
      annotations: { effect: "read" },
      execute: ({ city }) => ({ city, temp: 21 }),
    }),
    even: endpoint({
      description: "even",
      schema: z.object({ n: z.number().refine((n) => n % 2 === 0) }),
      runAs: "app",
      annotations: { effect: "read" },
      execute: ({ n }) => ({ n }),
    }),
    who: endpoint({
      description: "who",
      schema: z.object({}),
      runAs: "user",
      annotations: { effect: "read" },
      execute: () => ({ user: getCallerContext()?.principal.userId ?? "app" }),
    }),
    appWho: endpoint({
      description: "app who",
      schema: z.object({}),
      runAs: "app",
      annotations: { effect: "read" },
      execute: () => ({ user: getCallerContext()?.principal.userId ?? "app" }),
    }),
    count: endpoint({
      description: "count through ctx.plugins",
      schema: z.object({ n: z.number() }),
      runAs: "app",
      annotations: { effect: "read" },
      execute: ({ n }, ctx) => ctx.plugins.reports.count({ n }),
    }),
    boom: endpoint({
      description: "fails",
      schema: z.object({}),
      runAs: "app",
      annotations: { effect: "read" },
      execute: () => {
        throw Object.assign(new Error("secret detail"), { statusCode: 403 });
      },
    }),
    // A hand-built function tool: nothing but its JSON Schema checks the arguments.
    raw: {
      type: "function" as const,
      description: "raw",
      route: true,
      runAs: "app" as const,
      annotations: { effect: "read" as const },
      parameters: {
        type: "object",
        properties: { id: { type: "string", pattern: "^[a-z]+$" } },
        additionalProperties: false,
      },
      execute: (args: Record<string, unknown>) => ({ got: args }),
    },
  };
  beforeEach(async () => {
    fake = createTestPluginContext(
      {
        reports: {
          count: (args: unknown) =>
            executeFromRegistry(reportsRegistry, "count", args),
        },
      },
      {
        env: { NODE_ENV: "test", DATABRICKS_HOST: "https://workspace.example" },
      },
    );
    const count = fake.providers.get("reports")?.tools[0];
    if (!count) throw new Error("Missing reports definition");
    count.annotations = { effect: "read" };
    const app = express();
    app.use(express.json({ limit: "1kb" }));
    // Another route below an endpoint's path, whose errors aren't the endpoint's to share.
    app.get("/api/mcp/weather/private", (_req, _res, next) =>
      next(Object.assign(new Error("private detail"), { statusCode: 403 })),
    );
    const extensions: ((app: express.Application) => void)[] = [];
    fake.ctx.registerAsRouteTarget({
      addExtension: (fn) => extensions.push(fn),
    });
    const plugin = new McpPlugin({
      name: "mcp",
      serverName: "test",
      context: fake.ctx,
      allowedOrigins: ["https://allowed.example"],
      tools: (plugins: any) => ({
        ...plugins.reports.toolkit({ only: ["count"], runAs: "app" }),
        ...endpoints,
      }),
    });
    await plugin.setup();
    // The server's order: plugin routers, then what plugins add with addRoute and addMiddleware.
    const router = express.Router();
    plugin.injectRoutes(router);
    app.use("/api/mcp", router);
    for (const extension of extensions) extension(app);
    app.use(errorHandlerMiddleware);
    server = await new Promise((resolve) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });
  afterEach(async () => {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve())),
    );
    fake.restore?.();
    vi.restoreAllMocks();
  });
  function postRoute(
    path: string,
    body: unknown,
    extra: Record<string, string> = {},
  ) {
    return fetch(`${base}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...extra },
      body: JSON.stringify(body),
    });
  }
  async function callMcp(
    name: string,
    args: object,
    extra: Record<string, string> = {},
  ) {
    const response = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: { ...headers, ...extra },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    });
    const text = await response.text();
    const payload = text.startsWith("event:")
      ? (
          text.split("\n").find((line) => line.startsWith("data: ")) ?? ""
        ).slice(6)
      : text;
    return JSON.parse(payload).result as {
      isError?: boolean;
      content: { type: "text"; text: string }[];
    };
  }

  it("returns the same result on the route and as a tool", async () => {
    const route = await postRoute("/api/mcp/weather", { city: "Lisbon" });
    expect(route.status).toBe(200);
    const body = await route.json();
    const mcpResult = await callMcp("weather", { city: "Lisbon" });
    expect(mcpResult.isError).toBeUndefined();
    expect(body).toEqual(JSON.parse(mcpResult.content[0].text));
    expect(body).toEqual({ city: "Lisbon", temp: 21 });
  });

  it("rejects invalid arguments with the same message on both paths", async () => {
    const route = await postRoute("/api/mcp/even", { n: 3 });
    expect(route.status).toBe(400);
    const mcpResult = await callMcp("even", { n: 3 });
    expect(mcpResult.isError).toBe(true);
    expect(((await route.json()) as { error: string }).error).toBe(
      mcpResult.content[0].text,
    );
    expect(mcpResult.content[0].text).toContain(
      "Invalid arguments for tool: n",
    );
    // The JSON Schema check runs on the route too: a wrong type, an extra property, a pattern.
    for (const [path, name, args] of [
      ["/api/mcp/even", "even", { n: "3" }],
      ["/api/mcp/weather", "weather", { city: "x", extra: 1 }],
      ["/api/mcp/raw", "raw", { id: "1; x", extra: { nested: true } }],
    ] as const) {
      const rejected = await postRoute(path, args);
      expect(rejected.status).toBe(400);
      const mcpRejected = await callMcp(name, args);
      expect(mcpRejected.isError).toBe(true);
      expect(mcpRejected.content[0].text).toContain("Input validation error");
      expect(((await rejected.json()) as { error: string }).error).toBe(
        mcpRejected.content[0].text,
      );
    }
  });

  it("hides a failure's own message on both paths", async () => {
    const route = await postRoute("/api/mcp/boom", {});
    expect(route.status).toBe(403);
    const mcpResult = await callMcp("boom", {});
    expect(mcpResult.isError).toBe(true);
    expect(await route.json()).toEqual({ error: mcpResult.content[0].text });
    expect(mcpResult.content[0].text).toBe('Tool "boom" failed.');
  });

  it("uses the same identity on both paths", async () => {
    const user = await postRoute("/api/mcp/who", {}, token);
    expect(await user.json()).toEqual({ user: "alice" });
    expect(
      JSON.parse((await callMcp("who", {}, token)).content[0].text),
    ).toEqual({
      user: "alice",
    });
    const app = await postRoute("/api/mcp/appWho", {}, token);
    expect(await app.json()).toEqual({ user: "app" });
    expect(
      JSON.parse((await callMcp("appWho", {}, token)).content[0].text),
    ).toEqual({ user: "app" });
    // runAs "user" without a forwarded token is refused, as an HTTP 401 and as isError.
    const anonymous = await postRoute("/api/mcp/who", {});
    expect(anonymous.status).toBe(401);
    const mcpAnonymous = await callMcp("who", {});
    expect(mcpAnonymous.isError).toBe(true);
    expect(mcpAnonymous.content[0].text).toContain("requires a user token");
  });

  it("gives ctx.plugins the same results on the route", async () => {
    const route = await postRoute("/api/mcp/count", { n: 2 });
    expect(route.status).toBe(200);
    const body = await route.json();
    const mcpResult = await callMcp("count", { n: 2 });
    expect(body).toEqual(JSON.parse(mcpResult.content[0].text));
    expect(body).toEqual({
      content: [{ type: "text", text: "even 2" }],
    });
  });

  it("applies the MCP Origin policy to the route", async () => {
    const foreign = await postRoute(
      "/api/mcp/weather",
      { city: "x" },
      {
        origin: "https://foreign.example",
      },
    );
    expect(foreign.status).toBe(403);
    const listed = await postRoute(
      "/api/mcp/weather",
      { city: "x" },
      {
        origin: "https://allowed.example",
      },
    );
    expect(listed.status).toBe(200);
    expect(listed.headers.get("access-control-allow-origin")).toBe(
      "https://allowed.example",
    );
    const preflight = await fetch(`${base}/api/mcp/weather`, {
      method: "OPTIONS",
      headers: {
        origin: "https://allowed.example",
        "access-control-request-method": "POST",
        "access-control-request-headers": "content-type",
      },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBe(
      "https://allowed.example",
    );
    expect(preflight.headers.get("access-control-allow-methods")).toBe("POST");
    const foreignPreflight = await fetch(`${base}/api/mcp/weather`, {
      method: "OPTIONS",
      headers: { origin: "https://foreign.example" },
    });
    expect(foreignPreflight.status).toBe(403);
    const malformed = await fetch(`${base}/api/mcp/weather`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "https://allowed.example",
      },
      body: "{",
    });
    expect(malformed.status).toBe(400);
    expect(malformed.headers.get("access-control-allow-origin")).toBe(
      "https://allowed.example",
    );
    const below = await fetch(`${base}/api/mcp/weather/private`, {
      headers: { origin: "https://allowed.example" },
    });
    expect(below.status).toBe(403);
    expect(below.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("warns once when middleware mounted before the route answers it in the tool's place", async () => {
    const warn = vi.spyOn(console, "warn");
    const other = createTestPluginContext({}, { env: { NODE_ENV: "test" } });
    const app = express();
    app.use(express.json());
    const extensions: ((app: express.Application) => void)[] = [];
    other.ctx.registerAsRouteTarget({
      addExtension: (fn) => extensions.push(fn),
    });
    // Middleware another plugin added before mcp(): it denies some requests and answers others itself.
    other.ctx.addMiddleware("/api", (req, res, next) => {
      if (req.header("x-deny")) res.status(403).json({ error: "denied" });
      else if (req.header("x-answer")) res.json("earlier");
      else next();
    });
    const plugin = new McpPlugin({
      name: "mcp",
      serverName: "test",
      context: other.ctx,
      tools: () => ({ weather: endpoints.weather }),
    });
    let listening: Server | undefined;
    try {
      await plugin.setup();
      // The server's order: plugin routers, then what plugins add with addRoute and addMiddleware.
      const router = express.Router();
      plugin.injectRoutes(router);
      app.use("/api/mcp", router);
      for (const extension of extensions) extension(app);
      listening = await new Promise<Server>((resolve) => {
        const s = app.listen(0, "127.0.0.1", () => resolve(s));
      });
      const at = `http://127.0.0.1:${(listening.address() as { port: number }).port}/api/mcp/weather`;
      const post = (extra: Record<string, string> = {}) =>
        fetch(at, {
          method: "POST",
          headers: { "content-type": "application/json", ...extra },
          body: JSON.stringify({ city: "Lisbon" }),
        });
      const shadowWarnings = () =>
        warn.mock.calls
          .flat()
          .filter((part) =>
            String(part).includes("before the endpoint() tool"),
          );
      expect(await (await post()).json()).toEqual({ city: "Lisbon", temp: 21 });
      expect((await post({ "x-deny": "1" })).status).toBe(403);
      // finish fires once the client has the response.
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(shadowWarnings()).toHaveLength(0);
      expect(await (await post({ "x-answer": "1" })).json()).toBe("earlier");
      expect(await (await post({ "x-answer": "1" })).json()).toBe("earlier");
      // The first answer in the tool's place is reported, once.
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(shadowWarnings()).toHaveLength(1);
      expect(warn.mock.calls.flat().join(" ")).toContain("status 200");
    } finally {
      await new Promise((resolve) => listening?.close(resolve));
      other.restore?.();
    }
  });

  it("refuses at setup a name that can't be a route, names that differ only in case, and output or text", async () => {
    const setupWith = async (tools: Record<string, unknown>) => {
      const other = createTestPluginContext({}, { env: { NODE_ENV: "test" } });
      const plugin = new McpPlugin({
        name: "mcp",
        serverName: "test",
        context: other.ctx,
        tools: () => tools as any,
      });
      try {
        await plugin.setup();
      } finally {
        other.restore?.();
      }
    };
    const twin = () =>
      endpoint({
        description: "twin",
        schema: z.object({}),
        runAs: "app",
        execute: () => "ok",
      });
    for (const name of ["a/b", "a b", "..", "a:b"])
      await expect(setupWith({ [name]: twin() })).rejects.toThrow(
        `MCP tool "${name}": an endpoint() tool is served at /api/mcp/<name>`,
      );
    await expect(
      setupWith({ Weather: twin(), weather: twin() }),
    ).rejects.toThrow(
      'MCP tools "Weather" and "weather" would share the route /api/mcp/weather',
    );
    await expect(
      setupWith({ shaped: { ...twin(), outputSchema: { type: "object" } } }),
    ).rejects.toThrow("can't declare output or text");
    await expect(
      setupWith({ texted: { ...twin(), text: () => "x" } }),
    ).rejects.toThrow("can't declare output or text");
  });
});
