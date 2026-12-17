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
import { createToolPlugins, type ToolPluginsCaller } from "../tool-plugins";
import {
  defineTool,
  executeFromRegistry,
  toolsFromRegistry,
} from "../tools/define-tool";
import { toOutputJSONSchema, toToolJSONSchema } from "../tools/json-schema";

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
  fake.ctx.registerToolProvider(
    "demo",
    provider as unknown as Parameters<PluginContext["registerToolProvider"]>[1],
  );
  fake.ctx.registerPlugin("plain", {} as BasePlugin);
  return fake.ctx;
}

const app: ToolPluginsCaller = {
  label: "t",
  writes: false,
  runAs: "app",
  run: (fn) => fn(),
};

function plugins(caller: ToolPluginsCaller = app) {
  return createToolPlugins(
    setup(),
    createMockRequest({ obo: true }),
    new AbortController().signal,
    caller,
  );
}

describe("ctx.plugins (createToolPlugins)", () => {
  test("a tool without an output schema returns text only", async () => {
    expect(await plugins().demo["items.read"]({ id: "1" })).toEqual({
      content: [{ type: "text", text: "item 1" }],
    });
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
      'Tool "t": ctx.plugins.demo has no tool "items.nope". Tools: items.read, items.get, items.list, items.fail, items.delete, whoami, query.top.',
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
