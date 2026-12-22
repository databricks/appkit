import { EventEmitter } from "node:events";

import { describe, expect, expectTypeOf, test, vi } from "vitest";
import { z } from "zod";

import { snapshotCallerContext } from "../../../context/caller-context";
import {
  getCallerContext,
  runInCallerContext,
  runOutsideCallerScope,
} from "../../../context/execution-context";
import { createRequestScope } from "../../../context/request-scope";
import {
  createMockRequest,
  mockServiceContext,
} from "../../../testing/fixtures";
import type { WorkspaceClient } from "../../../workspace-client";
import type {
  CallToolResult,
  ToolPlugins,
  ToolPluginsCaller,
} from "../tool-plugins";
import { formatZodError, tool } from "../tools/tool";

describe("tool()", () => {
  test("produces a FunctionTool with JSON Schema parameters from the Zod schema", () => {
    const weather = tool({
      name: "get_weather",
      description: "Get the current weather for a city",
      schema: z.object({
        city: z.string().describe("City name"),
      }),
      execute: async ({ city }) => `Sunny in ${city}`,
    });

    expect(weather.type).toBe("function");
    expect(weather.name).toBe("get_weather");
    expect(weather.description).toBe("Get the current weather for a city");
    expect(weather.parameters).toMatchObject({
      type: "object",
      properties: {
        city: { type: "string", description: "City name" },
      },
      required: ["city"],
    });
  });

  test("execute receives typed args on valid input", async () => {
    const echo = tool({
      name: "echo",
      description: "Echoes the input message back to the caller.",
      schema: z.object({ message: z.string() }),
      execute: async ({ message }) => {
        const _typed: string = message;
        return `got ${_typed}`;
      },
    });

    const result = await echo.execute({ message: "hi" });
    expect(result).toBe("got hi");
  });

  test("returns formatted error string (does not throw) when args are invalid", async () => {
    const weather = tool({
      name: "get_weather",
      description: "Get weather for a city.",
      schema: z.object({ city: z.string() }),
      execute: async ({ city }) => `Sunny in ${city}`,
    });

    const result = await weather.execute({});
    expect(typeof result).toBe("string");
    expect(result).toContain("Invalid arguments for get_weather");
    expect(result).toContain("city");
  });

  test("joins multiple validation errors with '; '", async () => {
    const t = tool({
      name: "multi",
      description: "Multi-arg tool used to exercise multi-issue zod errors.",
      schema: z.object({ a: z.string(), b: z.number() }),
      execute: async () => "ok",
    });

    const result = await t.execute({});
    expect(result).toContain("a:");
    expect(result).toContain("b:");
    expect(result).toContain(";");
  });

  test("optional fields validate when absent", async () => {
    const t = tool({
      name: "opt",
      description: "Returns the note when provided, '(no note)' otherwise.",
      schema: z.object({ note: z.string().optional() }),
      execute: async ({ note }) => note ?? "(no note)",
    });

    expect(await t.execute({})).toBe("(no note)");
    expect(await t.execute({ note: "hello" })).toBe("hello");
  });

  test("description is required and passes through verbatim", () => {
    // Earlier versions allowed `description` to be omitted and silently
    // fell back to `config.name`. That surfaced cryptic identifiers like
    // "get_weather" as the description; the LLM then either skipped the
    // tool or called it speculatively. The field is now mandatory at the
    // type level — TS catches the omission at authoring time instead of
    // pushing the cost of a confused agent into production.
    const t = tool({
      name: "my_tool",
      description: "Returns the string 'ok' verbatim.",
      schema: z.object({}),
      execute: async () => "ok",
    });

    expect(t.description).toBe("Returns the string 'ok' verbatim.");
    expect(t.parameters).toBeDefined();
  });

  test("name is optional — agents plugin overrides it with the record key", () => {
    // Regression: PR #306 reviewer hit a runtime crash because the
    // template wrote `tool({ description, schema, execute })` (no name)
    // and the FunctionTool shape guard rejected the result. The agent
    // runtime always overrides `name` with the record key in
    // `tools: { my_tool: tool({...}) }`, so requiring it here was
    // mis-shaping a valid input.
    const t = tool({
      description: "Returns the current server time",
      schema: z.object({}),
      execute: () => "2026-05-11T00:00:00Z",
    });

    expect(t.type).toBe("function");
    expect(t.name).toBeUndefined();
    expect(t.description).toBe("Returns the current server time");
  });

  test("execute may return non-string shapes; downstream normalises", async () => {
    // Regression: `execute` was typed `Promise<string> | string` but the
    // template's tools naturally return objects. The runtime serialises
    // via `normalizeToolResult`; tighten typing to `unknown` and verify
    // the value flows through.
    const t = tool({
      name: "now",
      description: "Returns the current timestamp as an ISO 8601 string.",
      schema: z.object({}),
      execute: () => ({ now: "2026-05-11T00:00:00Z" }),
    });
    const result = (await t.execute({})) as { now: string };
    expect(result).toEqual({ now: "2026-05-11T00:00:00Z" });
  });

  test("zod-error message uses a generic label when name is omitted", async () => {
    const t = tool({
      description: "needs a city",
      schema: z.object({ city: z.string() }),
      execute: () => "ok",
    });
    const result = await t.execute({});
    expect(typeof result).toBe("string");
    expect(result).toContain("Invalid arguments for tool");
    expect(result).toContain("city");
  });

  test("execute receives a ctx whose client is read lazily", async () => {
    const t = tool({
      description: "inspects ctx",
      schema: z.object({}),
      execute: (_args, ctx) => typeof ctx,
    });
    // Outside AppKit there is no service context; not reading `client` must not throw.
    expect(await t.execute({})).toBe("object");
    const reads = tool({
      description: "reads ctx.client",
      schema: z.object({}),
      execute: (_args, ctx) => ctx.client,
    });
    await expect(reads.execute({})).rejects.toThrow();
  });

  test("ctx.client keeps the caller of the call, even when read in another caller's scope", async () => {
    const caller = (name: string) =>
      snapshotCallerContext({
        client: { name } as unknown as WorkspaceClient,
        principal: { type: "user", userId: name },
        tokenFingerprint: name,
        workspaceId: Promise.resolve("ws"),
      });
    const emitter = new EventEmitter();
    const t = tool({
      description: "reads ctx.client in a callback",
      schema: z.object({}),
      execute: (_args, ctx) =>
        new Promise((resolve) =>
          emitter.once("free", () =>
            resolve((ctx.client as unknown as { name: string }).name),
          ),
        ),
    });
    const pending = runInCallerContext(caller("alice"), () => t.execute({}));
    runInCallerContext(caller("bob"), () => emitter.emit("free"));
    expect(await pending).toBe("alice");
  });

  test("ctx.plugins comes from the host, built once for the calling tool", async () => {
    const caller = (name: string) =>
      snapshotCallerContext({
        client: { name } as unknown as WorkspaceClient,
        principal: { type: "user", userId: name },
        tokenFingerprint: name,
        workspaceId: Promise.resolve("ws"),
      });
    const built: ToolPluginsCaller[] = [];
    const plugins = {} as ToolPlugins;
    const host = {
      plugins: (call: ToolPluginsCaller) => {
        built.push(call);
        return plugins;
      },
    };
    const reader = tool({
      name: "reader",
      description: "reads",
      schema: z.object({}),
      annotations: { effect: "read" },
      execute: (_args, ctx) => [ctx.plugins, ctx.plugins],
    });
    const writer = tool({
      name: "writer",
      description: "writes",
      schema: z.object({}),
      annotations: { effect: "write" },
      execute: (_args, ctx) => ctx.plugins,
    });
    expect(await reader.execute({}, host)).toEqual([plugins, plugins]);
    await writer.execute({}, host);
    await runInCallerContext(caller("alice"), () => reader.execute({}, host));
    expect(
      built.map(({ label, writes, readOnly, runAs }) => ({
        label,
        writes,
        readOnly,
        runAs,
      })),
    ).toEqual([
      { label: "reader", writes: false, readOnly: true, runAs: "app" },
      { label: "writer", writes: true, readOnly: false, runAs: "app" },
      { label: "reader", writes: false, readOnly: true, runAs: "user" },
    ]);
    // A call made later, in another caller's scope, runs in the scope the tool started in.
    expect(
      runInCallerContext(caller("bob"), () =>
        built[2].run(() => getCallerContext()?.principal.userId),
      ),
    ).toBe("alice");
  });

  test("ctx.plugins without a host names no plugins", async () => {
    const t = tool({
      name: "x",
      description: "reads a plugin",
      schema: z.object({}),
      execute: (_args, ctx) => ctx.plugins.files,
    });
    await expect(t.execute({})).rejects.toThrow(
      "Tool \"x\": ctx.plugins referenced plugin 'files', but it is not registered. Available: (none).",
    );
  });

  test('a runAs "user" tool requires a caller before reading ctx.plugins', async () => {
    const t = tool({
      name: "whoami",
      description: "reads plugins",
      schema: z.object({}),
      runAs: "user",
      execute: (_args, ctx) => ctx.plugins,
    });
    await expect(
      t.execute({}, { plugins: () => ({}) as ToolPlugins }),
    ).rejects.toThrow(
      'Tool "whoami" declares runAs: "user", but no caller is in scope',
    );
  });

  test("ctx.plugins types each toolkit call", () => {
    tool({
      description: "checks plugin types",
      schema: z.object({}),
      execute: (_args, ctx) => {
        expectTypeOf(ctx.plugins.analytics.query)
          .parameter(0)
          .toEqualTypeOf<{ query: string }>();
        expectTypeOf(
          ctx.plugins.analytics.query({ query: "SELECT 1" }),
        ).toEqualTypeOf<Promise<CallToolResult>>();
        expectTypeOf(ctx.plugins.lakebase.query)
          .parameter(0)
          .toEqualTypeOf<{ text: string; values?: unknown[] }>();
        // Volume keys and space aliases aren't typed, so these take any arguments.
        expectTypeOf(ctx.plugins.files["uploads.read"])
          .parameter(0)
          .toEqualTypeOf<Record<string, unknown>>();
        expectTypeOf(ctx.plugins.analytics["query.any_name"])
          .parameter(0)
          .toEqualTypeOf<Record<string, unknown>>();
        // @ts-expect-error the analytics query tool takes { query }
        void ctx.plugins.analytics.query({ sql: "SELECT 1" });
      },
    });
  });

  test('a runAs "user" tool never gets the App\'s client without a caller', async () => {
    const t = tool({
      name: "whoami",
      description: "reads ctx.client",
      schema: z.object({}),
      runAs: "user",
      execute: (_args, ctx) => (ctx.client as unknown as { name: string }).name,
    });
    await expect(t.execute({})).rejects.toThrow(
      'Tool "whoami" declares runAs: "user", but no caller is in scope',
    );
    const alice = snapshotCallerContext({
      client: { name: "alice" } as unknown as WorkspaceClient,
      principal: { type: "user", userId: "alice" },
      tokenFingerprint: "alice",
      workspaceId: Promise.resolve("ws"),
    });
    expect(await runInCallerContext(alice, () => t.execute({}))).toBe("alice");
    // Development without a forwarded token runs as the App on purpose, with or
    // without an OpenTelemetry context manager (none is registered here).
    const services = mockServiceContext({
      serviceDatabricksClient: { name: "app" },
      userDatabricksClient: { name: "user" },
    });
    vi.stubEnv("NODE_ENV", "development");
    try {
      const scope = createRequestScope(createMockRequest({}));
      expect(await scope.run(() => t.execute({}))).toBe("app");
      // Development alone isn't enough: a call outside any request scope still fails closed.
      await expect(t.execute({})).rejects.toThrow(
        'declares runAs: "user", but no caller is in scope',
      );
      // Nor is the fallback inherited: a nested request that carries a token gets its caller,
      // and leaving that caller's scope there fails closed instead of reaching the App.
      await scope.run(async () => {
        const nested = createRequestScope(createMockRequest({ obo: true }));
        expect(await nested.run(() => t.execute({}))).toBe("user");
        await expect(
          nested.run(() => runOutsideCallerScope(() => t.execute({}))),
        ).rejects.toThrow('declares runAs: "user", but no caller is in scope');
      });
    } finally {
      vi.unstubAllEnvs();
      services.restore();
    }
  });
});

