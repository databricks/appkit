import { afterEach, describe, expect, test, vi } from "vitest";

import { normalizeHeatmapData } from "../normalize";
import { buildHeatmapOption } from "../options";

afterEach(() => vi.restoreAllMocks());

describe("heatmap axis order", () => {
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

describe("heatmap labels", () => {
  const ctx = (columns: number, rows: number, chartWidth?: number) => ({
    xData: Array.from({ length: columns }, (_, i) => i),
    yAxisData: Array.from({ length: rows }, (_, i) => `r${i}`),
    heatmapData: [[0, 0, 1]] as [number, number, number][],
    yDataMap: {},
    yFields: ["n"],
    colors: ["#eee", "#111"],
    showLegend: true,
    min: 0,
    max: 1,
    showLabels: false,
    autoShowLabels: true,
    chartWidth,
  });
  const shown = (opt: unknown) =>
    (opt as { series: { label: { show: boolean } }[] }).series[0].label.show;

  test("on for a small grid, off for 7 x 24 and for narrow cells", () => {
    expect(shown(buildHeatmapOption(ctx(5, 5)))).toBe(true);
    expect(shown(buildHeatmapOption(ctx(24, 7)))).toBe(false);
    expect(shown(buildHeatmapOption(ctx(10, 5, 280)))).toBe(false);
    expect(
      shown(
        buildHeatmapOption({
          ...ctx(24, 7),
          showLabels: true,
          autoShowLabels: false,
        }),
      ),
    ).toBe(true);
    expect(
      shown(
        buildHeatmapOption({
          ...ctx(5, 5),
          showLabels: false,
          autoShowLabels: false,
        }),
      ),
    ).toBe(false);
  });
});

describe("heatmap color scale", () => {
  const base = {
    xData: ["a", "b"],
    yAxisData: ["r"],
    heatmapData: [[0, 0, 1]] as [number, number, number][],
    yDataMap: {},
    yFields: ["n"],
    colors: ["#eee", "#111"],
    showLegend: true,
    min: 0,
    max: 12000,
    showLabels: false,
  };
  type Opt = {
    grid: { right: number; containLabel: boolean };
    visualMap: { show: boolean; calculable: boolean };
  };

  test("space is reserved for the scale and its labels; no drag handles", () => {
    const opt = buildHeatmapOption(base) as unknown as Opt;
    expect(opt.grid.containLabel).toBe(true);
    // 14 bar + 8 gap + 5 chars x 7 + 16
    expect(opt.grid.right).toBe(73);
    expect(opt.visualMap.calculable).toBe(false);
  });

  test("showLegend={false} hides the scale", () => {
    const opt = buildHeatmapOption({
      ...base,
      showLegend: false,
    }) as unknown as Opt;
    expect(opt.visualMap.show).toBe(false);
    expect(opt.grid.right).toBe(16);
  });
});

describe("colour scale numbers", () => {
  test("the scale prints its largest and smallest value", async () => {
    const { buildHeatmapOption } = await import("../options");
    const option = buildHeatmapOption({
      xData: ["a", "b"],
      yAxisData: ["x"],
      heatmapData: [
        [0, 0, 5],
        [1, 0, 95],
      ],
      min: 5,
      max: 95,
      yDataMap: {},
      yFields: ["v"],
      colors: ["#fff", "#000"],
      showLegend: true,
      showLabels: false,
      valueFormatter: (v) => v + "%",
    }) as unknown as { visualMap: { text: string[]; calculable: boolean } };
    expect(option.visualMap.text).toEqual(["95%", "5%"]);
    expect(option.visualMap.calculable).toBe(false);
  });
});
