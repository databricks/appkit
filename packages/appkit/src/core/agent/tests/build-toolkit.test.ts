import type { ToolProvider } from "shared";
import { describe, expect, test, vi } from "vitest";
import { z } from "zod";

import { buildToolkitEntries, keepEveryToolkitTool } from "../build-toolkit";
import { resolveToolkitFromProvider } from "../toolkit-resolver";
import { defineTool, type ToolRegistry } from "../tools/define-tool";
import { isToolkitEntry } from "../types";

const registry: ToolRegistry = {
  query: defineTool({
    description: "Run a query",
    schema: z.object({ sql: z.string() }),
    execute: () => "ok",
  }),
  history: defineTool({
    description: "Get query history",
    schema: z.object({}),
    execute: () => [],
  }),
};

describe("buildToolkitEntries", () => {
  test("produces ToolkitEntry per registry item with default dotted prefix", () => {
    const entries = buildToolkitEntries("analytics", registry);
    expect(Object.keys(entries).sort()).toEqual([
      "analytics.history",
      "analytics.query",
    ]);
    for (const entry of Object.values(entries)) {
      expect(isToolkitEntry(entry)).toBe(true);
      expect(entry.pluginName).toBe("analytics");
    }
  });

  test("respects prefix option (empty drops the namespace)", () => {
    const entries = buildToolkitEntries("analytics", registry, { prefix: "" });
    expect(Object.keys(entries).sort()).toEqual(["history", "query"]);
  });

  test("respects custom prefix", () => {
    const entries = buildToolkitEntries("analytics", registry, {
      prefix: "db.",
    });
    expect(Object.keys(entries).sort()).toEqual(["db.history", "db.query"]);
  });

  test("only filter keeps the listed local names", () => {
    const entries = buildToolkitEntries("analytics", registry, {
      only: ["query"],
    });
    expect(Object.keys(entries)).toEqual(["analytics.query"]);
  });

  test("except filter drops the listed local names", () => {
    const entries = buildToolkitEntries("analytics", registry, {
      except: ["history"],
    });
    expect(Object.keys(entries)).toEqual(["analytics.query"]);
  });

  test("rename remaps specific local names (overrides the prefix key)", () => {
    const entries = buildToolkitEntries("analytics", registry, {
      rename: { query: "sql" },
    });
    expect(Object.keys(entries).sort()).toEqual(["analytics.history", "sql"]);
  });

  test("outside mcp, two tools renamed to the same key: the last one wins with a warning", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const entries = buildToolkitEntries("analytics", registry, {
      rename: { query: "run", history: "run" },
    });
    expect(Object.keys(entries)).toEqual(["run"]);
    expect(entries["run"].localName).toBe("history");
    expect(warn.mock.calls.flat().join(" ")).toContain(
      'tools "query" and "history" both map to "run"',
    );

    // Same behaviour for the provider fallback path.
    const resolved = resolveToolkitFromProvider(
      "third",
      {
        getAgentTools: () => [
          { name: "a", description: "a", parameters: {} },
          { name: "b", description: "b", parameters: {} },
        ],
        executeAgentTool: async () => "",
      } as unknown as ToolProvider,
      { rename: { a: "b" }, prefix: "" },
    );
    expect(Object.keys(resolved)).toEqual(["b"]);
    expect(resolved["b"].localName).toBe("b");
  });

  test("keepEveryToolkitTool keeps clashing tools and maps each back to its exact key", () => {
    // A key may contain any character, NUL included, and must come back unchanged.
    const key = "report\u0000draft";
    const { result, keyOf } = keepEveryToolkitTool(() =>
      buildToolkitEntries("analytics", registry, {
        rename: { query: key, history: key },
      }),
    );
    expect(
      Object.entries(result).map(([recordKey, entry]) => [
        keyOf(recordKey, entry),
        entry.localName,
      ]),
    ).toEqual([
      [key, "query"],
      [key, "history"],
    ]);
    const proto = keepEveryToolkitTool(() =>
      buildToolkitEntries("analytics", registry, {
        rename: { query: "__proto__" },
      }),
    );
    expect(
      Object.entries(proto.result).map(([recordKey, entry]) =>
        proto.keyOf(recordKey, entry),
      ),
    ).toEqual(["__proto__", "analytics.history"]);
  });

  test("outside mcp, a rename to __proto__ skips the tool with a warning and leaves the prototype alone", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const entries = buildToolkitEntries("analytics", registry, {
      rename: { query: "__proto__" },
    });
    expect(Object.keys(entries)).toEqual(["analytics.history"]);
    expect(Object.getPrototypeOf(entries)).toBe(Object.prototype);
    expect(warn.mock.calls.flat().join(" ")).toContain(
      'tool "query" can\'t be named "__proto__"',
    );

    // Same behaviour for the provider fallback path.
    const resolved = resolveToolkitFromProvider(
      "third",
      {
        getAgentTools: () => [{ name: "a", description: "a", parameters: {} }],
        executeAgentTool: async () => "",
      } as unknown as ToolProvider,
      { rename: { a: "__proto__" } },
    );
    expect(Object.keys(resolved)).toEqual([]);
  });

  test("exposes the original plugin+local name so dispatch can route", () => {
    const entries = buildToolkitEntries("analytics", registry, {
      prefix: "db.",
    });
    const qEntry = entries["db.query"];
    expect(qEntry.pluginName).toBe("analytics");
    expect(qEntry.localName).toBe("query");
    expect(qEntry.def.name).toBe("db.query");
  });

  test("propagates autoInheritable from the source registry", () => {
    const mixed: ToolRegistry = {
      readIt: defineTool({
        description: "safe read",
        schema: z.object({}),
        autoInheritable: true,
        execute: () => "ok",
      }),
      writeIt: defineTool({
        description: "unsafe write",
        schema: z.object({}),
        autoInheritable: false,
        execute: () => "ok",
      }),
      unmarked: defineTool({
        description: "default: not auto-inheritable",
        schema: z.object({}),
        execute: () => "ok",
      }),
    };
    const entries = buildToolkitEntries("p", mixed);
    expect(entries["p.readIt"].autoInheritable).toBe(true);
    expect(entries["p.writeIt"].autoInheritable).toBe(false);
    expect(entries["p.unmarked"].autoInheritable).toBeUndefined();
  });
});
