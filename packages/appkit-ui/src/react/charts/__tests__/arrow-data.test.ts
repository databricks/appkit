import {
  DateDay,
  Float64,
  makeVector,
  Table,
  Type,
  tableFromArrays,
  vectorFromArray,
} from "apache-arrow";
import { describe, expect, test } from "vitest";

import { ARROW_TYPE_IDS } from "@/js/arrow/lazy-arrow";

import {
  NULL_X_LABEL,
  normalizeChartData,
  normalizeHeatmapData,
} from "../normalize";

// This file never calls ArrowClient.processArrowBuffer, like an app that
// builds its own Table and passes it as `data`.
describe("Arrow Table as data (X1)", () => {
  test("category rows normalize without prior Arrow initialization", () => {
    const table = tableFromArrays({
      region: ["east", "west"],
      revenue: Float64Array.from([1, 2]),
    });
    const n = normalizeChartData(table, "region", "revenue");
    expect(n.chartType).toBe("categorical");
    expect(n.xData).toEqual(["east", "west"]);
    expect(n.yDataMap.revenue).toEqual([1, 2]);
  });

  test("auto-detection works on an Arrow Table", () => {
    const table = tableFromArrays({
      region: ["east", "west"],
      revenue: Float64Array.from([1, 2]),
    });
    const n = normalizeChartData(table);
    expect(n.xField).toBe("region");
    expect(n.yFields).toEqual(["revenue"]);
  });

  test("heatmap still works", () => {
    const table = tableFromArrays({
      x: ["a", "b"],
      y: ["r", "r"],
      v: Float64Array.from([1, 2]),
    });
    expect(normalizeHeatmapData(table, "x", "y", "v").heatmapData).toHaveLength(
      2,
    );
  });

  test("the fixed type ids match apache-arrow", () => {
    for (const [name, id] of Object.entries(ARROW_TYPE_IDS)) {
      expect(Type[name as keyof typeof Type], name).toBe(id);
    }
  });
});

describe("one detection path for Arrow and JSON (C28)", () => {
  const cases: Record<string, unknown[]>[] = [
    { region: ["east", "west"], revenue: [1, 2] },
    { period: ["Q1", "Q2"], revenue: [1, 2] },
    { day: ["2026-01-01", "2026-01-02"], revenue: [1, 2] },
    {
      created_at: ["2026-01-01", "2026-01-02"],
      day: ["2026-02-01", "2026-02-02"],
      revenue: [1, 2],
    },
    { user_id: ["a", "b"], label: ["x", "y"], revenue: [1, 2] },
  ];

  test.each(cases.map((c) => [Object.keys(c).join(","), c]))(
    "%s detects the same fields",
    (_name, columns) => {
      const cols = columns as Record<string, unknown[]>;
      const table = tableFromArrays(
        Object.fromEntries(
          Object.entries(cols).map(([k, v]) => [
            k,
            typeof v[0] === "number" ? Float64Array.from(v as number[]) : v,
          ]),
        ) as Parameters<typeof tableFromArrays>[0],
      );
      const rows = cols[Object.keys(cols)[0]].map((_, i) =>
        Object.fromEntries(Object.entries(cols).map(([k, v]) => [k, v[i]])),
      );
      const fromArrow = normalizeChartData(table);
      const fromJson = normalizeChartData(rows);
      expect(fromArrow.xField).toBe(fromJson.xField);
      expect(fromArrow.yFields).toEqual(fromJson.yFields);
      expect(fromArrow.chartType).toBe(fromJson.chartType);
    },
  );

  test("a text column named period is not a date in Arrow either", () => {
    const table = tableFromArrays({
      period: ["Q1", "Q2"],
      revenue: Float64Array.from([1, 2]),
    });
    expect(normalizeChartData(table).chartType).toBe("categorical");
  });
});

describe("Arrow x columns: DATE days and null labels", () => {
  test("a DATE x column is a date-only time axis at local midnight", () => {
    const table = new Table({
      day: makeVector({
        type: new DateDay(),
        data: new Int32Array([20454, 20455]),
      }),
      revenue: vectorFromArray([1, 2], new Float64()),
    });
    const n = normalizeChartData(table, "day", "revenue");
    expect(n.chartType).toBe("timeseries");
    expect(n.xDateOnly).toBe(true);
    expect(n.xData).toEqual([
      new Date(2026, 0, 1).getTime(),
      new Date(2026, 0, 2).getTime(),
    ]);
  });

  test("a null x is labelled (null), not 0", () => {
    const table = tableFromArrays({
      region: ["east", null],
      revenue: Float64Array.from([1, 2]),
    });
    const n = normalizeChartData(table, "region", "revenue");
    expect(n.xData).toContain(NULL_X_LABEL);
    expect(n.xData).not.toContain(0);
  });
});
