import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { QUERY_METADATA_FILE } from "../../../../../shared/src/schemas/query-metadata-bundle";
import { buildToolkitEntries } from "../../../core/agent/build-toolkit";
import { executeFromRegistry } from "../../../core/agent/tools/define-tool";
import { hashSQL } from "../../../type-generator/cache";
import { buildQueryTools } from "../query-tools";

describe("named query tools", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "query-tools-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });
  const write = (name: string, sql: string) =>
    writeFileSync(join(dir, name), sql);

  test("gives a query the outputSchema from its bundle entry, and none without one", async () => {
    write("top.sql", "-- @description Top\nSELECT 1");
    writeFileSync(
      join(dir, QUERY_METADATA_FILE),
      JSON.stringify({
        version: 1,
        queries: {
          top: {
            columns: [
              { name: "id", type: "BIGINT" },
              { name: "tags", type: "ARRAY<STRING>" },
            ],
            sqlHash: hashSQL("-- @description Top\nSELECT 1"),
          },
        },
      }),
    );
    const registry = buildQueryTools(dir, undefined, vi.fn());
    expect(registry["query.top"].outputSchema).toEqual({
      type: "object",
      properties: {
        rows: {
          type: "array",
          items: {
            type: "object",
            properties: {
              id: { type: ["number", "string", "null"] },
              tags: {},
            },
          },
        },
        rowCount: { type: "integer" },
        truncated: { type: "boolean" },
        note: { type: "string" },
      },
      required: ["rows", "rowCount"],
    });

    rmSync(join(dir, QUERY_METADATA_FILE));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const bare = buildQueryTools(dir, undefined, vi.fn());
    expect(bare["query.top"].outputSchema).toBeUndefined();
    expect(warn.mock.calls.flat().join(" ")).toContain(QUERY_METADATA_FILE);
  });

  test("a bundle entry without a fingerprint gives no outputSchema", () => {
    write("top.sql", "-- @description Top\nSELECT 1");
    writeFileSync(
      join(dir, QUERY_METADATA_FILE),
      JSON.stringify({
        version: 1,
        queries: {
          top: { columns: [{ name: "id", type: "BIGINT" }] },
        },
      }),
    );
    const registry = buildQueryTools(dir, undefined, vi.fn());
    expect(registry["query.top"].outputSchema).toBeUndefined();
  });

  test("changed SQL makes the metadata stale: no outputSchema and one warning", () => {
    write("top.sql", "-- @description Top\nSELECT 2");
    writeFileSync(
      join(dir, QUERY_METADATA_FILE),
      JSON.stringify({
        version: 1,
        queries: {
          top: {
            columns: [{ name: "id", type: "BIGINT" }],
            sqlHash: hashSQL("-- @description Top\nSELECT 1"),
          },
        },
      }),
    );
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const registry = buildQueryTools(dir, undefined, vi.fn());
    expect(registry["query.top"].outputSchema).toBeUndefined();
    const stale = warn.mock.calls.flat().join(" ").match(/stale/g);
    expect(stale).toHaveLength(1);
    expect(warn.mock.calls.flat().join(" ")).toContain("Rerun type generation");
  });

  test("an invalid bundle warns and gives no outputSchema", () => {
    write("top.sql", "-- @description Top\nSELECT 1");
    writeFileSync(
      join(dir, QUERY_METADATA_FILE),
      '{"version": 9, "queries": {}}',
    );
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const registry = buildQueryTools(dir, undefined, vi.fn());
    expect(registry["query.top"].outputSchema).toBeUndefined();
    expect(warn).toHaveBeenCalled();
  });

  test("parses descriptions, required schemas, and SQL markers", async () => {
    write(
      "top.sql",
      `-- @description Find sales
-- @description in a region
-- @param region STRING The region
-- @param count INT Minimum count
-- @param big BIGINT Big number
-- @param small SMALLINT
-- @param tiny TINYINT
-- @param amount DECIMAL Total
-- @param numeric NUMERIC
-- @param rate FLOAT
-- @param ratio DOUBLE
-- @param active BOOLEAN Active only
-- @param day DATE A day
-- @param at TIMESTAMP An instant
-- @param local TIMESTAMP_NTZ Local instant
-- @param data BINARY Hex data
-- @param sample STRING = example words
-- @param unused STRING ignored
SELECT :region, :count, :big, :small, :tiny, :amount, :numeric, :rate, :ratio, :active, :day, :at, :local, :data, :sample, :plain, :workspaceId /* :hidden */`,
    );
    const run = vi.fn().mockResolvedValue([{ a: 1 }]);
    const registry = buildQueryTools(dir, undefined, run);
    const entry = buildToolkitEntries("analytics", registry, { prefix: "" })[
      "query.top"
    ];
    expect(entry).toMatchObject({
      pluginName: "analytics",
      localName: "query.top",
      def: { description: "Find sales in a region" },
      annotations: { effect: "read" },
    });
    const schema = entry.def.parameters as any;
    expect(schema.required).toEqual([
      "region",
      "count",
      "big",
      "small",
      "tiny",
      "amount",
      "numeric",
      "rate",
      "ratio",
      "active",
      "day",
      "at",
      "local",
      "data",
      "sample",
      "plain",
    ]);
    expect(schema.properties).toMatchObject({
      region: { type: "string", description: "The region" },
      count: { type: "integer" },
      amount: { type: "number" },
      active: { type: "boolean" },
      day: { type: "string", format: "date" },
      at: { type: "string", pattern: expect.any(String) },
      data: { type: "string", description: "Hex data Hex-encoded string." },
      sample: { type: "string" },
      plain: { type: "string" },
    });
    expect(schema.properties.sample.description).toBeUndefined();
    const args = {
      region: "US",
      count: 3,
      big: 4,
      small: 5,
      tiny: 6,
      amount: 1.5,
      numeric: 2.5,
      rate: 0.5,
      ratio: 0.25,
      active: true,
      day: "2024-01-01",
      at: "2024-01-01T00:00:00Z",
      local: "2024-01-01T00:00:00",
      data: "00ff",
      sample: "x",
      plain: "y",
    };
    expect(await executeFromRegistry(registry, "query.top", args)).toEqual({
      rows: [{ a: 1 }],
      rowCount: 1,
    });
    expect(run).toHaveBeenCalledWith(
      "top",
      expect.objectContaining({
        region: { __sql_type: "STRING", value: "US" },
        count: { __sql_type: "INT", value: "3" },
        big: { __sql_type: "BIGINT", value: "4" },
        amount: { __sql_type: "NUMERIC", value: "1.5" },
        rate: { __sql_type: "DOUBLE", value: "0.5" },
        active: { __sql_type: "BOOLEAN", value: "true" },
        data: { __sql_type: "STRING", value: "00FF" },
      }),
      undefined,
      expect.objectContaining({ isAsUser: false }),
    );
    expect(await executeFromRegistry(registry, "query.top", {})).toMatch(
      /Invalid arguments/i,
    );
    expect(run).toHaveBeenCalledTimes(1);
  });

  test("returns correctable errors for invalid marker values without running the query", async () => {
    write(
      "values.sql",
      `-- @description Input values
-- @param at TIMESTAMP An instant
-- @param local TIMESTAMP_NTZ A local instant
-- @param bytes BINARY
-- @param count INT
-- @param big BIGINT
SELECT :at, :local, :bytes, :count, :big`,
    );
    const run = vi.fn().mockResolvedValue([]);
    const registry = buildQueryTools(dir, undefined, run);
    const entry = buildToolkitEntries("analytics", registry, { prefix: "" })[
      "query.values"
    ];
    const schema = entry.def.parameters as any;
    expect(schema.properties.bytes.description).toBe("Hex-encoded string.");
    const timestampPattern = new RegExp(schema.properties.at.pattern);
    expect(timestampPattern.test("2024-01-01T12:00")).toBe(false);
    expect(timestampPattern.test("2024-01-01T12:00:00.123456789+01:00")).toBe(
      true,
    );
    const valid = {
      at: "2024-01-01T12:00:00Z",
      local: "2024-01-01T12:00:00",
      bytes: "00ff",
      count: 1,
      big: 2,
    };
    for (const [field, value] of [
      ["at", "2024-01-01T12:00"],
      ["local", "2024-01-01T12:00"],
      ["bytes", "not hex"],
      ["count", 2147483648],
      ["big", Number.MAX_SAFE_INTEGER + 1],
    ] as const) {
      expect(
        await executeFromRegistry(registry, "query.values", {
          ...valid,
          [field]: value,
        }),
      ).toMatch(new RegExp(`^Invalid arguments for query\\.values: ${field}:`));
    }
    expect(
      await executeFromRegistry(registry, "query.values", {
        ...valid,
        bytes: "not hex",
      }),
    ).toBe(
      "Invalid arguments for query.values: bytes: sql.binary() expects Uint8Array, ArrayBuffer, or hex string, got invalid hex: not hex",
    );
    expect(
      await executeFromRegistry(registry, "query.values", {
        ...valid,
        count: 2147483648,
      }),
    ).toContain(
      "Invalid arguments for query.values: count: sql.int() value 2147483648 is outside INT (32-bit signed) range",
    );
    expect(run).not.toHaveBeenCalled();
    run.mockRejectedValueOnce(new Error("warehouse unavailable"));
    await expect(
      executeFromRegistry(registry, "query.values", valid),
    ).rejects.toThrow("warehouse unavailable");
  });

  test("selects OBO, warns for missing descriptions and skips unsafe SQL", () => {
    write("a.sql", "SELECT 1");
    write("a.obo.sql", "SELECT 2");
    write("bad.sql", "DELETE FROM t");
    write("invalid.name.sql", "SELECT 3");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const registry = buildQueryTools(dir, undefined, vi.fn());
    expect(Object.keys(registry)).toEqual(["query.a"]);
    expect(registry["query.a"].description).toBe(
      'Run the "a" analytics query.',
    );
    expect(registry["query.a"].annotations).toEqual({
      effect: "read",
      requiresUserContext: true,
    });
    expect(warn.mock.calls.flat().join(" ")).toContain("no @description");
    expect(warn.mock.calls.flat().join(" ")).toContain(
      "Both a.obo.sql and a.sql",
    );
    expect(warn.mock.calls.flat().join(" ")).toContain("Skipping query bad");
    expect(() => buildQueryTools(dir, { only: ["bad"] }, vi.fn())).toThrow();
    expect(() => buildQueryTools(dir, { only: ["missing"] }, vi.fn())).toThrow(
      /missing/,
    );
    expect(Object.keys(buildQueryTools(dir, { only: [] }, vi.fn()))).toEqual(
      [],
    );
  });

  test("fails closed for parameter names Zod cannot preserve", () => {
    write("unsupported.sql", "SELECT :__proto__");
    expect(Object.keys(buildQueryTools(dir, undefined, vi.fn()))).toEqual([]);
    expect(() =>
      buildQueryTools(dir, { only: ["unsupported"] }, vi.fn()),
    ).toThrow(/__proto__/);
  });

  test("caps rows and explains truncation", async () => {
    write("many.sql", "-- @description Lots of rows\nSELECT 1");
    const rows = Array.from({ length: 101 }, (_, n) => ({ n }));
    const registry = buildQueryTools(
      dir,
      undefined,
      vi.fn().mockResolvedValue(rows),
    );
    expect(await executeFromRegistry(registry, "query.many", {})).toEqual({
      rows: rows.slice(0, 100),
      rowCount: 101,
      truncated: true,
      note: "Showing the first 100 of 101 rows; narrow the query with its parameters to see the rest.",
    });
  });
});
