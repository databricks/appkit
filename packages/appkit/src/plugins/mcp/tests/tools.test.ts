import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { QUERY_METADATA_FILE } from "../../../../../shared/src/schemas/query-metadata-bundle";
import {
  getCallerContext,
  runInCallerContext,
} from "../../../context/execution-context";
import { buildToolkitEntries } from "../../../core/agent/build-toolkit";
import { executeFromRegistry } from "../../../core/agent/tools/define-tool";
import { tool } from "../../../core/agent/tools/tool";
import {
  createMockRequest,
  fakeUserContext,
  mockServiceContext,
} from "../../../testing/fixtures";
import { createMockWorkspaceClient } from "../../../testing/mock-workspace-client";
import { createTestPluginContext } from "../../../testing/test-plugin-context";
import { hashSQL } from "../../../type-generator/cache";
import { buildQueryTools } from "../../analytics/query-tools";
import { checkScopes, mapAnnotations, resolveTools } from "../tools";

afterEach(() => vi.restoreAllMocks());

describe("MCP tools", () => {
  it("keeps toolkit keys, filters unknown and mutating effects unless only names them", () => {
    const fake = createTestPluginContext({
      sample: { read: "", write: "", update: "", delete: "", unknown: "" },
    });
    const defs = fake.providers.get("sample")?.tools ?? [];
    for (const [i, effect] of (
      ["read", "write", "update", "destructive"] as const
    ).entries())
      defs[i].annotations = { effect };
    const tools = resolveTools(fake.ctx, (plugins) => ({
      ...plugins.sample.toolkit(),
      ...plugins.sample.toolkit({
        only: ["write", "update", "delete", "unknown"],
        prefix: "chosen.",
      }),
      local: tool({
        description: "local",
        schema: z.object({}),
        execute: () => "ok",
      }),
    }));
    expect(tools.map((t) => t.name)).toEqual([
      "sample.read",
      "chosen.write",
      "chosen.update",
      "chosen.delete",
      "chosen.unknown",
      "local",
    ]);
  });

  it("keeps toolkits read-only when only is not a list", () => {
    const fake = createTestPluginContext({
      sample: { read: "", write: "" },
    });
    const defs = fake.providers.get("sample")?.tools ?? [];
    defs[0].annotations = { effect: "read" };
    defs[1].annotations = { effect: "write" };
    for (const only of [null, "write"]) {
      const tools = resolveTools(fake.ctx, (plugins) =>
        plugins.sample.toolkit({ only: only as unknown as string[] }),
      );
      expect(tools.map((t) => t.name)).not.toContain("sample.write");
    }
  });

  it("fails instead of dropping tools renamed to __proto__", () => {
    const fake = createTestPluginContext({ sample: { read: "", other: "" } });
    for (const def of fake.providers.get("sample")?.tools ?? [])
      def.annotations = { effect: "read" };
    expect(() =>
      resolveTools(fake.ctx, (plugins) =>
        plugins.sample.toolkit({
          rename: { read: "__proto__", other: "__proto__" },
        }),
      ),
    ).toThrow('can\'t be named "__proto__"');
  });

  it("maps effects, legacy hints and idempotency", () => {
    expect(mapAnnotations({ effect: "read", idempotent: true })).toEqual({
      readOnlyHint: true,
      idempotentHint: true,
    });
    expect(mapAnnotations({ effect: "write" })).toEqual({
      readOnlyHint: false,
      destructiveHint: false,
    });
    expect(mapAnnotations({ effect: "update" })).toEqual({
      readOnlyHint: false,
      destructiveHint: false,
    });
    expect(mapAnnotations({ effect: "destructive" })).toEqual({
      readOnlyHint: false,
      destructiveHint: true,
    });
    expect(
      mapAnnotations({ readOnly: false, destructive: true, idempotent: false }),
    ).toEqual({
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
    });
    expect(mapAnnotations()).toEqual({});
  });

  it("checks output against its schema: structuredContent, text(), a sanitized error and string errors", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const fake = createTestPluginContext({});
    const wrong: unknown = { count: "many" };
    const message: unknown =
      "Invalid arguments for count: fail: expected boolean";
    const tools = resolveTools(fake.ctx, () => ({
      count: tool({
        description: "count",
        schema: z.object({}),
        runAs: "app" as const,
        output: z.object({ count: z.number() }),
        text: (result) => `${result.count} items`,
        execute: () => ({ count: 3 }),
      }),
      mismatch: tool({
        description: "mismatch",
        schema: z.object({}),
        runAs: "app" as const,
        output: z.object({ count: z.number() }),
        execute: () => wrong as { count: number },
      }),
      rejected: tool({
        description: "rejected",
        schema: z.object({}),
        runAs: "app" as const,
        output: z.object({ count: z.number() }),
        execute: () => message as { count: number },
      }),
      json: tool({
        description: "json",
        schema: z.object({}),
        runAs: "app" as const,
        output: z.object({ count: z.number() }),
        execute: () => ({ count: 1 }),
      }),
      plain: tool({
        description: "plain",
        schema: z.object({}),
        runAs: "app" as const,
        execute: () => ({ count: 1 }),
      }),
    }));
    const [count, mismatch, rejected, json, plain] = await Promise.all(
      tools.map((t) =>
        t.run(createMockRequest(), {}, new AbortController().signal),
      ),
    );

    expect(count).toEqual({
      content: [{ type: "text", text: "3 items" }],
      structuredContent: { count: 3 },
    });
    expect(mismatch).toEqual({
      isError: true,
      content: [
        {
          type: "text",
          text: 'Tool "mismatch" returned output that does not match its output schema.',
        },
      ],
    });
    expect(error.mock.calls.flat().join(" ")).toContain("count");
    expect(rejected).toEqual({
      isError: true,
      content: [{ type: "text", text: message }],
    });
    expect(json).toEqual({
      content: [{ type: "text", text: '{"count":1}' }],
      structuredContent: { count: 1 },
    });
    expect(plain).toEqual({ content: [{ type: "text", text: '{"count":1}' }] });
  });

  it("records user scopes and logs their union and app identity", async () => {
    const info = vi.spyOn(console, "log");
    const warn = vi.spyOn(console, "warn");
    const fake = createTestPluginContext({});
    const tools = resolveTools(fake.ctx, () => ({
      a: tool({
        description: "a",
        schema: z.object({}),
        scopes: ["sql", "genie"],
        execute: () => "",
      }),
      b: tool({
        description: "b",
        schema: z.object({}),
        scopes: ["sql"],
        runAs: "app",
        execute: () => "",
      }),
    }));
    await checkScopes(tools);
    expect(tools.map((t) => t.scopes)).toEqual([["sql", "genie"], []]);
    expect(info.mock.calls.flat().join(" ")).toContain(
      'Tool "a": runAs=user scopes=sql, genie',
    );
    expect(info.mock.calls.flat().join(" ")).toContain(
      'Tool "b": runAs=app scopes=(none)',
    );
    expect(info.mock.calls.flat().join(" ")).toContain(
      "Required user_api_scopes: sql, genie",
    );
    expect(warn.mock.calls.flat().join(" ")).toContain(
      "runs as the App service principal",
    );
  });

  it("uses the provider toolkit and derives manifest and resource scopes", () => {
    const fake = createTestPluginContext({ reports: { read: "ok" } });
    const provider = fake.ctx.getToolProviders()[0].provider;
    Object.defineProperty(provider, "constructor", {
      value: {
        manifest: {
          scopes: ["genie"],
          resources: {
            required: [{ type: "volume", fields: {} }],
            optional: [
              {
                type: "sql_warehouse",
                fields: { id: { env: "MCP_TEST_WAREHOUSE_ID" } },
              },
            ],
          },
        },
      },
    });
    const def = fake.providers.get("reports")?.tools[0];
    if (!def) throw new Error("Missing definition");
    def.annotations = { effect: "read" };
    const ownToolkit = vi.fn(() => ({
      renamed: {
        __toolkitRef: true as const,
        pluginName: "reports",
        localName: "read",
        def,
      },
    }));
    Object.assign(provider, { toolkit: ownToolkit });
    const [entry] = resolveTools(fake.ctx, (plugins) =>
      plugins.reports.toolkit({
        only: ["read"],
        rename: { read: "renamed" },
        runAs: "user",
      }),
    );
    expect(ownToolkit).toHaveBeenCalledWith({
      only: ["read"],
      rename: { read: "renamed" },
    });
    expect(entry.name).toBe("renamed");
    // The optional warehouse is unset, so it needs no scope.
    expect(entry.scopes).toEqual(["genie", "files"]);
    vi.stubEnv("MCP_TEST_WAREHOUSE_ID", "wh-1");
    try {
      const [bound] = resolveTools(fake.ctx, (plugins) =>
        plugins.reports.toolkit({ only: ["read"] }),
      );
      expect(bound.scopes).toEqual(["genie", "files", "sql"]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("refuses a runAs other than user or app at startup", () => {
    const fake = createTestPluginContext({ sample: { read: "" } });
    const def = fake.providers.get("sample")?.tools[0];
    if (!def) throw new Error("Missing definition");
    def.annotations = { effect: "read" };
    expect(() =>
      resolveTools(fake.ctx, () => ({
        typo: tool({
          description: "typo",
          schema: z.object({}),
          runAs: "User" as "user",
          execute: () => "ok",
        }),
      })),
    ).toThrow('MCP tool "typo": runAs must be "user" or "app" (got "User")');
    expect(() =>
      resolveTools(fake.ctx, (plugins) =>
        plugins.sample.toolkit({ runAs: "App" as "app" }),
      ),
    ).toThrow('MCP toolkit "sample": runAs must be "user" or "app"');
  });

  it("requires an explicit app identity for Lakebase and refuses user", async () => {
    const warn = vi.spyOn(console, "warn");
    const fake = createTestPluginContext({
      lakebase: { query: () => getCallerContext()?.principal.userId ?? "app" },
    });
    const definition = fake.providers.get("lakebase")?.tools[0];
    if (!definition) throw new Error("Missing Lakebase definition");
    definition.annotations = { effect: "read" };
    expect(() =>
      resolveTools(fake.ctx, (plugins) => plugins.lakebase.toolkit()),
    ).toThrow('must set runAs: "app". Lakebase tools run as the App');
    const [entry] = resolveTools(fake.ctx, (plugins) =>
      plugins.lakebase.toolkit({ runAs: "app" }),
    );
    expect(entry.runAs).toBe("app");
    expect(entry.scopes).toEqual([]);
    const caller = fakeUserContext(createMockWorkspaceClient(), {
      workspaceId: Promise.resolve("test"),
    })("token", "alice");
    const inside = await runInCallerContext(caller, () =>
      entry.run(
        createMockRequest({ obo: true }),
        {},
        new AbortController().signal,
      ),
    );
    expect(inside.content[0].text).toBe("app");
    expect(warn.mock.calls.flat().join(" ")).toContain(
      "no workspace test yet confirms",
    );
    expect(
      (
        await entry.run(
          createMockRequest({ obo: true }),
          {},
          new AbortController().signal,
        )
      ).content[0].text,
    ).toBe("app");
    expect(() =>
      resolveTools(fake.ctx, (plugins) =>
        plugins.lakebase.toolkit({ runAs: "user" }),
      ),
    ).toThrow("no workspace test yet confirms");
  });

  it("gives tool() execute the client of the identity it runs as", async () => {
    const sp = createMockWorkspaceClient();
    const user = createMockWorkspaceClient();
    const services = mockServiceContext({
      serviceDatabricksClient: sp,
      userDatabricksClient: user,
    });
    try {
      const fake = createTestPluginContext({});
      const whoami = (runAs: "user" | "app") =>
        tool({
          description: runAs,
          schema: z.object({}),
          runAs,
          execute: (_args, ctx) =>
            ctx.client === user ? "user" : ctx.client === sp ? "sp" : "other",
        });
      const tools = resolveTools(fake.ctx, () => ({
        caller: whoami("user"),
        app: whoami("app"),
      }));
      const req = createMockRequest({ obo: true });
      const signal = new AbortController().signal;
      const texts = await Promise.all(
        tools.map(async (t) => (await t.run(req, {}, signal)).content[0].text),
      );
      expect(texts).toEqual(["user", "sp"]);
    } finally {
      services.restore();
    }
  });

  it("rejects a runAs other than user or app", () => {
    const fake = createTestPluginContext({ sample: { read: "" } });
    expect(() =>
      resolveTools(fake.ctx, () => ({
        typo: tool({
          description: "typo",
          schema: z.object({}),
          runAs: "App" as "app",
          execute: () => "",
        }),
      })),
    ).toThrow('MCP tool "typo": runAs must be "user" or "app" (got "App")');
    expect(() =>
      resolveTools(fake.ctx, (plugins) =>
        plugins.sample.toolkit({ runAs: "service" as "app" }),
      ),
    ).toThrow(
      'MCP toolkit "sample": runAs must be "user" or "app" (got "service")',
    );
  });

  it("leaves a provider's cached toolkit record intact and keeps runAs per call", () => {
    const fake = createTestPluginContext({ sample: { read: "", write: "" } });
    const provider = fake.ctx.getToolProviders()[0].provider;
    const [readDef, writeDef] = fake.providers.get("sample")?.tools ?? [];
    readDef.annotations = { effect: "read" };
    writeDef.annotations = { effect: "write" };
    const entry = (localName: string, def: typeof readDef) => ({
      __toolkitRef: true as const,
      pluginName: "sample",
      localName,
      def,
    });
    const shared = entry("read", readDef);
    const cached = {
      "sample.read": shared,
      "sample.write": entry("write", writeDef),
    };
    Object.assign(provider, {
      toolkit: (opts?: { prefix?: string }) =>
        opts?.prefix ? { [`${opts.prefix}read`]: shared } : cached,
    });
    const tools = resolveTools(fake.ctx, (plugins) => ({
      ...plugins.sample.toolkit(),
      ...plugins.sample.toolkit({ prefix: "app.", runAs: "app" }),
    }));
    expect(Object.keys(cached)).toEqual(["sample.read", "sample.write"]);
    expect(tools.map((t) => [t.name, t.runAs])).toEqual([
      ["sample.read", "user"],
      ["app.read", "app"],
    ]);
  });

  it("names only real scopes from a missing-scope error", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const fake = createTestPluginContext({});
    const failing = (message: string) =>
      tool({
        description: "failing",
        schema: z.object({}),
        runAs: "app",
        execute: () => {
          throw new Error(message);
        },
      });
    const tools = resolveTools(fake.ctx, () => ({
      leak: failing("required scopes: sql PRIVATE TOKEN"),
      list: failing("does not have required scopes: sql, files, hunter2"),
      unknown: failing("required scopes: secret-value"),
      punctuated: failing("required scopes: sql. [ReqId: x]"),
      long: failing(`required scopes: ${".".repeat(200_000)}x`),
    }));
    const started = Date.now();
    const texts = await Promise.all(
      tools.map(
        async (t) =>
          (await t.run(createMockRequest(), {}, new AbortController().signal))
            .content[0].text,
      ),
    );
    expect(texts).toEqual([
      'Tool "leak" requires user_api_scopes: sql.',
      'Tool "list" requires user_api_scopes: sql, files.',
      'Tool "unknown" failed.',
      'Tool "punctuated" requires user_api_scopes: sql.',
      'Tool "long" failed.',
    ]);
    // A quadratic trim took minutes on this input.
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it("returns a fixed error for a thrown value with no string form", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const fake = createTestPluginContext({});
    const [entry] = resolveTools(fake.ctx, () => ({
      odd: tool({
        description: "odd",
        schema: z.object({}),
        runAs: "app",
        execute: () => {
          throw Object.create(null);
        },
      }),
    }));
    expect(
      await entry.run(createMockRequest(), {}, new AbortController().signal),
    ).toEqual({
      isError: true,
      content: [{ type: "text", text: 'Tool "odd" failed.' }],
    });
  });

  it("returns a zod-only validation failure as an error without running the tool", async () => {
    const fake = createTestPluginContext({});
    const execute = vi.fn(() => "ran");
    const [entry] = resolveTools(fake.ctx, () => ({
      even: tool({
        description: "even",
        schema: z.object({ count: z.number().refine((n) => n % 2 === 0) }),
        runAs: "app",
        execute,
      }),
    }));
    const result = await entry.run(
      createMockRequest(),
      { count: 3 },
      new AbortController().signal,
    );
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain(
      "Invalid arguments for tool: count",
    );
    expect(execute).not.toHaveBeenCalled();
    expect(
      (
        await entry.run(
          createMockRequest(),
          { count: 4 },
          new AbortController().signal,
        )
      ).content[0].text,
    ).toBe("ran");
  });

  it("refuses a non-object tool schema at startup", () => {
    const fake = createTestPluginContext({});
    expect(() =>
      resolveTools(fake.ctx, () => ({
        scalar: tool({
          description: "scalar",
          schema: z.string(),
          runAs: "app",
          execute: () => "ok",
        }),
      })),
    ).toThrow('MCP tool "scalar" needs an object input schema');
    expect(() =>
      resolveTools(fake.ctx, () => ({
        mixed: tool({
          description: "mixed",
          schema: z.union([z.object({ id: z.string() }), z.string()]),
          runAs: "app",
          execute: () => "ok",
        }),
      })),
    ).toThrow('MCP tool "mixed" needs an object input schema');
    expect(
      resolveTools(fake.ctx, () => ({
        either: tool({
          description: "either",
          schema: z.union([
            z.object({ id: z.string() }),
            z.object({ name: z.string() }),
          ]),
          runAs: "app",
          execute: () => "ok",
        }),
      }))[0].name,
    ).toBe("either");
  });

  it("rejects hosted tools", () => {
    const fake = createTestPluginContext({});
    expect(() =>
      resolveTools(fake.ctx, () => ({ hosted: { type: "hosted" } as never })),
    ).toThrow("not a function tool or toolkit entry");
  });

  it("warns for missing scopes and failed App lookup", async () => {
    const warn = vi.spyOn(console, "warn");
    const fake = createTestPluginContext(
      {},
      {
        env: { DATABRICKS_APP_NAME: "test" },
        responses: { "apps.getApp": { effectiveUserApiScopes: ["genie"] } },
      },
    );
    const tools = resolveTools(fake.ctx, () => ({
      a: tool({
        description: "a",
        schema: z.object({}),
        scopes: ["sql", "genie"],
        execute: () => "",
      }),
    }));
    await checkScopes(tools);
    expect(warn.mock.calls.flat().join(" ")).toContain(
      "missing user_api_scopes: sql",
    );
    fake.restore?.();
    createTestPluginContext(
      {},
      { env: { DATABRICKS_APP_NAME: "test" }, strict: true },
    );
    await checkScopes(tools);
    expect(warn.mock.calls.flat().join(" ")).toContain(
      "Could not check App user_api_scopes",
    );
  });

  it("serves analytics queries with the identity of their files", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mcp-queries-"));
    try {
      writeFileSync(join(dir, "app.sql"), "-- @description App\nSELECT 1");
      writeFileSync(
        join(dir, "user.obo.sql"),
        "-- @description User\nSELECT 2",
      );
      const fake = createTestPluginContext({ analytics: {} });
      const provider = fake.ctx.getToolProviders()[0].provider;
      Object.defineProperty(provider, "constructor", {
        value: { manifest: { scopes: ["sql"] } },
      });
      Object.assign(provider, {
        queries: (opts?: { only?: string[] }) =>
          buildToolkitEntries(
            "analytics",
            buildQueryTools(dir, opts, vi.fn()),
            { prefix: "" },
          ),
      });
      const executeAgentTool = vi
        .spyOn(provider, "executeAgentTool")
        .mockImplementation(
          async (name) =>
            `${name}:${getCallerContext()?.principal.userId ?? "app"}`,
        );
      const executeTool = vi
        .spyOn(fake.ctx, "executeTool")
        .mockResolvedValue("user-result");
      const [app, user] = resolveTools(fake.ctx, (plugins) => ({
        ...plugins.analytics.queries({ only: ["app", "user"] }),
      }));
      expect([app.runAs, app.scopes, user.runAs, user.scopes]).toEqual([
        "app",
        [],
        "user",
        ["sql"],
      ]);

      const req = createMockRequest({ obo: true });
      const signal = new AbortController().signal;
      const caller = fakeUserContext(createMockWorkspaceClient(), {
        workspaceId: Promise.resolve("test"),
      })("token", "alice");
      const inside = await runInCallerContext(caller, () =>
        app.run(req, {}, signal),
      );
      expect(inside.content[0].text).toBe("query.app:app");
      expect(executeAgentTool).toHaveBeenCalledWith(
        "query.app",
        {},
        expect.any(AbortSignal),
      );
      expect((await user.run(req, {}, signal)).content[0].text).toBe(
        "user-result",
      );
      expect(executeTool).toHaveBeenCalledWith(
        req,
        "analytics",
        "query.user",
        {},
        signal,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("checks real query results against the outputSchema from their bundle", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mcp-query-schema-"));
    try {
      writeFileSync(join(dir, "wide.sql"), "-- @description Wide\nSELECT 1");
      writeFileSync(
        join(dir, QUERY_METADATA_FILE),
        JSON.stringify({
          version: 1,
          queries: {
            wide: {
              columns: [
                { name: "id", type: "BIGINT" },
                { name: "price", type: "DECIMAL(10,2)" },
                { name: "active", type: "BOOLEAN" },
                { name: "note", type: "STRING" },
                { name: "day", type: "DATE" },
                { name: "tags", type: "ARRAY<STRING>" },
              ],
              sqlHash: hashSQL("-- @description Wide\nSELECT 1"),
            },
          },
        }),
      );
      // Cells as the warehouse and the Arrow fallback deliver them: NULLs, NaN as a string, a parsed JSON string.
      const rows = Array.from({ length: 101 }, (_, i) => ({
        id: i % 2 ? "7" : i,
        price: i % 2 ? "NaN" : 1.5,
        active: i % 2 ? "false" : true,
        note: i % 2 ? null : { k: 1 },
        day: null,
        tags: null,
      }));
      const registry = buildQueryTools(
        dir,
        undefined,
        vi.fn().mockResolvedValue(rows),
      );
      const fake = createTestPluginContext({ analytics: {} });
      const provider = fake.ctx.getToolProviders()[0].provider;
      Object.assign(provider, {
        queries: () =>
          buildToolkitEntries("analytics", registry, { prefix: "" }),
      });
      vi.spyOn(provider, "executeAgentTool").mockImplementation(
        (name, args, signal) =>
          executeFromRegistry(registry, name, args, signal),
      );
      const [wide] = resolveTools(fake.ctx, (plugins) =>
        plugins.analytics.queries(),
      );

      const result = await wide.run(
        createMockRequest(),
        {},
        new AbortController().signal,
      );
      expect(result.isError).toBeUndefined();
      expect(result.structuredContent).toMatchObject({
        rowCount: 101,
        truncated: true,
      });
      expect(result.structuredContent?.rows).toHaveLength(100);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reports a query's rejected SQL parameter as isError", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mcp-queries-"));
    try {
      writeFileSync(
        join(dir, "bytes.sql"),
        "-- @description Bytes\n-- @param data BINARY\nSELECT :data",
      );
      const run = vi.fn();
      const registry = buildQueryTools(dir, undefined, run);
      const fake = createTestPluginContext({ analytics: {} });
      const provider = fake.ctx.getToolProviders()[0].provider;
      Object.assign(provider, {
        queries: () =>
          buildToolkitEntries("analytics", registry, { prefix: "" }),
      });
      vi.spyOn(provider, "executeAgentTool").mockImplementation(
        (name, args, signal) =>
          executeFromRegistry(registry, name, args, signal),
      );
      const [bytes] = resolveTools(fake.ctx, (plugins) => ({
        ...plugins.analytics.queries(),
      }));
      const result = await bytes.run(
        createMockRequest(),
        { data: "not hex" },
        new AbortController().signal,
      );
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toMatch(
        /^Invalid arguments for query\.bytes: data: /,
      );
      expect(run).not.toHaveBeenCalled();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("does not expose queries on providers without it", () => {
    const fake = createTestPluginContext({ reports: { read: "" } });
    resolveTools(fake.ctx, (plugins) => {
      expect(plugins.reports).not.toHaveProperty("queries");
      return {};
    });
  });
});