describe("tool() output, text, view and visibility", () => {
  test("output publishes an object outputSchema and carries text, view and visibility", () => {
    const zones = tool({
      name: "top_zones",
      description: "Top pickup zones.",
      schema: z.object({}),
      output: z.object({ zones: z.array(z.object({ zip: z.string() })) }),
      text: (result) => `${result.zones.length} zones`,
      view: "pickup-zones",
      visibility: "app",
      execute: () => ({ zones: [{ zip: "10001" }] }),
    });

    expect(zones.outputSchema).toMatchObject({
      type: "object",
      properties: { zones: { type: "array" } },
    });
    expect(zones.outputSchema).not.toHaveProperty("$schema");
    expect(zones.text?.({ zones: [] })).toBe("0 zones");
    expect(zones.view).toBe("pickup-zones");
    expect(zones.visibility).toBe("app");
  });

  test("tools without the new fields leave them unset", () => {
    const plain = tool({
      description: "plain",
      schema: z.object({}),
      execute: () => "ok",
    });
    expect(plain).not.toHaveProperty("outputSchema");
    expect(plain).not.toHaveProperty("text");
    expect(plain).not.toHaveProperty("view");
    expect(plain).not.toHaveProperty("visibility");
  });

  test("execute and text are typed with the output schema", () => {
    tool({
      description: "typed",
      schema: z.object({}),
      output: z.object({ count: z.number() }),
      // @ts-expect-error the result must match the output schema
      execute: () => ({ count: "three" }),
    });
    tool({
      description: "typed text",
      schema: z.object({}),
      output: z.object({ count: z.number() }),
      // @ts-expect-error text receives the output type, not unknown
      text: (result: { count: string }) => result.count,
      execute: () => ({ count: 3 }),
    });
  });
});

describe("formatZodError", () => {
  test("formats a single issue with the tool name", () => {
    const schema = z.object({ city: z.string() });
    const result = schema.safeParse({});
    if (result.success) throw new Error("expected failure");

    const msg = formatZodError(result.error, "get_weather");
    expect(msg).toMatch(/^Invalid arguments for get_weather: /);
    expect(msg).toContain("city:");
  });

  test("joins multiple issues with '; '", () => {
    const schema = z.object({ a: z.string(), b: z.number() });
    const result = schema.safeParse({});
    if (result.success) throw new Error("expected failure");

    const msg = formatZodError(result.error, "t");
    expect(msg.split(";").length).toBeGreaterThanOrEqual(2);
  });
});
