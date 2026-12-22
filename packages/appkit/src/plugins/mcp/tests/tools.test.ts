import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { QUERY_METADATA_FILE } from "../../../../../shared/src/schemas/query-metadata-bundle";
import { getWorkspaceClient } from "../../../context";
import {
  getCallerContext,
  runInCallerContext,
} from "../../../context/execution-context";
import { buildToolkitEntries } from "../../../core/agent/build-toolkit";
import {
  defineTool,
  executeFromRegistry,
} from "../../../core/agent/tools/define-tool";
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
import { loadMcpDir } from "../discover";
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

  it("serves a read tool that shares a renamed name with an unserved write tool", () => {
    const fake = createTestPluginContext({ sample: { read: "", write: "" } });
    const [read, write] = fake.providers.get("sample")?.tools ?? [];
    read.annotations = { effect: "read" };
    write.annotations = { effect: "write" };
    const rename = { read: "lookup", write: "lookup" };
    const tools = resolveTools(fake.ctx, (plugins) =>
      plugins.sample.toolkit({ rename }),
    );
    expect(tools.map((t) => [t.name, t.annotations.readOnlyHint])).toEqual([
      ["lookup", true],
    ]);
    // Serving both is still a name clash.
    expect(() =>
      resolveTools(fake.ctx, (plugins) =>
        plugins.sample.toolkit({ rename, only: ["read", "write"] }),
      ),
    ).toThrow('both map to "lookup"');
  });

  it("serves a read tool whose annotations are only on its toolkit entry", () => {
    // The definitions carry no annotations; the provider's toolkit entries do.
    const fake = createTestPluginContext({ sample: { read: "", write: "" } });
    const registry = {
      read: defineTool({
        description: "read",
        schema: z.object({}),
        annotations: { effect: "read" },
        execute: () => "",
      }),
      write: defineTool({
        description: "write",
        schema: z.object({}),
        annotations: { effect: "write" },
        execute: () => "",
      }),
    };
    Object.assign(fake.ctx.getToolProviders()[0].provider, {
      toolkit: (opts?: object) => buildToolkitEntries("sample", registry, opts),
    });
    const names = (opts: object) =>
      resolveTools(fake.ctx, (plugins) => plugins.sample.toolkit(opts)).map(
        (t) => t.name,
      );
    expect(names({})).toEqual(["sample.read"]);
    expect(names({ rename: { read: "lookup", write: "lookup" } })).toEqual([
      "lookup",
    ]);
  });

  it("judges tools by the entries built for the requested options", () => {
    const fake = createTestPluginContext({ sample: { read: "" } });
    const registry = (annotations?: { effect: "read" }) => ({
      read: defineTool({
        description: "read",
        schema: z.object({}),
        annotations,
        execute: () => "",
      }),
    });
    // This provider marks the tool read-only only under the "public." prefix.
    Object.assign(fake.ctx.getToolProviders()[0].provider, {
      toolkit: (opts?: { prefix?: string }) =>
        buildToolkitEntries(
          "sample",
          registry(opts?.prefix === "public." ? { effect: "read" } : undefined),
          opts,
        ),
    });
    expect(
      resolveTools(fake.ctx, (plugins) =>
        plugins.sample.toolkit({ prefix: "public." }),
      ).map((t) => t.name),
    ).toEqual(["public.read"]);
  });

  it("judges tools by the entries the provider returns, after it changes them", () => {
    const fake = createTestPluginContext({ sample: { lookup: "", save: "" } });
    const registry = {
      lookup: defineTool({
        description: "lookup",
        schema: z.object({}),
        execute: () => "",
      }),
      save: defineTool({
        description: "save",
        schema: z.object({}),
        annotations: { effect: "write" },
        execute: () => "",
      }),
    };
    // This provider marks lookup read-only on the entry only after building it.
    Object.assign(fake.ctx.getToolProviders()[0].provider, {
      toolkit: (opts?: object) => {
        const entries = buildToolkitEntries("sample", registry, opts);
        for (const entry of Object.values(entries))
          if (entry.localName === "lookup")
            entry.annotations = { effect: "read" };
        return entries;
      },
    });
    const names = (opts: object) =>
      resolveTools(fake.ctx, (plugins) => plugins.sample.toolkit(opts)).map(
        (t) => t.name,
      );
    expect(names({ prefix: "public." })).toEqual(["public.lookup"]);
    // A clash with the unserved write tool doesn't hide it either.
    expect(
      names({ prefix: "public.", rename: { lookup: "find", save: "find" } }),
    ).toEqual(["find"]);
  });

  it("refuses a served tool a custom toolkit assigned to __proto__, instead of losing it", () => {
    const fake = createTestPluginContext({ sample: { read: "" } });
    const [def] = fake.providers.get("sample")?.tools ?? [];
    const entry = (effect: "read" | "write") => ({
      __toolkitRef: true,
      pluginName: "sample",
      localName: "read",
      def: { ...def, annotations: { effect } },
    });
    const provider = fake.ctx.getToolProviders()[0].provider;
    for (const [effect, outcome] of [
      ["read", "throws"],
      ["write", "skips"],
    ] as const) {
      Object.assign(provider, {
        toolkit: () => {
          const record: Record<string, unknown> = {};
          // Assignment, not defineProperty: the entry becomes the record's prototype.
          record["__proto__"] = entry(effect);
          return record;
        },
      });
      const run = () =>
        resolveTools(fake.ctx, (plugins) => plugins.sample.toolkit());
      if (outcome === "throws")
        expect(run).toThrow(
          'MCP toolkit "sample": tool "read" would be named "__proto__"',
        );
      else expect(run()).toEqual([]);
    }
  });

  it("names a tool by its real key when a provider composes several builder records", () => {
    const fake = createTestPluginContext({ sample: { alpha: "" } });
    const tool = (effect: "read" | "write") =>
      defineTool({
        description: effect,
        schema: z.object({}),
        annotations: { effect },
        execute: () => "",
      });
    Object.assign(fake.ctx.getToolProviders()[0].provider, {
      toolkit: () => ({
        // alpha and beta clash on "x", so beta gets a stand-in key...
        ...buildToolkitEntries(
          "sample",
          { alpha: tool("write"), beta: tool("write") },
          { rename: { alpha: "x", beta: "x" } },
        ),
        // ...which a real key in a second record must not be taken for.
        ...buildToolkitEntries(
          "sample",
          { gamma: tool("read") },
          { rename: { gamma: "x#beta" } },
        ),
      }),
    });
    expect(
      resolveTools(fake.ctx, (plugins) => plugins.sample.toolkit()).map(
        (t) => t.name,
      ),
    ).toEqual(["x#beta"]);
  });

  it("doesn't take a real key for a stand-in, even when it is the same string", () => {
    const fake = createTestPluginContext({ sample: { alpha: "" } });
    const tool = (effect: "read" | "write") =>
      defineTool({
        description: effect,
        schema: z.object({}),
        annotations: { effect },
        execute: () => "",
      });
    let standIn = "";
    Object.assign(fake.ctx.getToolProviders()[0].provider, {
      toolkit: () => {
        const first = buildToolkitEntries(
          "sample",
          { alpha: tool("write"), beta: tool("write") },
          { rename: { alpha: "x", beta: "x" } },
        );
        // Reuse the exact stand-in beta got as gamma's real key.
        standIn = Object.keys(first).find((key) => key !== "x") ?? "";
        return {
          ...first,
          ...buildToolkitEntries(
            "sample",
            { gamma: tool("read") },
            { rename: { gamma: standIn } },
          ),
        };
      },
    });
    const names = resolveTools(fake.ctx, (plugins) =>
      plugins.sample.toolkit(),
    ).map((t) => t.name);
    expect(standIn).not.toBe("");
    expect(names).toEqual([standIn]);
  });

  it("doesn't take a rebuilt copy of the same tool for its stand-in", () => {
    const fake = createTestPluginContext({ sample: { alpha: "" } });
    const tool = (effect: "read" | "write") =>
      defineTool({
        description: effect,
        schema: z.object({}),
        annotations: { effect },
        execute: () => "",
      });
    let standIn = "";
    Object.assign(fake.ctx.getToolProviders()[0].provider, {
      toolkit: () => {
        const first = buildToolkitEntries(
          "sample",
          { alpha: tool("read"), beta: tool("write") },
          { rename: { alpha: "x", beta: "x" } },
        );
        standIn = Object.keys(first).find((key) => key !== "x") ?? "";
        // A second, read-only beta replaces the first under that exact string as its real key.
        return {
          ...first,
          ...buildToolkitEntries(
            "sample",
            { beta: tool("read") },
            { rename: { beta: standIn } },
          ),
        };
      },
    });
    const names = resolveTools(fake.ctx, (plugins) =>
      plugins.sample.toolkit(),
    ).map((t) => t.name);
    expect(standIn).not.toBe("");
    expect(names).toEqual(["x", standIn]);
  });

  it("keeps a real key that a later record's stand-in would have overwritten", () => {
    const fake = createTestPluginContext({ sample: { alpha: "" } });
    const tool = (effect: "read" | "write") =>
      defineTool({
        description: effect,
        schema: z.object({}),
        annotations: { effect },
        execute: () => "",
      });
    Object.assign(fake.ctx.getToolProviders()[0].provider, {
      toolkit: () => ({
        // A read tool whose real key happens to look like a stand-in...
        ...buildToolkitEntries(
          "sample",
          { gamma: tool("read") },
          { rename: { gamma: "x#beta" } },
        ),
        // ...followed by a record where beta clashes with alpha on "x" and gets a stand-in.
        ...buildToolkitEntries(
          "sample",
          { alpha: tool("write"), beta: tool("write") },
          { rename: { alpha: "x", beta: "x" } },
        ),
      }),
    });
    expect(
      resolveTools(fake.ctx, (plugins) => plugins.sample.toolkit()).map(
        (t) => t.name,
      ),
    ).toEqual(["x#beta"]);
  });

  it("gives each build's stand-in its own key, so a later build can't drop an earlier served tool", () => {
    const fake = createTestPluginContext({ sample: { alpha: "" } });
    const tool = (effect: "read" | "write") =>
      defineTool({
        description: effect,
        schema: z.object({}),
        annotations: { effect },
        execute: () => "",
      });
    const clash = { rename: { alpha: "x", beta: "x" } };
    Object.assign(fake.ctx.getToolProviders()[0].provider, {
      toolkit: () => ({
        // beta (read) gets a stand-in for "x"...
        ...buildToolkitEntries(
          "sample",
          { alpha: tool("write"), beta: tool("read") },
          clash,
        ),
        // ...and so does this build's beta (write): its stand-in must not replace the first.
        ...buildToolkitEntries(
          "sample",
          { alpha: tool("write"), beta: tool("write") },
          clash,
        ),
      }),
    });
    expect(
      resolveTools(fake.ctx, (plugins) => plugins.sample.toolkit()).map((t) => [
        t.name,
        t.annotations.readOnlyHint,
      ]),
    ).toEqual([["x", true]]);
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
    ).toThrow('tool "read" would be named "__proto__"');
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

  it("normalizes only schema positions identically for function and plugin output", async () => {
    const fake = createTestPluginContext({ sample: { read: { items: {} } } });
    const [definition] = fake.providers.get("sample")?.tools ?? [];
    definition.annotations = { effect: "read" };
    const schema = {
      type: "object",
      properties: { data: { type: "array", items: {} } },
      additionalProperties: {},
      default: { items: {} },
      enum: [{ items: {} }],
      const: { items: {} },
      examples: [{ items: {} }],
    };
    definition.outputSchema = schema as never;
    const local = tool({
      description: "local",
      schema: z.object({}),
      runAs: "app",
      execute: () => ({ items: {} }),
    });
    local.outputSchema = schema;
    const entries = resolveTools(fake.ctx, (plugins) => ({
      ...plugins.sample.toolkit({ runAs: "app" }),
      local,
    }));
    for (const entry of entries) {
      const json = entry.outputSchema?.["~standard"].jsonSchema.output({
        target: "draft-2020-12",
      });
      expect(json).toMatchObject({
        properties: { data: { items: true } },
        additionalProperties: true,
        default: { items: {} },
        enum: [{ items: {} }],
        const: { items: {} },
        examples: [{ items: {} }],
      });
      const result = await entry.run(
        createMockRequest(),
        {},
        new AbortController().signal,
      );
      expect(result.structuredContent).toEqual({ items: {} });
    }
  });

  it("materializes user-run function output before leaving the caller scope", async () => {
    const services = mockServiceContext({
      serviceDatabricksClient: createMockWorkspaceClient(),
      userDatabricksClient: createMockWorkspaceClient(),
    });
    try {
      const fake = createTestPluginContext({});
      const [entry] = resolveTools(fake.ctx, () => ({
        lazy: tool({
          description: "caller",
          schema: z.object({}),
          output: z.object({ user: z.string() }),
          execute: () => ({
            get user() {
              return getCallerContext()?.principal.userId ?? "app";
            },
          }),
        }),
      }));
      const result = await entry.run(
        createMockRequest({ obo: { userId: "alice" } }),
        {},
        new AbortController().signal,
      );
      expect(result.structuredContent).toEqual({ user: "alice" });
      expect(
        Object.getOwnPropertyDescriptor(result.structuredContent, "user")?.get,
      ).toBeUndefined();
    } finally {
      services.restore();
    }
  });

  it("validates the single JSON snapshot shared by text and structured output", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const fake = createTestPluginContext({});
    let reads = 0;
    let serializations = 0;
    const [getter, toJSON, invalid] = resolveTools(fake.ctx, () => ({
      getter: tool({
        description: "getter",
        schema: z.object({}),
        runAs: "app",
        output: z.object({ value: z.number() }),
        execute: () => ({
          get value() {
            return ++reads;
          },
        }),
      }),
      toJSON: tool({
        description: "json",
        schema: z.object({}),
        runAs: "app",
        output: z.object({ value: z.number() }),
        execute: () =>
          ({
            toJSON() {
              serializations++;
              return { value: serializations };
            },
          }) as unknown as { value: number },
      }),
      invalid: tool({
        description: "invalid",
        schema: z.object({}),
        runAs: "app",
        output: z.object({ value: z.number() }),
        execute: () => ({ value: NaN }),
      }),
    }));
    const run = (entry: typeof getter) =>
      entry.run(createMockRequest(), {}, new AbortController().signal);
    expect(await run(getter)).toEqual({
      content: [{ type: "text", text: '{"value":1}' }],
      structuredContent: { value: 1 },
    });
    expect(reads).toBe(1);
    expect(await run(toJSON)).toEqual({
      content: [{ type: "text", text: '{"value":1}' }],
      structuredContent: { value: 1 },
    });
    expect(serializations).toBe(1);
    expect((await run(invalid)).isError).toBe(true);
    expect(error).toHaveBeenCalled();
  });

  it("lets a legacy not-read-only flag win over effect", () => {
    // Never advertised read-only, whatever effect says.
    expect(mapAnnotations({ effect: "read", destructive: true })).toEqual({
      readOnlyHint: false,
      destructiveHint: true,
    });
    expect(mapAnnotations({ effect: "write", destructive: true })).toEqual({
      readOnlyHint: false,
      destructiveHint: true,
    });
    expect(mapAnnotations({ effect: "read", readOnly: false })).toEqual({
      readOnlyHint: false,
      destructiveHint: true,
    });
    expect(mapAnnotations({ readOnly: false })).toEqual({
      readOnlyHint: false,
      destructiveHint: true,
    });
    // An explicit non-destructive legacy write stays non-destructive.
    expect(mapAnnotations({ readOnly: false, destructive: false })).toEqual({
      readOnlyHint: false,
      destructiveHint: false,
    });
    // A destructive effect is not softened by a legacy read-only flag.
    expect(mapAnnotations({ effect: "destructive", readOnly: true })).toEqual({
      readOnlyHint: false,
      destructiveHint: true,
    });
  });

  it("leaves out a read-effect tool flagged destructive or not read-only unless only names it", () => {
    const fake = createTestPluginContext({
      sample: { read: "", flagged: "", writes: "" },
    });
    const [read, flagged, writes] = fake.providers.get("sample")?.tools ?? [];
    read.annotations = { effect: "read" };
    flagged.annotations = { effect: "read", destructive: true };
    writes.annotations = { effect: "read", readOnly: false };
    expect(
      resolveTools(fake.ctx, (plugins) => plugins.sample.toolkit()).map(
        (t) => t.name,
      ),
    ).toEqual(["sample.read"]);
    const named = resolveTools(fake.ctx, (plugins) =>
      plugins.sample.toolkit({ only: ["flagged", "writes"] }),
    );
    expect(named.map((t) => [t.name, t.annotations])).toEqual([
      ["sample.flagged", { readOnlyHint: false, destructiveHint: true }],
      ["sample.writes", { readOnlyHint: false, destructiveHint: true }],
    ]);
  });

  it('refuses a toolkit tool that would be named "__proto__" at startup', () => {
    const fake = createTestPluginContext({ sample: { ["__proto__"]: "" } });
    const [def] = fake.providers.get("sample")?.tools ?? [];
    def.annotations = { effect: "read" };
    for (const options of [
      { prefix: "" },
      { rename: { ["__proto__"]: "__proto__" } },
    ])
      expect(() =>
        resolveTools(fake.ctx, (plugins) => plugins.sample.toolkit(options)),
      ).toThrow(
        'MCP toolkit "sample": tool "__proto__" would be named "__proto__"',
      );
    // A provider toolkit whose record really has the key is refused too.
    const own = createTestPluginContext({ other: { read: "" } });
    const [ownDef] = own.providers.get("other")?.tools ?? [];
    ownDef.annotations = { effect: "read" };
    Object.assign(own.ctx.getToolProviders()[0].provider, {
      toolkit: () =>
        Object.defineProperty({}, "__proto__", {
          value: {
            __toolkitRef: true,
            pluginName: "other",
            localName: "read",
            def: ownDef,
          },
          enumerable: true,
        }),
    });
    expect(() =>
      resolveTools(own.ctx, (plugins) => plugins.other.toolkit()),
    ).toThrow('MCP toolkit "other": tool "read" would be named "__proto__"');
    // The usual prefixed name is an ordinary key and is served.
    expect(
      resolveTools(fake.ctx, (plugins) => plugins.sample.toolkit())[0].name,
    ).toBe("sample.__proto__");
  });

  it('starts when a toolkit only contains an unserved "__proto__" tool', () => {
    const fake = createTestPluginContext({
      sample: { read: "", ["__proto__"]: "" },
    });
    const [read, proto] = fake.providers.get("sample")?.tools ?? [];
    read.annotations = { effect: "read" };
    proto.annotations = { effect: "write" };
    // Not read-only, so a toolkit without `only` would not serve it.
    expect(
      resolveTools(fake.ctx, (plugins) =>
        plugins.sample.toolkit({ prefix: "" }),
      ).map((t) => t.name),
    ).toEqual(["read"]);
    // `only` leaves it out.
    expect(
      resolveTools(fake.ctx, (plugins) =>
        plugins.sample.toolkit({ prefix: "", only: ["read"] }),
      ).map((t) => t.name),
    ).toEqual(["read"]);
    // Selecting it still fails with its name.
    expect(() =>
      resolveTools(fake.ctx, (plugins) =>
        plugins.sample.toolkit({ prefix: "", only: ["__proto__"] }),
      ),
    ).toThrow('tool "__proto__" would be named "__proto__"');
    // The same for a provider's own record that holds an unserved "__proto__" entry.
    Object.assign(fake.ctx.getToolProviders()[0].provider, {
      toolkit: () =>
        Object.defineProperty(
          {
            read: {
              __toolkitRef: true,
              pluginName: "sample",
              localName: "read",
              def: read,
            },
          },
          "__proto__",
          {
            value: {
              __toolkitRef: true,
              pluginName: "sample",
              localName: "__proto__",
              def: proto,
            },
            enumerable: true,
          },
        ),
    });
    expect(
      resolveTools(fake.ctx, (plugins) => plugins.sample.toolkit()).map(
        (t) => t.name,
      ),
    ).toEqual(["read"]);
  });

  it("checks real zod schemas, resolving local $ref", () => {
    const shared = z.object({ id: z.string() }).meta({ id: "McpTestShared" });
    const selfUnion: z.ZodType = z.lazy(() =>
      z.union([z.object({ a: z.string() }), selfUnion]),
    );
    const tree: z.ZodType = z.lazy(() =>
      z.union([
        z.object({ leaf: z.string() }),
        z.object({ kids: z.array(tree) }),
      ]),
    );
    const expr: z.ZodType = z
      .lazy(() => z.union([z.object({ lit: z.number() }), expr]))
      .meta({ id: "McpTestExpr" });
    const cases: [string, z.ZodType, boolean][] = [
      ["object", z.object({ a: z.string() }), true],
      [
        "union of objects",
        z.union([z.object({ a: z.string() }), z.object({ b: z.string() })]),
        true,
      ],
      [
        "discriminated union of objects",
        z.discriminatedUnion("kind", [
          z.object({ kind: z.literal("a") }),
          z.object({ kind: z.literal("b") }),
        ]),
        true,
      ],
      [
        "intersection of objects",
        z.intersection(
          z.object({ a: z.string() }),
          z.object({ b: z.string() }),
        ),
        true,
      ],
      // A branch that refers back to the schema being checked ($ref "#").
      ["recursive z.lazy union", selfUnion, true],
      ["recursive z.lazy tree", tree, true],
      // A root $ref into $defs whose union refers back to itself.
      ["recursive registered union", expr, true],
      // zod emits a registered sub-schema used twice as $ref into $defs.
      ["shared sub-schema", z.object({ left: shared, right: shared }), true],
      [
        "union with a $ref branch",
        z.union([shared, z.object({ b: z.string() })]),
        true,
      ],
      ["string", z.string(), false],
      ["any", z.any(), false],
      [
        "union with a non-object branch",
        z.union([z.object({ a: z.string() }), z.string()]),
        false,
      ],
      [
        "union whose $ref branch is not an object",
        z.union([
          z.string().meta({ id: "McpTestString" }),
          z.object({ b: z.string() }),
        ]),
        false,
      ],
    ];
    const fake = createTestPluginContext({});
    for (const [label, schema, accepted] of cases) {
      const resolve = () =>
        resolveTools(fake.ctx, () => ({
          probe: tool({
            description: label,
            schema,
            runAs: "app",
            execute: () => "ok",
          }),
        }));
      if (accepted) expect(resolve()[0].name, label).toBe("probe");
      else
        expect(resolve, label).toThrow(
          'MCP tool "probe" needs an object input schema',
        );
    }
    // An unresolvable ref is refused too.
    const refs = createTestPluginContext({ sample: { missing: "" } });
    const [missing] = refs.providers.get("sample")?.tools ?? [];
    missing.annotations = { effect: "read" };
    missing.parameters = { $ref: "#/$defs/Missing", $defs: {} } as never;
    expect(() =>
      resolveTools(refs.ctx, (plugins) => plugins.sample.toolkit()),
    ).toThrow('MCP tool "sample.missing" needs an object input schema');
  });

  it("accepts nested unions of objects and type-less schemas with properties only", () => {
    const fake = createTestPluginContext({
      sample: { nested: "", props: "", bare: "", deep: "" },
    });
    const defs = fake.providers.get("sample")?.tools ?? [];
    const object = (key: string) => ({
      type: "object",
      properties: { [key]: { type: "string" } },
    });
    const schemas = [
      { anyOf: [{ oneOf: [object("a"), object("b")] }, object("c")] },
      { properties: { a: { type: "string" } } },
      {},
      { anyOf: [{ allOf: [object("a"), { type: "string" }] }, object("c")] },
    ];
    defs.forEach((def, i) => {
      def.annotations = { effect: "read" };
      def.parameters = schemas[i] as never;
    });
    const serve = (only: string) => () =>
      resolveTools(fake.ctx, (plugins) =>
        plugins.sample.toolkit({ only: [only] }),
      );
    expect(serve("nested")()[0].name).toBe("sample.nested");
    expect(serve("props")()[0].name).toBe("sample.props");
    expect(serve("bare")).toThrow(
      'MCP tool "sample.bare" needs an object input schema',
    );
    expect(serve("deep")).toThrow(
      'MCP tool "sample.deep" needs an object input schema',
    );
    // A tool() built from a nested zod union of objects is served; z.any() is not.
    expect(
      resolveTools(fake.ctx, () => ({
        either: tool({
          description: "either",
          schema: z.union([
            z.union([z.object({ a: z.string() }), z.object({ b: z.string() })]),
            z.object({ c: z.string() }),
          ]),
          runAs: "app",
          execute: () => "ok",
        }),
      }))[0].name,
    ).toBe("either");
    expect(() =>
      resolveTools(fake.ctx, () => ({
        anything: tool({
          description: "anything",
          schema: z.any(),
          runAs: "app",
          execute: () => "ok",
        }),
      })),
    ).toThrow('MCP tool "anything" needs an object input schema');
  });

  it("accepts an allOf of objects and refuses any other allOf at startup", () => {
    const fake = createTestPluginContext({ sample: { both: "", mixed: "" } });
    const [both, mixed] = fake.providers.get("sample")?.tools ?? [];
    const object = (key: string) => ({
      type: "object",
      properties: { [key]: { type: "string" } },
    });
    both.annotations = { effect: "read" };
    both.parameters = { allOf: [object("a"), object("b")] } as never;
    mixed.annotations = { effect: "read" };
    mixed.parameters = { allOf: [object("a"), { type: "string" }] } as never;
    expect(
      resolveTools(fake.ctx, (plugins) =>
        plugins.sample.toolkit({ only: ["both"] }),
      ).map((t) => t.name),
    ).toEqual(["sample.both"]);
    expect(() =>
      resolveTools(fake.ctx, (plugins) =>
        plugins.sample.toolkit({ only: ["mixed"] }),
      ),
    ).toThrow('MCP tool "sample.mixed" needs an object input schema');
    // A tool() whose zod intersection can't merge into one object emits allOf too.
    expect(() =>
      resolveTools(fake.ctx, () => ({
        joined: tool({
          description: "joined",
          schema: z.intersection(z.object({ a: z.string() }), z.string()),
          runAs: "app",
          execute: () => "ok",
        }),
      })),
    ).toThrow('MCP tool "joined" needs an object input schema');
  });

  it("refuses a tools(plugins) result whose prototype was replaced", () => {
    const fake = createTestPluginContext({});
    const hello = tool({
      description: "hello",
      schema: z.object({}),
      runAs: "app",
      execute: () => "hi",
    });
    expect(() =>
      resolveTools(fake.ctx, () => ({ __proto__: hello }) as never),
    ).toThrow("must return a plain object");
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

  it("serves discovered tool() files whose ctx.plugins calls run as the tool's identity", async () => {
    const sp = createMockWorkspaceClient();
    const user = createMockWorkspaceClient();
    const services = mockServiceContext({
      serviceDatabricksClient: sp,
      userDatabricksClient: user,
    });
    const dir = mkdtempSync(join(tmpdir(), "mcp-plugin-files-"));
    // A temp file cannot import this source tree, so the bridge gives it the same tool() module.
    const key = Symbol.for("appkit.mcp.test.tool");
    Object.defineProperty(globalThis, key, {
      value: { tool, z },
      configurable: true,
    });
    try {
      const source = join(dir, "server/mcp/tools");
      const compiled = join(dir, "dist/mcp/tools");
      mkdirSync(source, { recursive: true });
      mkdirSync(compiled, { recursive: true });
      for (const runAs of ["user", "app"]) {
        const code = `const { tool, z } = globalThis[Symbol.for("appkit.mcp.test.tool")];
export default tool({ description: "whoami", schema: z.object({}), runAs: "${runAs}", execute: async (_args, ctx) => (await ctx.plugins.identity.whoami({})).content[0].text });`;
        writeFileSync(join(source, `${runAs}.ts`), code);
        writeFileSync(join(compiled, `${runAs}.mjs`), code);
      }
      const fake = createTestPluginContext({
        identity: {
          whoami: () =>
            getWorkspaceClient() === user
              ? "user"
              : getWorkspaceClient() === sp
                ? "sp"
                : "other",
        },
      });
      const discovered = await loadMcpDir(dir);
      if (!discovered) throw new Error("MCP tools not discovered");
      const tools = resolveTools(fake.ctx, discovered.tools);
      const req = createMockRequest({ obo: true });
      const signal = new AbortController().signal;
      const results = await Promise.all(
        tools.map(async (entry) => [
          entry.name,
          (await entry.run(req, {}, signal)).content[0].text,
        ]),
      );
      expect(Object.fromEntries(results)).toEqual({ user: "user", app: "sp" });
    } finally {
      Reflect.deleteProperty(globalThis, key);
      rmSync(dir, { recursive: true, force: true });
      services.restore();
    }
  });

  it("gives tools(plugins) tools ctx.plugins as their own identity, with the result mcp() serves", async () => {
    const sp = createMockWorkspaceClient();
    const user = createMockWorkspaceClient();
    const services = mockServiceContext({
      serviceDatabricksClient: sp,
      userDatabricksClient: user,
    });
    try {
      const fake = createTestPluginContext({
        identity: {
          whoami: () => (getCallerContext() ? "user" : "sp"),
        },
      });
      const probe = (runAs: "user" | "app") =>
        tool({
          description: "calls identity.whoami",
          schema: z.object({}),
          runAs,
          execute: (_args, ctx) => ctx.plugins.identity.whoami({}),
        });
      const tools = resolveTools(fake.ctx, (plugins) => ({
        ...plugins.identity.toolkit({ only: ["whoami"] }),
        caller: probe("user"),
        app: probe("app"),
      }));
      const req = createMockRequest({ obo: true });
      const signal = new AbortController().signal;
      const run = async (name: string) => {
        const served = tools.find((entry) => entry.name === name);
        if (!served) throw new Error(`no tool ${name}`);
        return served.run(req, {}, signal);
      };
      const direct = await run("identity.whoami");
      const viaCaller = JSON.parse((await run("caller")).content[0].text);
      const viaApp = JSON.parse((await run("app")).content[0].text);
      expect(direct).toEqual({ content: [{ type: "text", text: "user" }] });
      expect(viaCaller).toEqual(direct);
      expect(viaApp).toEqual({ content: [{ type: "text", text: "sp" }] });
    } finally {
      services.restore();
    }
  });

  it("serves a tool error when ctx.plugins names an unregistered plugin", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const fake = createTestPluginContext({ registered: { ping: "pong" } });
    const [entry] = resolveTools(fake.ctx, () => ({
      broken: tool({
        name: "broken",
        description: "unknown plugin",
        schema: z.object({}),
        runAs: "app",
        execute: (_args, ctx) => ctx.plugins.missing,
      }),
    }));
    const result = await entry.run(
      createMockRequest({ obo: true }),
      {},
      new AbortController().signal,
    );
    expect(result).toMatchObject({
      isError: true,
      content: [{ text: 'Tool "broken" failed.' }],
    });
    expect(error.mock.calls.flat().join(" ")).toContain(
      "Tool \"broken\": ctx.plugins referenced plugin 'missing', but it is not registered. Available: registered.",
    );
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

  it("serves a write tool only when only names it, even if the provider's toolkit ignores only", () => {
    const fake = createTestPluginContext({
      sample: { read: "", listed: "", unlisted: "" },
    });
    const provider = fake.ctx.getToolProviders()[0].provider;
    const defs = fake.providers.get("sample")?.tools ?? [];
    for (const [i, effect] of (
      ["read", "write", "destructive"] as const
    ).entries())
      defs[i].annotations = { effect };
    // A custom toolkit() that ignores its options and returns every tool.
    Object.assign(provider, {
      toolkit: () =>
        Object.fromEntries(
          defs.map((def) => [
            `sample.${def.name}`,
            {
              __toolkitRef: true as const,
              pluginName: "sample",
              localName: def.name,
              def,
            },
          ]),
        ),
    });
    expect(
      resolveTools(fake.ctx, (plugins) =>
        plugins.sample.toolkit({ only: ["listed"] }),
      ).map((t) => t.name),
    ).toEqual(["sample.read", "sample.listed"]);
  });

  it("keeps a toolkit's runAs on copies of its entries", () => {
    const fake = createTestPluginContext({ sample: { read: "" } });
    const def = fake.providers.get("sample")?.tools[0];
    if (!def) throw new Error("Missing definition");
    def.annotations = { effect: "read" };
    const tools = resolveTools(fake.ctx, (plugins) =>
      Object.fromEntries(
        Object.entries(plugins.sample.toolkit({ runAs: "app" })).map(
          ([key, entry]) => [key, { ...entry }],
        ),
      ),
    );
    expect(tools.map((t) => [t.name, t.runAs, t.scopes])).toEqual([
      ["sample.read", "app", []],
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
        300_000,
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

  it("keeps a non-read queries() entry behind the write filter", () => {
    const fake = createTestPluginContext({ analytics: {} });
    const provider = fake.ctx.getToolProviders()[0].provider;
    Object.assign(provider, {
      queries: () => ({
        "query.w": {
          __toolkitRef: true,
          pluginName: "analytics",
          localName: "query.w",
          def: { name: "query.w", description: "w", parameters: {} },
          annotations: { effect: "write" },
        },
      }),
    });
    expect(
      resolveTools(fake.ctx, (plugins) => ({
        ...plugins.analytics.queries(),
      })),
    ).toEqual([]);
  });

  it("does not expose queries on providers without it", () => {
    const fake = createTestPluginContext({ reports: { read: "" } });
    resolveTools(fake.ctx, (plugins) => {
      expect(plugins.reports).not.toHaveProperty("queries");
      return {};
    });
  });
});
