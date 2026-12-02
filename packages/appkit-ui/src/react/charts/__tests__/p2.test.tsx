import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";

import { BarChart } from "../bar";
import { normalizeChartData } from "../normalize";
import { buildCartesianOption, buildHorizontalBarOption } from "../options";
import { chartOption, installEChartsEnv } from "./helpers/echarts-env";

beforeAll(() => installEChartsEnv());
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const stackCtx = {
  xData: ["Alpha"],
  yDataMap: { a: [30], b: [20] },
  yFields: ["a", "b"],
  colors: ["#111", "#222"],
  showLegend: true,
};
const items = [
  {
    marker: "",
    seriesName: "A",
    seriesIndex: 0,
    value: 30,
    axisValueLabel: "Alpha",
  },
  {
    marker: "",
    seriesName: "B",
    seriesIndex: 1,
    value: 20,
    axisValueLabel: "Alpha",
  },
];
type WithTooltip = { tooltip: { formatter: (p: unknown) => string } };

describe("bar P2 (BAR-P2)", () => {
  test("missing and empty categories get distinct labels", () => {
    const norm = normalizeChartData(
      [
        { cat: null, v: 1 },
        { cat: "", v: 2 },
        { cat: "A", v: 3 },
      ],
      "cat",
      "v",
    );
    expect(norm.xData).toEqual(["(null)", "(empty)", "A"]);
  });

  test("a stacked bar tooltip totals only the stacked series", () => {
    const combo = buildCartesianOption({
      ...stackCtx,
      seriesConfig: { b: { type: "line", axis: "right" } },
      chartType: "bar",
      isTimeSeries: false,
      stacked: true,
      smooth: false,
      showSymbol: false,
      symbolSize: 8,
    }) as unknown as WithTooltip;
    const text = combo.tooltip.formatter(items);
    expect(text).toContain("B: 20");
    expect(text).toContain("Total: 30");
  });

  test("a stacked bar tooltip ends with the total", () => {
    const vertical = buildCartesianOption({
      ...stackCtx,
      chartType: "bar",
      isTimeSeries: false,
      stacked: true,
      smooth: false,
      showSymbol: false,
      symbolSize: 8,
    }) as unknown as WithTooltip;
    const text = vertical.tooltip.formatter(items);
    expect(text).toContain("Total: 50");
    // Top band (B) first.
    expect(text.indexOf("B: 20")).toBeLessThan(text.indexOf("A: 30"));

    const horizontal = buildHorizontalBarOption(
      stackCtx,
      true,
    ) as unknown as WithTooltip;
    expect(horizontal.tooltip.formatter(items)).toContain("Total: 50");
  });

  test("changing orientation after mount leaves no stale layout (C5)", async () => {
    const rows = [
      { cat: "A", v: 1 },
      { cat: "B", v: 2 },
    ];
    const { container, rerender } = render(
      <BarChart data={rows} xKey="cat" yKey="v" orientation="vertical" />,
    );
    await waitFor(() => expect(chartOption(container)).toBeDefined());
    rerender(
      <BarChart data={rows} xKey="cat" yKey="v" orientation="horizontal" />,
    );
    const fresh = render(
      <BarChart data={rows} xKey="cat" yKey="v" orientation="horizontal" />,
    );
    await waitFor(() => {
      const a = chartOption<{ grid: unknown[] }>(container);
      const b = chartOption<{ grid: unknown[] }>(fresh.container);
      expect(b).toBeDefined();
      expect(a?.grid).toEqual(b?.grid);
    });
  });
});

describe("line P2 (LINE-P2)", () => {
  test("a row with an unparseable date is left out and the rest is sorted", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const norm = normalizeChartData(
      [
        { day: "2026-01-03", v: 3 },
        { day: "TBD", v: 9 },
        { day: "2026-01-01", v: 1 },
        { day: "2026-01-02", v: 2 },
      ],
      "day",
      "v",
    );
    expect(norm.xAxisType).toBe("time");
    expect(norm.yDataMap.v).toEqual([1, 2, 3]);
    expect(norm.rowIndex).toEqual([2, 3, 0]);
    expect(warn).toHaveBeenCalled();
  });
});

describe("area P2 (AREA-P2)", () => {
  const areaCtx = {
    ...stackCtx,
    chartType: "area" as const,
    isTimeSeries: false,
    smooth: false,
    showSymbol: false,
    symbolSize: 8,
  };
  type AreaOpt = WithTooltip & { series: { areaStyle: { opacity: number } }[] };

  test("a stacked area tooltip lists the top band first and the total", () => {
    const opt = buildCartesianOption({
      ...areaCtx,
      stacked: true,
    }) as unknown as AreaOpt;
    const text = opt.tooltip.formatter(items);
    expect(text.indexOf("B: 20")).toBeLessThan(text.indexOf("A: 30"));
    expect(text).toContain("Total: 50");
  });

  test("unstacked overlapping fills are faint", () => {
    const opt = buildCartesianOption({
      ...areaCtx,
      stacked: false,
    }) as unknown as AreaOpt;
    expect(opt.series[0].areaStyle.opacity).toBe(0.12);
  });

  test("a stack that mixes signs warns", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { AreaChart } = await import("../area");
    render(
      <AreaChart
        data={[
          { m: "Jan", a: 10, b: -5 },
          { m: "Feb", a: 12, b: 4 },
        ]}
        xKey="m"
        yKey={["a", "b"]}
        stacked
      />,
    );
    expect(
      warn.mock.calls.some(([m]) => String(m).includes("bands cross")),
    ).toBe(true);
  });
});

describe("scatter P2 (SCATTER-P2)", () => {
  test("symbolSize below 2 is drawn at 2 with a warning", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { ScatterChart } = await import("../scatter");
    const { container } = render(
      <ScatterChart
        data={[
          { x: 1, y: 2 },
          { x: 2, y: 3 },
        ]}
        xKey="x"
        yKey="y"
        symbolSize={0}
      />,
    );
    await waitFor(() => {
      const o = chartOption<{ series: { symbolSize: number }[] }>(container);
      expect(o?.series[0].symbolSize).toBe(2);
    });
    expect(warn).toHaveBeenCalled();
  });

  test("numeric-string x is numeric even with a date column in the rows", () => {
    const norm = normalizeChartData(
      [
        { x: "30", y: 1, day: "2026-01-01" },
        { x: "5", y: 4, day: "2026-01-02" },
      ],
      "x",
      "y",
      undefined,
      { xType: "value" },
    );
    expect(norm.xData).toEqual([5, 30]);
  });
});
