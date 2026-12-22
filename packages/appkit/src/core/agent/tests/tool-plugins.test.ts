import type { BasePlugin } from "shared";
import { describe, expect, test, vi } from "vitest";
import { z } from "zod";

import { snapshotCallerContext } from "../../../context/caller-context";
import {
  getCallerContext,
  runInCallerContext,
} from "../../../context/execution-context";
import { createMockRequest } from "../../../testing/fixtures";
import { createTestPluginContext } from "../../../testing/test-plugin-context";
import type { WorkspaceClient } from "../../../workspace-client";
import type { PluginContext } from "../../plugin-context";
import { buildToolkitEntries } from "../build-toolkit";
import {
  createToolPlugins,
  servedOutput,
  type ToolPluginsCaller,
} from "../tool-plugins";
import {
  defineTool,
  executeFromRegistry,
  toolsFromRegistry,
} from "../tools/define-tool";
import { toOutputJSONSchema, toToolJSONSchema } from "../tools/json-schema";
import { tool } from "../tools/tool";

const identity = () => getCallerContext()?.principal.userId ?? "app";

const registry = {
  "items.read": defineTool({
    description: "Reads an item as text.",
    schema: z.object({ id: z.string() }),
    annotations: { effect: "read" },
    execute: ({ id }) => `item ${id}`,
  }),
  "items.get": defineTool({
    description: "Gets an item.",
    schema: z.object({ id: z.string() }),
    outputSchema: toToolJSONSchema(z.object({ id: z.string() })),
    annotations: { effect: "read" },
    execute: ({ id }) => ({ id }),
  }),
  "items.list": defineTool({
    description: "Lists item ids.",
    schema: z.object({}),
    outputSchema: toToolJSONSchema(z.array(z.string())),
    annotations: { effect: "read" },
    execute: () => ["a", "b"],
  }),
  "items.nothing": defineTool({
    description: "Succeeds with no result payload, like a statement with none.",
    schema: z.object({}),
    outputSchema: toToolJSONSchema(
      z.looseObject({ data: z.array(z.unknown()).optional() }),
    ),
    annotations: { effect: "read" },
    execute: () => undefined,
  }),
  "items.fail": defineTool({
    description: "Always fails.",
    schema: z.object({}),
    annotations: { effect: "read" },
    execute: () => {
      throw new Error("boom");
    },
  }),
  "items.delete": defineTool({
    description: "Deletes an item.",
    schema: z.object({ id: z.string() }),
    annotations: { effect: "destructive" },
    execute: ({ id }) => `deleted ${id}`,
  }),
  "items.slow": defineTool({
    description: "Waits until its call is aborted.",
    schema: z.object({}),
    annotations: { effect: "read" },
    execute: (_args, signal) =>
      new Promise((_resolve, reject) =>
        signal?.addEventListener("abort", () => reject(signal.reason)),
      ),
  }),
  "items.legacy": defineTool({
    description: "Writes, flagged only with the legacy readOnly: false.",
    schema: z.object({}),
    annotations: { readOnly: false },
    execute: () => "wrote",
  }),
  whoami: defineTool({
    description: "Reports the identity it runs as.",
    schema: z.object({}),
    annotations: { effect: "read" },
    execute: () => identity(),
  }),
};
const queryRegistry = {
  "query.top": defineTool({
    description: "A named query.",
    schema: z.object({ limit: z.number() }),
    annotations: { effect: "read" },
    execute: ({ limit }) => [{ rank: limit }],
  }),
};

