import { Type, tableFromArrays } from "apache-arrow";
import { describe, expect, test } from "vitest";

import { ARROW_TYPE_IDS } from "@/js/arrow/lazy-arrow";

import { normalizeChartData, normalizeHeatmapData } from "../normalize";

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
