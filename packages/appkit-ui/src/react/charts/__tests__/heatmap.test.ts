import { afterEach, describe, expect, test, vi } from "vitest";

import { normalizeHeatmapData } from "../normalize";

afterEach(() => vi.restoreAllMocks());

describe("heatmap axis order (C21)", () => {
  test("weekdays and hours are put in order, other text keeps row order", () => {
    const rows = [
      { day: "Wed", hour: 14, n: 1 },
      { day: "Mon", hour: 9, n: 2 },
      { day: "Sun", hour: 2, n: 3 },
      { day: "Tue", hour: 9, n: 4 },
    ];
    const norm = normalizeHeatmapData(rows, "hour", "day", "n");
    expect(norm.xData).toEqual([2, 9, 14]);
    expect(norm.yAxisData).toEqual(["Mon", "Tue", "Wed", "Sun"]);

    const regions = normalizeHeatmapData(
      [
        { region: "West", q: "Q1", n: 1 },
        { region: "East", q: "Q1", n: 1 },
      ],
      "q",
      "region",
      "n",
    );
    expect(regions.yAxisData).toEqual(["West", "East"]);
  });

  test("xOrder and yOrder override the order", () => {
    const norm = normalizeHeatmapData(
      [
        { a: "low", b: "x", n: 1 },
        { a: "high", b: "x", n: 1 },
        { a: "mid", b: "x", n: 1 },
      ],
      "a",
      "b",
      "n",
      { xOrder: ["low", "mid", "high"] },
    );
    expect(norm.xData).toEqual(["low", "mid", "high"]);
  });

  test("repeated cells are summed with a warning", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const norm = normalizeHeatmapData(
      [
        { d: "Mon", h: 1, n: 2 },
        { d: "Mon", h: 1, n: 3 },
      ],
      "h",
      "d",
      "n",
    );
    expect(norm.heatmapData).toEqual([[0, 0, 5]]);
    expect(norm.max).toBe(5);
    expect(warn).toHaveBeenCalled();
  });
});