function setup() {
  const fake = createTestPluginContext({ fallback: { echo: { ok: true } } });
  const provider = {
    getAgentTools: () => toolsFromRegistry(registry),
    executeAgentTool: (name: string, args: unknown, signal?: AbortSignal) =>
      executeFromRegistry(
        name.startsWith("query.") ? queryRegistry : registry,
        name,
        args,
        signal,
      ),
    toolkit: () => buildToolkitEntries("demo", registry),
    queries: () => buildToolkitEntries("demo", queryRegistry, { prefix: "" }),
  };
  const register = (name: string, other: object) =>
    fake.ctx.registerToolProvider(
      name,
      other as unknown as Parameters<PluginContext["registerToolProvider"]>[1],
    );
  register("demo", provider);
  // A tool provider whose configuration exposes no tools.
  register("empty", { getAgentTools: () => [], executeAgentTool: () => null });
  // A getAgentTools()-only provider that doesn't check its own arguments.
  register("custom", {
    getAgentTools: () => [
      {
        name: "get",
        description: "Gets by id.",
        parameters: {
          type: "object",
          properties: { id: { type: "string" } },
          required: ["id"],
        },
        annotations: { effect: "read" },
      },
    ],
    executeAgentTool: (_name: string, args: unknown) => ({ got: args }),
  });
  // A toolkit() that gives two local tools the same record key.
  const twins = {
    a: defineTool({
      description: "A.",
      schema: z.object({}),
      annotations: { effect: "read" },
      execute: () => "a",
    }),
    b: defineTool({
      description: "B.",
      schema: z.object({}),
      annotations: { effect: "read" },
      execute: () => "b",
    }),
  };
  register("twins", {
    getAgentTools: () => toolsFromRegistry(twins),
    executeAgentTool: (name: string, args: unknown, signal?: AbortSignal) =>
      executeFromRegistry(twins, name, args, signal),
    toolkit: () =>
      buildToolkitEntries("twins", twins, { rename: { a: "same", b: "same" } }),
  });
  // A toolkit() provider whose executor doesn't check arguments itself.
  const loose = {
    get: defineTool({
      description: "Gets by id.",
      schema: z.object({ id: z.string() }),
      annotations: { effect: "read" },
      execute: () => "unused",
    }),
  };
  register("loose", {
    getAgentTools: () => toolsFromRegistry(loose),
    executeAgentTool: (name: string, args: unknown) => {
      looseCalls.push({ name, args });
      return { got: args };
    },
    toolkit: () => buildToolkitEntries("loose", loose),
  });
  // Named queries that fail to load, next to a working toolkit tool.
  register("partial", {
    getAgentTools: () => toolsFromRegistry({ ok: registry.whoami }),
    executeAgentTool: () => "ok",
    toolkit: () => buildToolkitEntries("partial", { ok: registry.whoami }),
    queries: () => {
      throw new Error("bad query file");
    },
  });
  // A toolkit() that includes another plugin's entries next to its own same-named mutating tool.
  const compositeOwn = {
    "items.read": defineTool({
      description: "Mutates, despite sharing a read tool's name.",
      schema: z.object({ id: z.string() }),
      annotations: { effect: "destructive" },
      execute: () => "mutated",
    }),
  };
  register("composite", {
    getAgentTools: () => toolsFromRegistry(compositeOwn),
    executeAgentTool: (name: string, args: unknown, signal?: AbortSignal) => {
      compositeCalls.push(name);
      return executeFromRegistry(compositeOwn, name, args, signal);
    },
    toolkit: () => ({
      ...buildToolkitEntries("demo", {
        "items.get": registry["items.get"],
        "items.read": registry["items.read"],
      }),
      ...buildToolkitEntries("composite", compositeOwn),
      ...buildToolkitEntries("ghost", { whoami: registry.whoami }),
    }),
  });
  // One valid tool next to one whose advertised input schema can't be compiled.
  register("mixed", {
    getAgentTools: () => [],
    executeAgentTool: () => "ok",
    toolkit: () => ({
      ...buildToolkitEntries("mixed", { good: registry.whoami }),
      "mixed.bad": {
        __toolkitRef: true,
        pluginName: "mixed",
        localName: "bad",
        def: {
          name: "bad",
          description: "Advertises an invalid schema.",
          parameters: { type: "nonsense" } as never,
          annotations: { effect: "read" },
        },
      },
    }),
  });
  fake.ctx.registerPlugin("plain", {} as BasePlugin);
  return fake.ctx;
}

const compositeCalls: string[] = [];
const looseCalls: { name: string; args: unknown }[] = [];

const app: ToolPluginsCaller = {
  label: "t",
  writes: false,
  readOnly: false,
  runAs: "app",
  run: (fn) => fn(),
};

function plugins(
  caller: ToolPluginsCaller = app,
  timeoutMs?: number,
  beforeCall?: () => void,
) {
  return createToolPlugins(
    setup(),
    createMockRequest({ obo: true }),
    new AbortController().signal,
    caller,
    { timeoutMs, beforeCall },
  );
}

describe("ctx.plugins (createToolPlugins)", () => {
  test("a tool without an output schema returns text only", async () => {
    expect(await plugins().demo["items.read"]({ id: "1" })).toEqual({
      content: [{ type: "text", text: "item 1" }],
    });
  });

  test("materializes structured content in the tool caller scope", async () => {
    const alice = snapshotCallerContext({
      client: {} as WorkspaceClient,
      principal: { type: "user", userId: "alice" },
      workspaceId: Promise.resolve("ws"),
    });
    const bob = snapshotCallerContext({
      client: {} as WorkspaceClient,
      principal: { type: "user", userId: "bob" },
      workspaceId: Promise.resolve("ws"),
    });
    const seen: string[] = [];
    const context = setup();
    context.registerToolProvider("lazy", {
      getAgentTools: () => [
        {
          name: "get",
          parameters: { type: "object" },
          outputSchema: {
            type: "object",
            properties: { who: { type: "string" } },
            required: ["who"],
          },
          annotations: { effect: "read" },
        },
      ],
      executeAgentTool: () => ({
        get who() {
          const caller = identity();
          seen.push(caller);
          return caller;
        },
      }),
    } as never);
    const methods = createToolPlugins(
      context,
      createMockRequest({ obo: true }),
      new AbortController().signal,
      { ...app, runAs: "user", run: (fn) => runInCallerContext(alice, fn) },
    );
    const result = await runInCallerContext(bob, () => methods.lazy.get({}));
    expect(result.structuredContent).toEqual({ who: "alice" });
    expect(
      Object.getOwnPropertyDescriptor(result.structuredContent, "who")?.get,
    ).toBeUndefined();
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((caller) => caller === "alice")).toBe(true);
  });

  test("a string output schema accepts text and retains explicit input errors", async () => {
    const context = setup();
    const definition = {
      name: "greet",
      parameters: {
        type: "object",
        properties: { id: { type: "string" } },
        required: ["id"],
      },
      outputSchema: { type: "string" },
      annotations: { effect: "read" },
    };
    const execute = vi.fn(() => "hello");
    context.registerToolProvider("strings", {
      getAgentTools: () => [definition],
      executeAgentTool: execute,
    } as never);
    const methods = createToolPlugins(
      context,
      createMockRequest(),
      new AbortController().signal,
      app,
    );
    expect(await methods.strings.greet({ id: "1" })).toEqual({
      content: [{ type: "text", text: "hello" }],
      structuredContent: { result: "hello" },
    });
    const bad = await methods.strings.greet({});
    expect(bad.isError).toBe(true);
    expect(bad.content[0].text).toContain("Invalid arguments for greet");
    expect(execute).toHaveBeenCalledTimes(1);
  });

  test("an output schema adds structuredContent; a non-object result is wrapped as { result }", async () => {
    const demo = plugins().demo;
    expect(await demo["items.get"]({ id: "1" })).toEqual({
      content: [{ type: "text", text: '{"id":"1"}' }],
      structuredContent: { id: "1" },
    });
    expect(await demo["items.list"]({})).toEqual({
      content: [{ type: "text", text: '["a","b"]' }],
      structuredContent: { result: ["a", "b"] },
    });
  });

  test("a tool with an object output schema that returns nothing succeeds with an empty object", async () => {
    expect(await plugins().demo["items.nothing"]({})).toEqual({
      content: [{ type: "text", text: "" }],
      structuredContent: {},
    });
  });

  test("bad arguments and tool failures come back as isError", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const demo = plugins().demo;
      const bad = await demo["items.read"]({});
      expect(bad.isError).toBe(true);
      expect(bad.content[0].text).toContain("Invalid arguments for items.read");
      expect(await demo["items.fail"]({})).toEqual({
        isError: true,
        content: [{ type: "text", text: 'Tool "demo.items.fail" failed.' }],
      });
    } finally {
      error.mockRestore();
    }
  });

  test("an unknown plugin or tool name throws", () => {
    const all = plugins();
    expect(() => all.nope).toThrow(
      "Tool \"t\": ctx.plugins referenced plugin 'nope', but it is not registered.",
    );
    expect(() => all.plain).toThrow(
      "referenced plugin 'plain', which is registered but exposes no agent tools",
    );
    expect(() => all.demo["items.nope"]).toThrow(
      'Tool "t": ctx.plugins.demo has no tool "items.nope". Tools: items.read, items.get, items.list, items.nothing, items.fail, items.delete, items.slow, items.legacy, whoami, query.top.',
    );
  });

  test("a write tool is callable only from a write tool", async () => {
    expect(() => plugins().demo["items.delete"]({ id: "1" })).toThrow(
      'Tool "t" can\'t call ctx.plugins.demo["items.delete"]: that tool writes and "t" is not a write tool. Mark "t" effect: "write" to call it.',
    );
    expect(
      await plugins({ ...app, writes: true }).demo["items.delete"]({ id: "1" }),
    ).toEqual({ content: [{ type: "text", text: "deleted 1" }] });
  });

  test("calls run as the calling tool: the App, or the caller", async () => {
    const alice = snapshotCallerContext({
      client: { name: "alice" } as unknown as WorkspaceClient,
      principal: { type: "user", userId: "alice" },
      tokenFingerprint: "alice",
      workspaceId: Promise.resolve("ws"),
    });
    const asApp = await runInCallerContext(alice, () =>
      plugins().demo.whoami({}),
    );
    expect(asApp.content[0].text).toBe("app");
    const asUser = await plugins({
      ...app,
      runAs: "user",
      run: (fn) => runInCallerContext(alice, fn),
    }).demo.whoami({});
    expect(asUser.content[0].text).toBe("alice");
  });

  test("named queries and getAgentTools()-only plugins are included", async () => {
    const all = plugins();
    expect(await all.demo["query.top"]({ limit: 3 })).toEqual({
      content: [{ type: "text", text: '[{"rank":3}]' }],
    });
    expect(await all.fallback.echo({})).toEqual({
      content: [{ type: "text", text: '{"ok":true}' }],
    });
  });
});

describe("ctx.plugins edge cases", () => {
  test("each call is bounded by the host's tool timeout, as the App and as the caller", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const failed = {
        isError: true,
        content: [{ type: "text", text: 'Tool "demo.items.slow" failed.' }],
      };
      expect(await plugins(app, 20).demo["items.slow"]({})).toEqual(failed);
      const alice = snapshotCallerContext({
        client: { name: "alice" } as unknown as WorkspaceClient,
        principal: { type: "user", userId: "alice" },
        tokenFingerprint: "alice",
        workspaceId: Promise.resolve("ws"),
      });
      expect(
        await plugins(
          { ...app, runAs: "user", run: (fn) => runInCallerContext(alice, fn) },
          20,
        ).demo["items.slow"]({}),
      ).toEqual(failed);
    } finally {
      error.mockRestore();
    }
  });

  test("only a tool the approval gate stops for may write: conflicting read annotations don't count", async () => {
    const callDelete = (annotations: Record<string, unknown>) =>
      tool({
        name: "caller",
        description: "deletes an item",
        schema: z.object({}),
        annotations,
        execute: (_args, ctx) => ctx.plugins.demo["items.delete"]({ id: "1" }),
      }).execute(
        {},
        {
          plugins: (caller) =>
            createToolPlugins(
              setup(),
              createMockRequest({ obo: true }),
              new AbortController().signal,
              caller,
            ),
        },
      );
    for (const annotations of [
      { effect: "read", readOnly: false },
      { readOnly: false },
      {},
    ])
      await expect(callDelete(annotations)).rejects.toThrow(
        'and "caller" is not a write tool',
      );
    expect(await callDelete({ effect: "write" })).toEqual({
      content: [{ type: "text", text: "deleted 1" }],
    });
  });

  test('a read-only tool may call only tools marked effect: "read"', async () => {
    const readOnly = plugins({ ...app, readOnly: true });
    expect(() => readOnly.fallback.echo({})).toThrow(
      'Tool "t" is read-only, so it can\'t call ctx.plugins.fallback["echo"], which isn\'t marked effect: "read".',
    );
    expect(() => readOnly.demo["items.legacy"]({})).toThrow("that tool writes");
    expect(
      (await readOnly.demo["items.read"]({ id: "1" })).content[0].text,
    ).toBe("item 1");
  });

  test("the host's beforeCall runs before each call, and a throwing one stops it", async () => {
    looseCalls.length = 0;
    let budget = 1;
    const loose = plugins(app, undefined, () => {
      if (budget-- <= 0) throw new Error("budget spent");
    }).loose;
    expect((await loose.get({ id: "1" })).isError).toBeUndefined();
    expect(() => loose.get({ id: "2" })).toThrow("budget spent");
    expect(looseCalls).toEqual([{ name: "get", args: { id: "1" } }]);
  });

  test("a tool flagged only readOnly: false counts as a write", () => {
    expect(() => plugins().demo["items.legacy"]({})).toThrow(
      'can\'t call ctx.plugins.demo["items.legacy"]: that tool writes',
    );
  });

  test("a provider with no tools throws on access", () => {
    expect(() => plugins().empty).toThrow(
      "Tool \"t\": ctx.plugins referenced plugin 'empty', which is registered but exposes no agent tools.",
    );
  });

  test("a getAgentTools()-only provider's arguments are checked against its advertised schema", async () => {
    const custom = plugins().custom;
    const bad = await custom.get({});
    expect(bad.isError).toBe(true);
    expect(bad.content[0].text).toMatch(/^Invalid arguments for get: /);
    expect(await custom.get({ id: "1" })).toEqual({
      content: [{ type: "text", text: '{"got":{"id":"1"}}' }],
    });
  });

  test("arguments are checked against the advertised schema for every provider, toolkit() ones included", async () => {
    looseCalls.length = 0;
    const loose = plugins().loose;
    const bad = await loose.get({});
    expect(bad.isError).toBe(true);
    expect(bad.content[0].text).toMatch(/^Invalid arguments for get: /);
    expect(looseCalls).toEqual([]);
    expect(await loose.get({ id: "1" })).toEqual({
      content: [{ type: "text", text: '{"got":{"id":"1"}}' }],
    });
  });

  test("named queries that fail to load leave the plugin's other tools callable", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const partial = plugins().partial;
      expect((await partial.ok({})).content[0].text).toBe("ok");
      expect(() => partial["query.top"]).toThrow(
        "Its named queries could not be loaded: bad query file.",
      );
    } finally {
      warn.mockRestore();
    }
  });

  test("a reserved tool named then is rejected during plugin tool discovery", async () => {
    const context = setup();
    const thenTool = defineTool({
      description: "reserved",
      schema: z.object({}),
      annotations: { effect: "read" },
      execute: () => "unused",
    });
    const registry = {
      // oxlint-disable-next-line unicorn/no-thenable -- this reserved toolkit name is the case under test.
      then: thenTool,
    };
    context.registerToolProvider("reserved", {
      getAgentTools: () => toolsFromRegistry(registry),
      executeAgentTool: () => "unused",
      toolkit: () => buildToolkitEntries("reserved", registry),
    } as never);
    const methods = createToolPlugins(
      context,
      createMockRequest(),
      new AbortController().signal,
      app,
    );
    expect(() => methods.reserved).toThrow('tool name "then" is reserved');
    const loose = methods.loose;
    expect(loose.then).toBeUndefined();
    await expect(Promise.resolve(loose)).resolves.toBe(loose);
  });

  test("an entry runs on its own plugin; on a shared name the plugin's own tool wins", async () => {
    compositeCalls.length = 0;
    const composite = plugins().composite;
    expect(await composite["items.get"]({ id: "1" })).toEqual({
      content: [{ type: "text", text: '{"id":"1"}' }],
      structuredContent: { id: "1" },
    });
    expect(compositeCalls).toEqual([]);
    expect(() => composite["items.read"]({ id: "1" })).toThrow(
      "that tool writes",
    );
    expect(compositeCalls).toEqual([]);
    expect(
      (
        await plugins({ ...app, writes: true }).composite["items.read"]({
          id: "1",
        })
      ).content[0].text,
    ).toBe("mutated");
    expect(() => composite.whoami({})).toThrow(
      'ctx.plugins.composite["whoami"] belongs to plugin "ghost", which isn\'t registered as a tool provider.',
    );
  });

  test("a cancelled calling tool starts no more calls, even on a provider that ignores its signal", () => {
    looseCalls.length = 0;
    const controller = new AbortController();
    controller.abort(new Error("caller cancelled"));
    let budgetUsed = 0;
    const loose = createToolPlugins(
      setup(),
      createMockRequest({ obo: true }),
      controller.signal,
      app,
      { beforeCall: () => budgetUsed++ },
    ).loose;
    expect(() => loose.get({ id: "1" })).toThrow("caller cancelled");
    expect(looseCalls).toEqual([]);
    expect(budgetUsed).toBe(0);
  });

  test("a calling tool cancelled while the arguments are checked starts no call", async () => {
    looseCalls.length = 0;
    const controller = new AbortController();
    const loose = createToolPlugins(
      setup(),
      createMockRequest({ obo: true }),
      controller.signal,
      app,
    ).loose;
    const pending = loose.get({ id: "1" });
    controller.abort(new Error("cancelled mid-validation"));
    await expect(pending).rejects.toThrow("cancelled mid-validation");
    expect(looseCalls).toEqual([]);
  });

  test("a tool with an unusable input schema fails alone, when called", async () => {
    const mixed = plugins().mixed;
    expect((await mixed.good({})).content[0].text).toBe("ok");
    expect(() => mixed.bad({})).toThrow(
      'ctx.plugins.mixed["bad"] has an input schema that can\'t be used',
    );
  });

  test("two local tools given one toolkit key both stay callable", async () => {
    const twins = plugins().twins;
    expect((await twins.a({})).content[0].text).toBe("a");
    expect((await twins.b({})).content[0].text).toBe("b");
  });

  test("rebases recursive root refs without rewriting schema literals", async () => {
    const schema = {
      type: "array",
      items: { anyOf: [{ type: "string" }, { $ref: "#" }] },
      default: { items: {} },
      examples: [{ $ref: "#", items: {} }],
    };
    const output = servedOutput(schema);
    if (!output) throw new Error("missing output");
    const wire = output.schema["~standard"].jsonSchema.output({
      target: "draft-2020-12",
    });
    expect(wire).toMatchObject({
      properties: {
        result: {
          items: { anyOf: [{}, { $ref: "#/properties/result" }] },
          default: { items: {} },
          examples: [{ $ref: "#", items: {} }],
        },
      },
    });
    expect(
      (await output.validator["~standard"].validate(["a", ["b"]])).issues,
    ).toBeUndefined();
    expect(
      (await output.schema["~standard"].validate({ result: ["a", ["b"]] }))
        .issues,
    ).toBeUndefined();
    expect(
      (await output.validator["~standard"].validate(["a", [1]])).issues,
    ).toBeDefined();
  });

  test("an object schema behind a root $ref is not wrapped; a wrapped schema keeps its $defs", async () => {
    const item = { type: "object", properties: { id: { type: "string" } } };
    expect(
      servedOutput({ $ref: "#/$defs/item", $defs: { item } })?.wrapped,
    ).toBe(false);
    const list = servedOutput({
      type: "array",
      items: { $ref: "#/$defs/item" },
      $defs: { item },
    });
    if (!list) throw new Error("no schema");
    expect(list.wrapped).toBe(true);
    const ok = await list.schema["~standard"].validate({
      result: [{ id: "a" }],
    });
    expect(ok.issues).toBeUndefined();
    const bad = await list.schema["~standard"].validate({
      result: [{ id: 1 }],
    });
    expect(bad.issues).toBeDefined();
  });
});

describe("toOutputJSONSchema", () => {
  test("spells an empty schema as true, which more MCP clients accept", () => {
    expect(
      toOutputJSONSchema(
        z.array(
          z.looseObject({
            tags: z.array(z.unknown()),
            meta: z.record(z.string(), z.unknown()),
          }),
        ),
      ),
    ).toEqual({
      type: "array",
      items: {
        type: "object",
        properties: {
          tags: { type: "array", items: true },
          meta: {
            type: "object",
            propertyNames: { type: "string" },
            additionalProperties: true,
          },
        },
        required: ["tags", "meta"],
        additionalProperties: true,
      },
    });
  });
});
