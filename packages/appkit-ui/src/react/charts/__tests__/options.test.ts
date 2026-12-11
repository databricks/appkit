import { describe, expect, test, vi } from "vitest";

import { FALLBACK_UI_TOKENS } from "../constants";
import {
  applySelectionEmphasis,
  buildCartesianOption,
  buildHeatmapOption,
  buildHorizontalBarOption,
  buildPieOption,
  buildRadarOption,
  type HeatmapContext,
  mergeChartOptions,
  type OptionBuilderContext,
} from "../options";

interface EChartsOption {
  title?: { text?: string };
  legend?: unknown;
  tooltip?: {
    formatter?: (params: { data: [number, number, number] }) => string;
    backgroundColor?: string;
    borderColor?: string;
    textStyle?: { color: string };
  };
  xAxis: {
    type: string;
    data?: unknown[];
    axisLabel?: {
      color?: string;
      formatter?: (value: string | number) => string;
    };
  };
  yAxis: {
    type: string;
    data?: unknown[];
    axisLabel?: {
      color?: string;
      formatter?: (value: string | number) => string;
    };
  };
  series: Array<{
    type: string;
    data: unknown[];
    smooth?: boolean;
    showSymbol?: boolean;
    symbol?: string;
    symbolSize?: number;
    triggerLineEvent?: boolean;
    areaStyle?: { opacity: number };
    stack?: string;
    itemStyle?: { borderRadius?: number[] };
    color?: string;
    label?: {
      show: boolean;
      position: string;
      formatter?: (params: { data: [number, number, number] }) => string;
    };
    tooltip?: { valueFormatter?: (value: unknown) => string };
    radius?: string | string[];
    minAngle?: number;
  }>;
  radar?: {
    indicator: Array<{ name: string; max: number }>;
  };
  visualMap?: {
    min: number;
    max: number;
    formatter?: (value: number) => string;
    text?: string[];
    inRange: { color: string[] };
  };
}

interface RadarOption {
  series: Array<{
    type: string;
    data: Array<{
      value: number[];
      areaStyle?: { opacity: number };
      tooltip?: { valueFormatter: (value: unknown) => string };
    }>;
  }>;
}

/** Cast result to EChartsOption for testing */
function asOption(result: Record<string, unknown>): EChartsOption {
  return result as unknown as EChartsOption;
}

/** Cast result to RadarOption for testing */
function asRadarOption(result: Record<string, unknown>): RadarOption {
  return result as unknown as RadarOption;
}

// Distinct UI tokens so theming assertions are unambiguous
const TEST_UI = {
  axisLabel: "#a11111",
  axisTitle: "#b22222",
  grid: "#c33333",
  tooltipBg: "#d44444",
};

// Base context used across tests
const createBaseContext = (
  overrides: Partial<OptionBuilderContext> = {},
): OptionBuilderContext => ({
  xData: ["A", "B", "C"],
  yDataMap: { value: [10, 20, 30] },
  yFields: ["value"],
  colors: ["#ff0000", "#00ff00", "#0000ff"],
  title: "Test Chart",
  showLegend: true,
  ui: TEST_UI,
  ...overrides,
});

describe("buildCartesianOption", () => {
  describe("bar chart", () => {
    test("creates basic bar chart option", () => {
      const ctx = createBaseContext();
      const opt = asOption(
        buildCartesianOption({
          ...ctx,
          chartType: "bar",
          isTimeSeries: false,
          stacked: false,
          smooth: false,
          showSymbol: false,
          symbolSize: 8,
        }),
      );

      expect(opt.series[0].type).toBe("bar");
      expect(opt.xAxis.type).toBe("category");
      expect(opt.xAxis.data).toEqual(["A", "B", "C"]);
      expect(opt.yAxis.type).toBe("value");
    });

    test("formats value-axis ticks and series tooltips without replacing defaults", () => {
      const valueFormatter = vi.fn(
        (value: string | number, field: string) => `${field}: ${value}`,
      );
      const ctx = createBaseContext({ valueFormatter });
      const opt = asOption(
        buildCartesianOption({
          ...ctx,
          chartType: "bar",
          isTimeSeries: false,
          stacked: false,
          smooth: false,
          showSymbol: false,
          symbolSize: 8,
        }),
      );

      expect(opt.yAxis.axisLabel?.formatter?.(1234)).toBe("value: 1234");
      expect(opt.series[0].tooltip?.valueFormatter?.(["Jan", 1234])).toBe(
        "value: 1234",
      );
      expect(opt.tooltip?.backgroundColor).toBe(TEST_UI.tooltipBg);
      expect(opt.yAxis.axisLabel).toMatchObject({ color: TEST_UI.axisLabel });
    });

    test("applies border radius to bars", () => {
      const ctx = createBaseContext();
      const opt = asOption(
        buildCartesianOption({
          ...ctx,
          chartType: "bar",
          isTimeSeries: false,
          stacked: false,
          smooth: false,
          showSymbol: false,
          symbolSize: 8,
        }),
      );

      expect(opt.series[0].itemStyle?.borderRadius).toEqual([4, 4, 0, 0]);
    });

    test("includes title when provided", () => {
      const ctx = createBaseContext({ title: "My Chart" });
      const opt = asOption(
        buildCartesianOption({
          ...ctx,
          chartType: "bar",
          isTimeSeries: false,
          stacked: false,
          smooth: false,
          showSymbol: false,
          symbolSize: 8,
        }),
      );

      expect(opt.title?.text).toBe("My Chart");
    });

    test("stacks vertical bar charts when stacked", () => {
      const ctx = createBaseContext({
        yFields: ["a", "b"],
        yDataMap: { a: [1, 2], b: [3, 4] },
      });
      const opt = asOption(
        buildCartesianOption({
          ...ctx,
          chartType: "bar",
          isTimeSeries: false,
          stacked: true,
          smooth: false,
          showSymbol: false,
          symbolSize: 8,
        }),
      );

      expect(opt.series[0].stack).toBe("total");
      expect(opt.series[1].stack).toBe("total");
    });
  });

  describe("line chart", () => {
    test("creates line chart with smooth curves", () => {
      const ctx = createBaseContext();
      const opt = asOption(
        buildCartesianOption({
          ...ctx,
          chartType: "line",
          isTimeSeries: false,
          stacked: false,
          smooth: true,
          showSymbol: true,
          symbolSize: 8,
        }),
      );

      expect(opt.series[0].type).toBe("line");
      expect(opt.series[0].smooth).toBe(true);
      expect(opt.series[0].showSymbol).toBe(true);
    });

    test("creates line chart without smooth curves", () => {
      const ctx = createBaseContext();
      const opt = asOption(
        buildCartesianOption({
          ...ctx,
          chartType: "line",
          isTimeSeries: false,
          stacked: false,
          smooth: false,
          showSymbol: false,
          symbolSize: 8,
        }),
      );

      expect(opt.series[0].smooth).toBe(false);
      expect(opt.series[0].showSymbol).toBe(false);
    });

    test("applies symbolSize to line series (not just scatter)", () => {
      const ctx = createBaseContext();
      const opt = asOption(
        buildCartesianOption({
          ...ctx,
          chartType: "line",
          isTimeSeries: false,
          stacked: false,
          smooth: true,
          showSymbol: true,
          symbolSize: 14,
        }),
      );

      expect(opt.series[0].symbolSize).toBe(14);
    });

    test("sets triggerLineEvent only when interactive", () => {
      const ctx = createBaseContext();
      const base = {
        ...ctx,
        chartType: "line" as const,
        isTimeSeries: false,
        stacked: false,
        smooth: true,
        showSymbol: true,
        symbolSize: 8,
      };

      // Non-interactive line: no triggerLineEvent.
      expect(
        asOption(buildCartesianOption(base)).series[0].triggerLineEvent,
      ).toBeUndefined();

      // Interactive line: whole stroke is clickable.
      expect(
        asOption(buildCartesianOption({ ...base, interactive: true })).series[0]
          .triggerLineEvent,
      ).toBe(true);
    });

    test("does not set triggerLineEvent on a bar series even when interactive", () => {
      const ctx = createBaseContext();
      const opt = asOption(
        buildCartesianOption({
          ...ctx,
          chartType: "bar",
          isTimeSeries: false,
          stacked: false,
          smooth: false,
          showSymbol: false,
          symbolSize: 8,
          interactive: true,
        }),
      );

      expect(opt.series[0].triggerLineEvent).toBeUndefined();
    });
  });

  describe("area chart", () => {
    test("creates area chart with areaStyle", () => {
      const ctx = createBaseContext();
      const opt = asOption(
        buildCartesianOption({
          ...ctx,
          chartType: "area",
          isTimeSeries: false,
          stacked: false,
          smooth: true,
          showSymbol: false,
          symbolSize: 8,
        }),
      );

      // Area chart uses line type with areaStyle
      expect(opt.series[0].type).toBe("line");
      expect(opt.series[0].areaStyle).toBeDefined();
      expect(opt.series[0].areaStyle?.opacity).toBe(0.3);
    });

    test("stacks area charts when stacked=true", () => {
      const ctx = createBaseContext({
        yFields: ["value1", "value2"],
        yDataMap: { value1: [10, 20], value2: [30, 40] },
      });
      const opt = asOption(
        buildCartesianOption({
          ...ctx,
          chartType: "area",
          isTimeSeries: false,
          stacked: true,
          smooth: true,
          showSymbol: false,
          symbolSize: 8,
        }),
      );

      expect(opt.series[0].stack).toBe("total");
      expect(opt.series[1].stack).toBe("total");
    });
  });

  describe("scatter chart", () => {
    test("creates scatter chart with circle symbols", () => {
      const ctx = createBaseContext();
      const opt = asOption(
        buildCartesianOption({
          ...ctx,
          chartType: "scatter",
          isTimeSeries: false,
          stacked: false,
          smooth: false,
          showSymbol: false,
          symbolSize: 8,
        }),
      );

      expect(opt.series[0].type).toBe("scatter");
      expect(opt.series[0].symbol).toBe("circle");
      expect(opt.series[0].symbolSize).toBe(8);
    });

    test("applies custom symbolSize", () => {
      const ctx = createBaseContext();
      const opt = asOption(
        buildCartesianOption({
          ...ctx,
          chartType: "scatter",
          isTimeSeries: false,
          stacked: false,
          smooth: false,
          showSymbol: false,
          symbolSize: 15,
        }),
      );

      expect(opt.series[0].symbolSize).toBe(15);
    });
  });

  describe("time-series", () => {
    test("uses time axis for time-series data", () => {
      const ctx = createBaseContext({
        xData: [1704067200000, 1704153600000, 1704240000000],
      });
      const opt = asOption(
        buildCartesianOption({
          ...ctx,
          chartType: "line",
          isTimeSeries: true,
          stacked: false,
          smooth: true,
          showSymbol: false,
          symbolSize: 8,
        }),
      );

      expect(opt.xAxis.type).toBe("time");
      expect(opt.xAxis.data).toBeUndefined();
    });

    test("formats time-series data as [timestamp, value] pairs", () => {
      const timestamps = [1704067200000, 1704153600000];
      const ctx = createBaseContext({
        xData: timestamps,
        yDataMap: { value: [100, 200] },
      });
      const opt = asOption(
        buildCartesianOption({
          ...ctx,
          chartType: "line",
          isTimeSeries: true,
          stacked: false,
          smooth: true,
          showSymbol: false,
          symbolSize: 8,
        }),
      );

      // Time series data should be [timestamp, value] pairs
      expect(opt.series[0].data[0]).toEqual([timestamps[0], 100]);
      expect(opt.series[0].data[1]).toEqual([timestamps[1], 200]);
    });
  });

  describe("multiple series", () => {
    test("shows legend for multiple series", () => {
      const ctx = createBaseContext({
        yFields: ["sales", "profit"],
        yDataMap: { sales: [100, 200], profit: [20, 50] },
      });
      const opt = asOption(
        buildCartesianOption({
          ...ctx,
          chartType: "bar",
          isTimeSeries: false,
          stacked: false,
          smooth: false,
          showSymbol: false,
          symbolSize: 8,
        }),
      );

      expect(opt.legend).toBeDefined();
      expect(opt.series).toHaveLength(2);
    });

    test("assigns different colors to each series", () => {
      const ctx = createBaseContext({
        yFields: ["a", "b", "c"],
        yDataMap: { a: [1], b: [2], c: [3] },
        colors: ["#red", "#green", "#blue"],
      });
      const opt = asOption(
        buildCartesianOption({
          ...ctx,
          chartType: "bar",
          isTimeSeries: false,
          stacked: false,
          smooth: false,
          showSymbol: false,
          symbolSize: 8,
        }),
      );

      expect(opt.series[0].color).toBe("#red");
      expect(opt.series[1].color).toBe("#green");
      expect(opt.series[2].color).toBe("#blue");
    });

    test("hides legend for single series even when showLegend=true", () => {
      const ctx = createBaseContext({ showLegend: true });
      const opt = asOption(
        buildCartesianOption({
          ...ctx,
          chartType: "bar",
          isTimeSeries: false,
          stacked: false,
          smooth: false,
          showSymbol: false,
          symbolSize: 8,
        }),
      );

      expect(opt.legend).toBeUndefined();
    });
  });

  describe("axis labels", () => {
    test("rotates x-axis labels when more than 10 items", () => {
      const ctx = createBaseContext({
        xData: Array.from({ length: 15 }, (_, i) => `Item${i}`),
        yDataMap: { value: Array(15).fill(10) },
      });
      const opt = buildCartesianOption({
        ...ctx,
        chartType: "bar",
        isTimeSeries: false,
        stacked: false,
        smooth: false,
        showSymbol: false,
        symbolSize: 8,
      });

      expect(
        (opt.xAxis as { axisLabel: { rotate: number } }).axisLabel.rotate,
      ).toBe(45);
    });

    test("does not rotate x-axis labels when 10 or fewer items", () => {
      const ctx = createBaseContext({
        xData: Array.from({ length: 10 }, (_, i) => `Item${i}`),
        yDataMap: { value: Array(10).fill(10) },
      });
      const opt = buildCartesianOption({
        ...ctx,
        chartType: "bar",
        isTimeSeries: false,
        stacked: false,
        smooth: false,
        showSymbol: false,
        symbolSize: 8,
      });

      expect(
        (opt.xAxis as { axisLabel: { rotate: number } }).axisLabel.rotate,
      ).toBe(0);
    });
  });
});

describe("buildHorizontalBarOption", () => {
  test("swaps x and y axes", () => {
    const ctx = createBaseContext();
    const opt = asOption(buildHorizontalBarOption(ctx, false));

    expect(opt.yAxis.type).toBe("category");
    expect(opt.yAxis.data).toEqual(["A", "B", "C"]);
    expect(opt.xAxis.type).toBe("value");
  });

  test("supports stacking", () => {
    const ctx = createBaseContext({
      yFields: ["a", "b"],
      yDataMap: { a: [1, 2], b: [3, 4] },
    });
    const opt = asOption(buildHorizontalBarOption(ctx, true));

    expect(opt.series[0].stack).toBe("total");
    expect(opt.series[1].stack).toBe("total");
  });

  test("applies horizontal border radius [0, 4, 4, 0]", () => {
    const ctx = createBaseContext();
    const opt = asOption(buildHorizontalBarOption(ctx, false));

    // Horizontal bars have radius on the right side
    expect(opt.series[0].itemStyle?.borderRadius).toEqual([0, 4, 4, 0]);
  });

  test("hides legend for single series", () => {
    const ctx = createBaseContext({ showLegend: true });
    const opt = asOption(buildHorizontalBarOption(ctx, false));

    expect(opt.legend).toBeUndefined();
  });

  test("shows legend for multiple series", () => {
    const ctx = createBaseContext({
      showLegend: true,
      yFields: ["a", "b"],
      yDataMap: { a: [1, 2], b: [3, 4] },
    });
    const opt = asOption(buildHorizontalBarOption(ctx, false));

    expect(opt.legend).toBeDefined();
  });

  test("formats the horizontal value axis", () => {
    const ctx = createBaseContext({
      valueFormatter: (value, field) => `${field}: ${value}`,
    });
    const opt = asOption(buildHorizontalBarOption(ctx, false));

    expect(opt.xAxis.axisLabel?.formatter?.(42)).toBe("value: 42");
    expect(opt.series[0].tooltip?.valueFormatter?.(42)).toBe("value: 42");
  });
});

describe("buildPieOption", () => {
  test("creates pie chart with correct data format", () => {
    const ctx = createBaseContext();
    const opt = asOption(buildPieOption(ctx, "pie", 0, true, "outside"));

    expect(opt.series[0].type).toBe("pie");
    expect(opt.series[0].data).toHaveLength(3);
    // Pie data format is { name, value } without itemStyle colors, plus the
    // x position a click resolves to.
    expect(opt.series[0].data[0]).toEqual({
      name: "A",
      value: 10,
      sourceIndex: 0,
    });
  });

  test("creates pie chart with string radius when innerRadius=0", () => {
    const ctx = createBaseContext();
    const opt = asOption(buildPieOption(ctx, "pie", 0, true, "outside"));

    // When not a donut (innerRadius=0), radius is just "70%"
    expect(opt.series[0].radius).toBe("70%");
  });

  test("creates donut chart with inner radius", () => {
    const ctx = createBaseContext();
    const opt = asOption(buildPieOption(ctx, "donut", 50, true, "inside"));

    // Donut has array radius [innerRadius%, "70%"]
    expect(opt.series[0].radius).toEqual(["50%", "70%"]);
  });

  test("draws tiny slices at their true size and leaves zero slices out", () => {
    const ctx = createBaseContext({
      yDataMap: { value: [99.6, 0.4, 0] },
      xData: ["Large", "Tiny", "Zero"],
    });
    const opt = asOption(buildPieOption(ctx, "donut", 50, true, "outside"));

    expect(opt.series[0].minAngle).toBeUndefined();
    expect(opt.series[0].data).toHaveLength(2);
  });

  test("uses default inner radius for donut type", () => {
    const ctx = createBaseContext();
    const opt = asOption(
      buildPieOption(ctx, "donut", undefined, true, "inside"),
    );

    // Donut type without innerRadius uses 40% default
    expect(opt.series[0].radius).toEqual(["40%", "70%"]);
  });

  test("shows labels when showLabels=true", () => {
    const ctx = createBaseContext();
    const opt = asOption(buildPieOption(ctx, "pie", 0, true, "outside"));

    expect(opt.series[0].label?.show).toBe(true);
    expect(opt.series[0].label?.position).toBe("outside");
  });

  test("hides labels when showLabels=false", () => {
    const ctx = createBaseContext();
    const opt = asOption(buildPieOption(ctx, "pie", 0, false, "outside"));

    expect(opt.series[0].label?.show).toBe(false);
  });

  test("supports different label positions", () => {
    const ctx = createBaseContext();

    const outside = asOption(buildPieOption(ctx, "pie", 0, true, "outside"));
    expect(outside.series[0].label?.position).toBe("outside");

    const inside = asOption(buildPieOption(ctx, "pie", 0, true, "inside"));
    expect(inside.series[0].label?.position).toBe("inside");

    const center = asOption(buildPieOption(ctx, "pie", 0, true, "center"));
    expect(center.series[0].label?.position).toBe("center");
  });

  test("only as many slices are labelled as fit down the chart", () => {
    const n = 60;
    const ctx = createBaseContext({
      xData: Array.from({ length: n }, (_, i) => `Cat ${i + 1}`),
      // Every slice is over 1% of the total, so only the cap applies.
      yDataMap: { value: Array.from({ length: n }, (_, i) => i + 100) },
      yFields: ["value"],
      chartHeight: 300,
    });
    const opt = asOption(buildPieOption(ctx, "pie", 0, true, "outside"));
    const data = opt.series[0].data as Array<{
      name: string;
      label?: { show?: boolean };
    }>;
    const labelled = data.filter((d) => d.label?.show !== false);
    // Two columns (left and right) of 18 px label rows, less the padding.
    expect(labelled).toHaveLength(2 * Math.floor((300 - 40) / 18));
    // The largest slices keep their labels.
    expect(labelled.map((d) => d.name)).toContain("Cat 60");
    expect(labelled.map((d) => d.name)).not.toContain("Cat 1");

    const inside = asOption(buildPieOption(ctx, "pie", 0, true, "inside"));
    const insideData = inside.series[0].data as Array<{
      label?: { show?: boolean };
    }>;
    // Inside labels are not capped.
    expect(insideData.every((d) => d.label?.show !== false)).toBe(true);
  });

  test("slices under 1% of the total are not labelled", () => {
    const ctx = createBaseContext({
      xData: ["Big", "Mid", "Tiny1", "Tiny2"],
      yDataMap: { value: [1_000_000, 200_000, 12, 5] },
      yFields: ["value"],
      chartHeight: 300,
    });
    const opt = asOption(buildPieOption(ctx, "pie", 0, true, "outside"));
    const data = opt.series[0].data as Array<{
      name: string;
      label?: { show?: boolean };
    }>;
    expect(
      data.filter((d) => d.label?.show !== false).map((d) => d.name),
    ).toEqual(["Big", "Mid"]);
  });

  test("a few slices all keep their labels", () => {
    const ctx = createBaseContext({ chartHeight: 300 });
    const opt = asOption(buildPieOption(ctx, "pie", 0, true, "outside"));
    const data = opt.series[0].data as Array<{ label?: unknown }>;
    expect(data.every((d) => d.label === undefined)).toBe(true);
  });

  test("a center label is readable over a pie and in a donut's hole", () => {
    const ctx = createBaseContext();
    const pie = asOption(buildPieOption(ctx, "pie", 0, true, "center"));
    expect(pie.series[0].label).toMatchObject({
      color: "#fff",
      textBorderWidth: 2,
    });
    const donut = asOption(buildPieOption(ctx, "donut", 50, true, "center"));
    expect(donut.series[0].label).toMatchObject({
      color: (ctx.ui ?? FALLBACK_UI_TOKENS).axisTitle,
      textBorderWidth: 0,
    });
  });

  test("formats tooltip values and preserves tooltip theming", () => {
    const ctx = createBaseContext({
      valueFormatter: (value, field) => `${field}: $${value}`,
    });
    const opt = asOption(buildPieOption(ctx, "pie", 0, true, "outside"));
    const formatter = opt.tooltip?.formatter as unknown as (params: {
      name: string;
      value: number;
      percent: number;
    }) => string;

    expect(formatter({ name: "A", value: 10, percent: 25 })).toBe(
      "A: value: $10 (25%)",
    );
    expect(opt.tooltip?.backgroundColor).toBe(TEST_UI.tooltipBg);
  });
});

describe("buildRadarOption", () => {
  test("creates radar chart with indicators", () => {
    const ctx = createBaseContext();
    const opt = asOption(buildRadarOption(ctx, true));

    expect(opt.radar).toBeDefined();
    expect(opt.radar?.indicator).toHaveLength(3);
    expect(opt.radar?.indicator[0].name).toBe("A");
  });

  test("calculates max value for indicators", () => {
    const ctx = createBaseContext({
      yDataMap: { value: [10, 50, 30] },
    });
    const opt = asOption(buildRadarOption(ctx, true));

    // One scale: the largest value rounded up to a nice number.
    expect(opt.radar?.indicator.map((i) => i.max)).toEqual([50, 50, 50]);
  });

  test("gives each spoke its own rim when metric scales differ", () => {
    const ctx = createBaseContext({
      xData: ["revenue", "nps", "uptime"],
      yDataMap: { value: [5400, 72, 0.99] },
    });
    const opt = asOption(buildRadarOption(ctx, true));

    expect(opt.radar?.indicator.map((i) => i.max)).toEqual([6000, 80, 1]);
  });

  test("shows area fill when showArea=true", () => {
    const ctx = createBaseContext();
    const opt = asRadarOption(buildRadarOption(ctx, true));

    expect(opt.series[0].data[0].areaStyle).toBeDefined();
    expect(opt.series[0].data[0].areaStyle?.opacity).toBe(0.3);
  });

  test("hides area fill when showArea=false", () => {
    const ctx = createBaseContext();
    const opt = asRadarOption(buildRadarOption(ctx, false));

    expect(opt.series[0].data[0].areaStyle).toBeUndefined();
  });

  test("creates radar series with correct structure", () => {
    const ctx = createBaseContext();
    const opt = asRadarOption(buildRadarOption(ctx, true));

    expect(opt.series[0].type).toBe("radar");
    expect(opt.series[0].data[0].value).toEqual([10, 20, 30]);
  });

  test("formats radar tooltip values with the matching series field", () => {
    const ctx = createBaseContext({
      valueFormatter: (value, field) => `${field}: ${value}`,
    });
    const opt = asRadarOption(buildRadarOption(ctx, true));

    expect(opt.series[0].data[0].tooltip?.valueFormatter(10)).toBe("value: 10");
  });
});

describe("buildHeatmapOption", () => {
  const createHeatmapContext = (): HeatmapContext => ({
    xData: ["9AM", "10AM", "11AM"],
    yDataMap: {},
    yFields: ["value"],
    colors: ["#ebedf0", "#9be9a8", "#40c463", "#30a14e", "#216e39"],
    title: "Activity Heatmap",
    showLegend: false,
    ui: TEST_UI,
    // Heatmap-specific
    yAxisData: ["Mon", "Tue", "Wed"],
    heatmapData: [
      [0, 0, 10],
      [1, 0, 20],
      [2, 0, 30],
      [0, 1, 15],
      [1, 1, 25],
      [2, 1, 35],
    ],
    min: 10,
    max: 35,
    showLabels: false,
  });

  test("labels on a translucent ramp use the theme text color with a halo", () => {
    const label = (colors: string[]) =>
      (
        buildHeatmapOption({ ...createHeatmapContext(), colors }).series as {
          label: { color?: string; textBorderWidth?: number };
        }[]
      )[0].label;
    expect(label(["#ffffff00", "#cc0000cc"])).toMatchObject({
      color: TEST_UI.axisTitle,
      textBorderWidth: 2,
    });
    expect(label(["transparent", "#0066cc"]).color).toBe(TEST_UI.axisTitle);
    expect(label(["#f7fbff", "#08306b"]).color).toBeUndefined();
  });

  test("the color scale fits a short chart", () => {
    const scaleHeight = (chartHeight?: number) =>
      (
        buildHeatmapOption({
          ...createHeatmapContext(),
          title: undefined,
          chartHeight,
        }).visualMap as { itemHeight?: number }
      ).itemHeight;
    expect(scaleHeight(undefined)).toBeUndefined();
    expect(scaleHeight(400)).toBe(140);
    // 140 px: 140 - 12 top - 8 bottom - 2 × 24 for the end labels.
    expect(scaleHeight(140)).toBe(72);
    expect(scaleHeight(60)).toBe(20);
  });

  test("creates heatmap with category axes", () => {
    const ctx = createHeatmapContext();
    const opt = asOption(buildHeatmapOption(ctx));

    expect(opt.xAxis.type).toBe("category");
    expect(opt.xAxis.data).toEqual(["9AM", "10AM", "11AM"]);
    expect(opt.yAxis.type).toBe("category");
    expect(opt.yAxis.data).toEqual(["Mon", "Tue", "Wed"]);
  });

  test("creates visualMap with min/max range", () => {
    const ctx = createHeatmapContext();
    const opt = asOption(buildHeatmapOption(ctx));

    expect(opt.visualMap).toBeDefined();
    expect(opt.visualMap?.min).toBe(10);
    expect(opt.visualMap?.max).toBe(35);
  });

  test("uses provided colors for gradient", () => {
    const ctx = createHeatmapContext();
    const opt = asOption(buildHeatmapOption(ctx));

    expect(opt.visualMap?.inRange.color).toEqual(ctx.colors);
  });

  test("shows labels on cells when showLabels=true", () => {
    const ctx = { ...createHeatmapContext(), showLabels: true };
    const opt = asOption(buildHeatmapOption(ctx));

    expect(opt.series[0].label?.show).toBe(true);
  });

  test("hides labels when showLabels=false", () => {
    const ctx = { ...createHeatmapContext(), showLabels: false };
    const opt = asOption(buildHeatmapOption(ctx));

    expect(opt.series[0].label?.show).toBe(false);
  });

  test("uses heatmapData for series data", () => {
    const ctx = createHeatmapContext();
    const opt = asOption(buildHeatmapOption(ctx));

    expect(opt.series[0].data).toEqual(ctx.heatmapData);
  });

  test("tooltip formatter renders labels and values", () => {
    const ctx = createHeatmapContext();
    const opt = asOption(buildHeatmapOption(ctx));

    const output = opt.tooltip?.formatter?.({ data: [1, 2, 25] });
    expect(output).toBe("10AM, Wed: 25");
  });

  test("tooltip formatter escapes HTML in category values (XSS)", () => {
    const ctx = {
      ...createHeatmapContext(),
      xData: ["<img src=x onerror=alert(1)>", "10AM"],
      yAxisData: ["<script>alert(2)</script>", "Tue"],
    };
    const opt = asOption(buildHeatmapOption(ctx));

    const output = opt.tooltip?.formatter?.({ data: [0, 0, 10] });
    expect(output).not.toContain("<");
    expect(output).not.toContain(">");
    expect(output).toBe(
      "&lt;img src=x onerror=alert(1)&gt;, &lt;script&gt;alert(2)&lt;/script&gt;: 10",
    );
  });

  test("formats tooltips, labels, and the visual scale", () => {
    const ctx = {
      ...createHeatmapContext(),
      showLabels: true,
      valueFormatter: (value: string | number, field: string) =>
        `${field}: ${value}%`,
    };
    const opt = asOption(buildHeatmapOption(ctx));

    expect(opt.tooltip?.formatter?.({ data: [1, 2, 25] })).toBe(
      "10AM, Wed: value: 25%",
    );
    expect(opt.series[0].label?.formatter?.({ data: [1, 2, 25] })).toBe(
      "value: 25%",
    );
    // The scale's end labels are formatted; the hover indicator has no label.
    expect(opt.visualMap?.text).toEqual(
      expect.arrayContaining([expect.stringMatching(/^value: /)]),
    );
    expect(opt.visualMap?.formatter?.(25)).toBe("");
  });
});

describe("axis & UI theming", () => {
  type AxisShape = {
    axisLabel: { color?: string; rotate?: number; width?: number };
    axisLine: { lineStyle: { color: string } };
    axisTick: { lineStyle: { color: string } };
    splitLine: { lineStyle: { color: string } };
    nameTextStyle?: { color: string };
  };
  type TextStyled = { textStyle: { color: string } };

  test("applies ui tokens to cartesian axes, title, and legend", () => {
    const ctx = createBaseContext({
      yFields: ["a", "b"],
      yDataMap: { a: [1, 2], b: [3, 4] },
    });
    const opt = buildCartesianOption({
      ...ctx,
      chartType: "bar",
      isTimeSeries: false,
      stacked: false,
      smooth: false,
      showSymbol: false,
      symbolSize: 8,
    });

    const xAxis = opt.xAxis as AxisShape;
    const yAxis = opt.yAxis as AxisShape;
    expect(xAxis.axisLabel.color).toBe(TEST_UI.axisLabel);
    expect(xAxis.axisLine.lineStyle.color).toBe(TEST_UI.grid);
    expect(yAxis.axisLabel.color).toBe(TEST_UI.axisLabel);
    expect(yAxis.splitLine.lineStyle.color).toBe(TEST_UI.grid);
    expect((opt.title as TextStyled).textStyle.color).toBe(TEST_UI.axisTitle);
    expect((opt.legend as TextStyled).textStyle.color).toBe(TEST_UI.axisTitle);
  });

  test("preserves x-axis formatter/rotate while setting label color", () => {
    const ctx = createBaseContext({
      xData: Array.from({ length: 15 }, (_, i) => `Item${i}`),
      yDataMap: { value: Array(15).fill(10) },
    });
    const opt = buildCartesianOption({
      ...ctx,
      chartType: "bar",
      isTimeSeries: false,
      stacked: false,
      smooth: false,
      showSymbol: false,
      symbolSize: 8,
    });

    const xAxis = opt.xAxis as AxisShape;
    expect(xAxis.axisLabel.color).toBe(TEST_UI.axisLabel);
    expect(xAxis.axisLabel.rotate).toBe(45);
  });

  test("applies ui tokens to horizontal bar axes (preserving label width)", () => {
    const ctx = createBaseContext();
    const opt = buildHorizontalBarOption(ctx, false);

    const xAxis = opt.xAxis as AxisShape;
    const yAxis = opt.yAxis as AxisShape;
    expect(yAxis.axisLabel.color).toBe(TEST_UI.axisLabel);
    expect(yAxis.axisLabel.width).toBe(100);
    expect(xAxis.axisLine.lineStyle.color).toBe(TEST_UI.grid);
  });

  test("applies ui tokens to heatmap axes and visualMap", () => {
    const ctx: HeatmapContext = {
      ...createBaseContext({ showLegend: false }),
      yAxisData: ["Mon", "Tue"],
      heatmapData: [
        [0, 0, 10],
        [1, 0, 20],
      ],
      min: 10,
      max: 20,
      showLabels: false,
    };
    const opt = buildHeatmapOption(ctx);

    expect((opt.xAxis as AxisShape).axisLabel.color).toBe(TEST_UI.axisLabel);
    expect((opt.yAxis as AxisShape).axisLabel.color).toBe(TEST_UI.axisLabel);
    expect((opt.visualMap as TextStyled).textStyle.color).toBe(
      TEST_UI.axisTitle,
    );
  });

  test("applies ui tokens to pie legend", () => {
    const ctx = createBaseContext({ showLegend: true });
    const opt = buildPieOption(ctx, "pie", 0, true, "outside");
    expect((opt.legend as TextStyled).textStyle.color).toBe(TEST_UI.axisTitle);
  });

  test("applies ui tokens to radar", () => {
    const ctx = createBaseContext();
    const opt = buildRadarOption(ctx, true);
    const radar = opt.radar as {
      axisName: { color: string };
      axisLine: { lineStyle: { color: string } };
      splitLine: { lineStyle: { color: string } };
    };
    expect(radar.axisName.color).toBe(TEST_UI.axisTitle);
    expect(radar.splitLine.lineStyle.color).toBe(TEST_UI.grid);
  });

  test("applies ui tokens to radar legend (multi-series)", () => {
    const ctx = createBaseContext({
      yFields: ["a", "b"],
      yDataMap: { a: [1, 2, 3], b: [4, 5, 6] },
      showLegend: true,
    });
    const opt = buildRadarOption(ctx, true);
    expect((opt.legend as TextStyled).textStyle.color).toBe(TEST_UI.axisTitle);
  });

  test("applies axis-label color on scatter x-axis", () => {
    const ctx = createBaseContext();
    const opt = buildCartesianOption({
      ...ctx,
      chartType: "scatter",
      isTimeSeries: false,
      stacked: false,
      smooth: false,
      showSymbol: false,
      symbolSize: 8,
    });
    expect((opt.xAxis as AxisShape).axisLabel.color).toBe(TEST_UI.axisLabel);
  });

  test("applies axis-label color on time-series x-axis", () => {
    const ctx = createBaseContext();
    const opt = buildCartesianOption({
      ...ctx,
      chartType: "line",
      isTimeSeries: true,
      stacked: false,
      smooth: false,
      showSymbol: false,
      symbolSize: 8,
    });
    expect((opt.xAxis as AxisShape).axisLabel.color).toBe(TEST_UI.axisLabel);
  });

  test("falls back to default UI tokens when ui is omitted", () => {
    const ctx = createBaseContext({ ui: undefined });
    const opt = buildCartesianOption({
      ...ctx,
      chartType: "bar",
      isTimeSeries: false,
      stacked: false,
      smooth: false,
      showSymbol: false,
      symbolSize: 8,
    });

    expect((opt.xAxis as AxisShape).axisLabel.color).toBe(
      FALLBACK_UI_TOKENS.axisLabel,
    );
    expect((opt.yAxis as AxisShape).splitLine.lineStyle.color).toBe(
      FALLBACK_UI_TOKENS.grid,
    );
    expect((opt.title as TextStyled).textStyle.color).toBe(
      FALLBACK_UI_TOKENS.axisTitle,
    );
    expect((opt.tooltip as { backgroundColor: string }).backgroundColor).toBe(
      FALLBACK_UI_TOKENS.tooltipBg,
    );
  });
});

describe("tooltip theming", () => {
  test("themes cartesian tooltip (background, border, text)", () => {
    const ctx = createBaseContext();
    const opt = asOption(
      buildCartesianOption({
        ...ctx,
        chartType: "bar",
        isTimeSeries: false,
        stacked: false,
        smooth: false,
        showSymbol: false,
        symbolSize: 8,
      }),
    );

    expect(opt.tooltip?.backgroundColor).toBe(TEST_UI.tooltipBg);
    expect(opt.tooltip?.borderColor).toBe(TEST_UI.grid);
    expect(opt.tooltip?.textStyle?.color).toBe(TEST_UI.axisTitle);
  });

  test("themes horizontal bar tooltip while keeping axisPointer", () => {
    const ctx = createBaseContext();
    const opt = asOption(buildHorizontalBarOption(ctx, false));

    expect(opt.tooltip?.backgroundColor).toBe(TEST_UI.tooltipBg);
    expect(
      (opt.tooltip as { axisPointer?: { type: string } }).axisPointer?.type,
    ).toBe("shadow");
  });

  test("themes pie tooltip while keeping the formatter", () => {
    const ctx = createBaseContext();
    const opt = asOption(buildPieOption(ctx, "pie", 0, true, "outside"));

    expect(opt.tooltip?.backgroundColor).toBe(TEST_UI.tooltipBg);
    expect(opt.tooltip?.borderColor).toBe(TEST_UI.grid);
    expect((opt.tooltip as { formatter?: string }).formatter).toBe(
      "{b}: {c} ({d}%)",
    );
  });

  test("themes radar tooltip", () => {
    const ctx = createBaseContext();
    const opt = asOption(buildRadarOption(ctx, true));

    expect(opt.tooltip?.backgroundColor).toBe(TEST_UI.tooltipBg);
    expect(opt.tooltip?.textStyle?.color).toBe(TEST_UI.axisTitle);
  });

  test("themes heatmap tooltip while keeping the escaping formatter", () => {
    const ctx: HeatmapContext = {
      ...createBaseContext({ showLegend: false }),
      yAxisData: ["Mon", "Tue"],
      heatmapData: [
        [0, 0, 10],
        [1, 0, 20],
      ],
      min: 10,
      max: 20,
      showLabels: false,
    };
    const opt = asOption(buildHeatmapOption(ctx));

    expect(opt.tooltip?.backgroundColor).toBe(TEST_UI.tooltipBg);
    expect(opt.tooltip?.borderColor).toBe(TEST_UI.grid);
    // Formatter still runs (and still escapes) on top of the themed tooltip.
    expect(opt.tooltip?.formatter?.({ data: [0, 0, 10] })).toBe("A, Mon: 10");
  });
});

// ============================================================================
// applySelectionEmphasis — the cross-filter highlight transform
// ============================================================================

describe("applySelectionEmphasis", () => {
  // Minimal helpers to read opacity off a transformed datum, tolerating both the
  // object form ({ value, itemStyle }) and the wrapped-primitive form.
  const opacityOf = (datum: unknown): number | undefined =>
    (datum as { itemStyle?: { opacity?: number } })?.itemStyle?.opacity;

  const barOption = (categories: (string | number)[], values: number[]) => ({
    xAxis: { type: "category", data: categories },
    yAxis: { type: "value" },
    series: [{ type: "bar", data: values }],
  });

  describe("no-op cases (identity)", () => {
    test("undefined selection returns the input unchanged (same reference)", () => {
      const opt = barOption(["EMEA", "APAC"], [10, 20]);
      expect(applySelectionEmphasis(opt, undefined)).toBe(opt);
    });

    test("empty-string selection is a no-op — does NOT dim everything", () => {
      const opt = barOption(["EMEA", "APAC"], [10, 20]);
      // The bug being guarded: "" would match no category and dim all bars.
      expect(applySelectionEmphasis(opt, "")).toBe(opt);
    });

    test("empty-array selection is a no-op", () => {
      const opt = barOption(["EMEA", "APAC"], [10, 20]);
      expect(applySelectionEmphasis(opt, [])).toBe(opt);
    });

    test("an array of only empty strings is a no-op", () => {
      const opt = barOption(["EMEA", "APAC"], [10, 20]);
      expect(applySelectionEmphasis(opt, ["", ""])).toBe(opt);
    });

    test("option without a series array is returned unchanged", () => {
      const opt = { xAxis: { type: "category", data: ["A"] } };
      expect(applySelectionEmphasis(opt, "A")).toBe(opt);
    });
  });

  describe("bar series (category axis)", () => {
    test("dims non-selected categories and keeps the selected one at full opacity", () => {
      const opt = barOption(["EMEA", "APAC", "AMER"], [10, 20, 30]);
      const out = asOption(applySelectionEmphasis(opt, "APAC"));

      const data = out.series[0].data;
      expect(opacityOf(data[0])).toBe(0.3); // EMEA dimmed
      expect(opacityOf(data[1])).toBe(1); // APAC selected
      expect(opacityOf(data[2])).toBe(0.3); // AMER dimmed
    });

    test("a mixed array selection ignores the dead empty-string member", () => {
      const opt = barOption(["EMEA", "APAC", "AMER"], [10, 20, 30]);
      const out = asOption(applySelectionEmphasis(opt, ["EMEA", "", "AMER"]));

      const data = out.series[0].data;
      expect(opacityOf(data[0])).toBe(1); // EMEA selected
      expect(opacityOf(data[1])).toBe(0.3); // APAC dimmed
      expect(opacityOf(data[2])).toBe(1); // AMER selected
    });

    test("preserves the series-level itemStyle (bar borderRadius) via a real builder", () => {
      const ctx = createBaseContext({
        xData: ["EMEA", "APAC"],
        yDataMap: { value: [10, 20] },
      });
      const built = buildCartesianOption({
        ...ctx,
        chartType: "bar",
        isTimeSeries: false,
        stacked: false,
        smooth: false,
        showSymbol: false,
        symbolSize: 8,
      });
      const out = asOption(applySelectionEmphasis(built, "EMEA"));

      // The per-datum itemStyle carries opacity but the bar's borderRadius is
      // set at the series level and must survive (per-datum merges OVER series).
      expect(opacityOf(out.series[0].data[0])).toBe(1);
      expect(opacityOf(out.series[0].data[1])).toBe(0.3);
      expect(out.series[0].itemStyle?.borderRadius).toEqual([4, 4, 0, 0]);
    });

    test("matches numeric category names by their string form", () => {
      const opt = barOption([2024, 2025, 2026], [10, 20, 30]);
      const out = asOption(applySelectionEmphasis(opt, "2025"));

      const data = out.series[0].data;
      expect(opacityOf(data[0])).toBe(0.3);
      expect(opacityOf(data[1])).toBe(1);
      expect(opacityOf(data[2])).toBe(0.3);
    });

    test("respects custom opacity overrides", () => {
      const opt = barOption(["EMEA", "APAC"], [10, 20]);
      const out = asOption(
        applySelectionEmphasis(opt, "EMEA", {
          dimmedOpacity: 0.1,
          selectedOpacity: 0.9,
        }),
      );
      expect(opacityOf(out.series[0].data[0])).toBe(0.9);
      expect(opacityOf(out.series[0].data[1])).toBe(0.1);
    });

    test("horizontal bars read categories from the yAxis", () => {
      const ctx = createBaseContext({
        xData: ["EMEA", "APAC", "AMER"],
        yDataMap: { value: [10, 20, 30] },
      });
      const built = buildHorizontalBarOption(ctx, false);
      const out = asOption(applySelectionEmphasis(built, "APAC"));

      const data = out.series[0].data;
      expect(opacityOf(data[0])).toBe(0.3);
      expect(opacityOf(data[1])).toBe(1);
      expect(opacityOf(data[2])).toBe(0.3);
    });
  });

  describe("pie series (name-keyed data)", () => {
    test("dims non-selected slices, reading the name off each datum", () => {
      const ctx = createBaseContext({
        xData: ["EMEA", "APAC", "AMER"],
        yDataMap: { value: [10, 20, 30] },
        yFields: ["value"],
      });
      const built = buildPieOption(ctx, "pie", 0, true, "outside");
      const out = asOption(applySelectionEmphasis(built, "AMER"));

      const data = out.series[0].data as Array<{
        name: string;
        itemStyle?: { opacity?: number };
      }>;
      // Object data items are spread — name/value survive alongside opacity.
      expect(data[0]).toMatchObject({ name: "EMEA" });
      expect(data[0].itemStyle?.opacity).toBe(0.3);
      expect(data[2].itemStyle?.opacity).toBe(1);
    });

    test("labels of dimmed slices stay opaque", () => {
      const ctx = createBaseContext({
        xData: ["EMEA", "APAC", "AMER"],
        yDataMap: { value: [10, 20, 30] },
        yFields: ["value"],
      });
      const built = buildPieOption(ctx, "pie", 0, true, "inside");
      const out = asOption(applySelectionEmphasis(built, "AMER"));
      const data = out.series[0].data as Array<{
        label?: { opacity?: number };
        labelLine?: { lineStyle?: { opacity?: number } };
      }>;
      expect(data[0].label?.opacity).toBe(1);
      expect(data[0].labelLine?.lineStyle?.opacity).toBe(1);
      expect(data[2].label).toBeUndefined();
    });
  });

  describe("non-categorical series are passed through untouched", () => {
    test("line series (no category name per datum) is unchanged", () => {
      const opt = {
        xAxis: { type: "category", data: ["A", "B"] },
        yAxis: { type: "value" },
        series: [{ type: "line", data: [10, 20] }],
      };
      const out = asOption(applySelectionEmphasis(opt, "A"));
      // Line data is left as raw values (no itemStyle wrapping).
      expect(out.series[0].data).toEqual([10, 20]);
    });

    test("scatter series is unchanged", () => {
      const opt = {
        xAxis: { type: "value" },
        yAxis: { type: "value" },
        series: [
          {
            type: "scatter",
            data: [
              [1, 2],
              [3, 4],
            ],
          },
        ],
      };
      const out = asOption(applySelectionEmphasis(opt, "anything"));
      expect(out.series[0].data).toEqual([
        [1, 2],
        [3, 4],
      ]);
    });

    test("bar with no category axis (e.g. value/value) is left unchanged", () => {
      const opt = {
        xAxis: { type: "value" },
        yAxis: { type: "value" },
        series: [{ type: "bar", data: [10, 20] }],
      };
      const out = asOption(applySelectionEmphasis(opt, "A"));
      expect(out.series[0].data).toEqual([10, 20]);
    });
  });

  describe("sentinel-based category emphasis (chart click round-trip)", () => {
    // When chart data is pre-normalized with sentinels (e.g., __empty__ for "",
    // __none__ for NULL), toSelectionSet accepts these non-empty sentinels and
    // can emphasize them. This tests that the appkit-ui layer supports the
    // pattern without breaking the documented "empty string = no-op" guard.

    test("emphasizes a sentinel category name (__empty__ for an empty-string value)", () => {
      // Chart data has been pre-normalized: a row with "" becomes __empty__
      const EMPTY = "__empty__";
      const opt = barOption(["EMEA", EMPTY, "AMER"], [10, 20, 30]);
      const out = asOption(applySelectionEmphasis(opt, EMPTY));

      const data = out.series[0].data;
      expect(opacityOf(data[0])).toBe(0.3); // EMEA dimmed
      expect(opacityOf(data[1])).toBe(1); // __empty__ selected
      expect(opacityOf(data[2])).toBe(0.3); // AMER dimmed
    });

    test("emphasizes a sentinel category name (__none__ for a NULL value)", () => {
      // Chart data has been pre-normalized: a row with NULL becomes __none__
      const NONE = "__none__";
      const opt = barOption(["EMEA", NONE, "AMER"], [10, 20, 30]);
      const out = asOption(applySelectionEmphasis(opt, NONE));

      const data = out.series[0].data;
      expect(opacityOf(data[0])).toBe(0.3); // EMEA dimmed
      expect(opacityOf(data[1])).toBe(1); // __none__ selected
      expect(opacityOf(data[2])).toBe(0.3); // AMER dimmed
    });

    test("still guards against an actual empty-string category (no pre-normalization)", () => {
      // If data were NOT pre-normalized and somehow had a literal "", the guard
      // still prevents it from dimming everything.
      const opt = barOption(["EMEA", "", "AMER"], [10, 20, 30]);
      expect(applySelectionEmphasis(opt, "")).toBe(opt);
    });

    test("pie series with sentinel categories work the same way", () => {
      const EMPTY = "__empty__";
      const NONE = "__none__";
      const ctx = createBaseContext({
        xData: ["EMEA", EMPTY, NONE],
        yDataMap: { value: [10, 20, 30] },
        yFields: ["value"],
      });
      const built = buildPieOption(ctx, "pie", 0, true, "outside");
      const out = asOption(applySelectionEmphasis(built, EMPTY));

      const data = out.series[0].data as Array<{
        name: string;
        itemStyle?: { opacity?: number };
      }>;
      expect(data[0].itemStyle?.opacity).toBe(0.3); // EMEA dimmed
      expect(data[1].itemStyle?.opacity).toBe(1); // __empty__ selected
      expect(data[2].itemStyle?.opacity).toBe(0.3); // __none__ dimmed
    });
  });
});

describe("xType value axis", () => {
  test("isValueX puts x on a value axis with [x, y] pairs", () => {
    const opt = buildCartesianOption({
      xData: [1, 2],
      yDataMap: { y: [3, 4] },
      yFields: ["y"],
      colors: ["#000"],
      showLegend: false,
      chartType: "line",
      isTimeSeries: false,
      isValueX: true,
      stacked: false,
      smooth: false,
      showSymbol: false,
      symbolSize: 4,
    }) as {
      xAxis: { type: string; data?: unknown };
      series: { data: unknown }[];
    };
    expect(opt.xAxis.type).toBe("value");
    expect(opt.xAxis.data).toBeUndefined();
    expect(opt.series[0].data).toEqual([
      [1, 3],
      [2, 4],
    ]);
  });
});

describe("connectNulls", () => {
  const base = {
    xData: ["a", "b", "c"],
    yDataMap: { y: [1, 0, 3] },
    yDataMapWithNulls: { y: [1, null, 3] },
    yFields: ["y"],
    colors: ["#000"],
    showLegend: false,
    chartType: "line" as const,
    isTimeSeries: false,
    stacked: false,
    smooth: false,
    showSymbol: false,
    symbolSize: 4,
  };
  type Opt = { series: { data: unknown[]; connectNulls?: boolean }[] };

  test("null stays in the series data and leaves a gap by default", () => {
    const opt = buildCartesianOption(base) as Opt;
    expect(opt.series[0].data).toEqual([1, null, 3]);
    expect(opt.series[0].connectNulls).toBeUndefined();
  });

  test("connectNulls draws across the gap", () => {
    const opt = buildCartesianOption({ ...base, connectNulls: true }) as Opt;
    expect(opt.series[0].connectNulls).toBe(true);
  });
});

describe("scatter missing values", () => {
  test("a point is dropped when either value is missing or not a number", () => {
    const opt = buildCartesianOption({
      xData: [1, "", 3, 4, 5, "6"],
      yDataMap: { y: [10, 20, 0, "", "abc", "60"] },
      yDataMapWithNulls: { y: [10, 20, null, "", "abc", "60"] },
      yFields: ["y"],
      colors: ["#000"],
      showLegend: false,
      chartType: "scatter",
      isTimeSeries: false,
      stacked: false,
      smooth: false,
      showSymbol: false,
      symbolSize: 8,
    }) as { series: { data: unknown[] }[] };
    expect(opt.series[0].data).toEqual([
      [1, 10],
      [6, 60],
    ]);
  });
});

describe("mergeChartOptions", () => {
  const built = {
    xAxis: { type: "category", data: ["a", "b"], axisLabel: { color: "#111" } },
    yAxis: { type: "value" },
    series: [
      { type: "bar", data: [1, 2], name: "Revenue" },
      { type: "bar", data: [3, 4], name: "Cost" },
    ],
    grid: { left: "10%" },
  };

  test("legacy options replace built series rather than merging", () => {
    const custom = [{ type: "line", data: [7] }];
    const out = mergeChartOptions(built, { series: custom });
    expect(out.series).toBe(custom);
  });

  test("an axisLabel tweak keeps the category axis and its data", () => {
    const out = mergeChartOptions(
      built,
      {
        xAxis: { axisLabel: { rotate: 45 } },
      },
      true,
    ) as typeof built & { xAxis: { axisLabel: { rotate: number } } };
    expect(out.xAxis.type).toBe("category");
    expect(out.xAxis.data).toEqual(["a", "b"]);
    expect(out.xAxis.axisLabel).toEqual({ color: "#111", rotate: 45 });
  });

  test("a series entry merges into the first series and keeps the rest", () => {
    const out = mergeChartOptions(
      built,
      {
        series: [{ markLine: { data: [{ yAxis: 2 }] } }],
      },
      true,
    ) as { series: Record<string, unknown>[] };
    expect(out.series).toHaveLength(2);
    expect(out.series[0].data).toEqual([1, 2]);
    expect(out.series[0].markLine).toEqual({ data: [{ yAxis: 2 }] });
    expect(out.series[1].data).toEqual([3, 4]);
  });

  test("a series object applies to every series", () => {
    const out = mergeChartOptions(
      built,
      {
        series: { barMaxWidth: 20 },
      },
      true,
    ) as { series: Record<string, unknown>[] };
    expect(out.series.map((x) => x.barMaxWidth)).toEqual([20, 20]);
    expect(out.series[1].name).toBe("Cost");
  });

  test("an axis array patches the built axis by index", () => {
    const out = mergeChartOptions(
      built,
      {
        yAxis: [{ min: 0 }],
      },
      true,
    ) as { yAxis: Record<string, unknown> };
    expect(out.yAxis).toEqual({ type: "value", min: 0 });
  });

  test("a function receives the built option", () => {
    const out = mergeChartOptions(built, (b) => ({ ...b, animation: false }));
    expect(out.animation).toBe(false);
    expect(out.series).toBe(built.series);
  });

  test("no options returns the built option", () => {
    expect(mergeChartOptions(built, undefined)).toBe(built);
  });
});

describe("pie title", () => {
  const pie = (overrides: Partial<OptionBuilderContext> = {}) =>
    buildPieOption(
      {
        xData: ["A", "B", "C"],
        yDataMap: { v: [3, 2, 1] },
        yFields: ["v"],
        colors: ["#f00", "#0f0", "#00f"],
        showLegend: true,
        v3: true,
        chartWidth: 400,
        chartHeight: 300,
        ...overrides,
      },
      "pie",
      0,
      false,
      "outside",
    ) as unknown as {
      series: { center: [string, number | string]; radius: string }[];
    };

  test("the pie is centred under the title, not at 44%", () => {
    const { center } = pie({ title: "Revenue share" }).series[0];
    // 300 px - 40 title - 32 legend = 228; centre 40 + 114.
    expect(center[1]).toBe(154);
  });

  test("a short chart shrinks the pie to fit under the title", () => {
    const tall = pie({ title: "T", chartHeight: 300 }).series[0].radius;
    const short = pie({ title: "T", chartHeight: 220 }).series[0].radius;
    expect(parseFloat(short)).toBeLessThan(parseFloat(tall));
  });

  test("without a title the layout is unchanged", () => {
    expect(pie().series[0].center).toEqual(["50%", "44%"]);
    expect(pie().series[0].radius).toBe("70%");
  });
});

describe("pie legend keeps the share", () => {
  const legend = (chartWidth: number) => {
    const option = buildPieOption(
      {
        xData: ["Professional Services and Consulting Partners", "Retail"],
        yDataMap: { v: [18200, 800] },
        yFields: ["v"],
        colors: ["#f00", "#0f0"],
        showLegend: true,
        v3: true,
        chartWidth,
        chartHeight: 260,
        valueFormatter: (v) => String(v),
      },
      "pie",
      0,
      false,
      "outside",
    ) as unknown as { legend: { formatter: (name: string) => string } };
    return option.legend.formatter(
      "Professional Services and Consulting Partners",
    );
  };

  test("a long name is cut and the value and share stay", () => {
    const text = legend(400);
    expect(text).toMatch(/\.\.\.  18200  95\.8%$/);
    expect(text.length).toBeLessThan(55);
  });

  test("a short name is untouched", () => {
    const option = buildPieOption(
      {
        xData: ["Retail", "Other"],
        yDataMap: { v: [1, 1] },
        yFields: ["v"],
        colors: ["#f00", "#0f0"],
        showLegend: true,
        v3: true,
        chartWidth: 900,
        chartHeight: 400,
      },
      "pie",
      0,
      false,
      "outside",
    ) as unknown as { legend: { formatter: (name: string) => string } };
    expect(option.legend.formatter("Retail")).toMatch(/^Retail {2}/);
  });
});

describe("pie slice labels", () => {
  const pie = (v3: boolean, position = "outside") =>
    buildPieOption(
      {
        xData: ["A", "B"],
        yDataMap: { v: [3, 2] },
        yFields: ["v"],
        colors: ["#f00", "#0f0"],
        showLegend: false,
        v3,
        chartWidth: 400,
        chartHeight: 320,
      },
      "pie",
      0,
      true,
      position,
    ) as unknown as {
      series: {
        radius: string;
        label: Record<string, unknown>;
        labelLayout?: unknown;
      }[];
    };

  test("v3 outside labels align to the card edges and shrink the pie", () => {
    const series = pie(true).series[0];
    expect(series.label).toMatchObject({ alignTo: "edge", edgeDistance: 8 });
    expect(series.labelLayout).toEqual({ hideOverlap: true });
    expect(parseFloat(series.radius)).toBeCloseTo(59.5);
  });

  test("without v3 and for inside labels nothing changes", () => {
    expect(pie(false).series[0].label.alignTo).toBeUndefined();
    expect(pie(true, "inside").series[0].label.alignTo).toBeUndefined();
    expect(pie(true, "inside").series[0].radius).toBe("70%");
  });
});

describe("donut centre text", () => {
  const titleText = (centerLabel: string) => {
    const option = buildPieOption(
      {
        xData: ["A", "B"],
        yDataMap: { v: [3, 2] },
        yFields: ["v"],
        colors: ["#f00", "#0f0"],
        showLegend: false,
        chartWidth: 400,
        chartHeight: 280,
      },
      "donut",
      undefined,
      false,
      "outside",
      { centerLabel },
    ) as unknown as {
      title: { text: string; textStyle: Record<string, unknown> }[];
    };
    return option.title[0].text;
  };
  const lineHeight = () =>
    (
      buildPieOption(
        {
          xData: ["A", "B"],
          yDataMap: { v: [3, 2] },
          yFields: ["v"],
          colors: ["#f00", "#0f0"],
          showLegend: false,
          chartWidth: 400,
          chartHeight: 280,
        },
        "donut",
        undefined,
        false,
        "outside",
        { centerLabel: "Total revenue across all product lines" },
      ) as unknown as { title: { textStyle: { lineHeight?: number } }[] }
    ).title[0].textStyle.lineHeight;

  test("a long text wraps inside the hole and is cut past it", () => {
    // Box 78 px: 11 characters a line at 11 px, 5 lines of 14 px.
    const lines = titleText("Total revenue across all product lines").split(
      "\n",
    );
    expect(lines.length).toBeGreaterThan(1);
    expect(lines.every((l) => l.length <= 11)).toBe(true);
    expect(lines[0]).toBe("Total");
    const cut = titleText("word ".repeat(60).trim());
    expect(cut.endsWith("...")).toBe(true);
    expect(cut.split("\n")).toHaveLength(5);
  });

  test("a word longer than a line is cut to the line with one ellipsis", () => {
    // Box 78 px: 11 characters a line.
    const [line] = titleText("supercalifragilisticexpialidocious").split("\n");
    expect(line).toBe("supercal...");
  });

  test("the last line keeps one ellipsis when the text is cut", () => {
    const cut = titleText("word ".repeat(60).trim()).split("\n");
    expect(cut).toHaveLength(5);
    expect(cut[4]).toBe("word wor...");
  });

  test("wrapped lines get a line height", () => {
    expect(lineHeight()).toBe(14);
  });

  test("a short text keeps its one line", () => {
    expect(titleText("Total")).toBe("Total");
  });
});

describe("radar metric names", () => {
  test("long names are cut to the name width in the formatter", () => {
    const name = "Net revenue retention across all enterprise accounts";
    const option = buildRadarOption({
      xData: [name, "Short"],
      yDataMap: { a: [1, 2] },
      yFields: ["a"],
      colors: ["#f00"],
      showLegend: false,
      chartWidth: 400,
      chartHeight: 320,
    }) as unknown as {
      radar: { axisName: { formatter: (n: string) => string; width: number } };
    };
    const { formatter, width } = option.radar.axisName;
    expect(width).toBe(100);
    // 100 px / 6.5 = 15 characters, three of them for the ellipsis: 12 kept.
    expect(formatter(name)).toBe("Net revenue ...");
    expect(formatter("Short")).toBe("Short");
  });

  test("names that fit are not cut", () => {
    const names = Array.from({ length: 24 }, (_, i) => `Metric ${i + 1}`);
    const option = buildRadarOption({
      xData: names,
      yDataMap: { a: names.map(() => 1) },
      yFields: ["a"],
      colors: ["#f00"],
      showLegend: false,
      chartWidth: 460,
      chartHeight: 340,
    }) as unknown as {
      radar: { axisName: { formatter: (n: string) => string } };
    };
    expect(names.map(option.radar.axisName.formatter)).toEqual(names);
  });
});

describe("radar ring values", () => {
  const radar = (chartWidth: number, chartHeight: number) =>
    (
      buildRadarOption({
        xData: ["Alpha", "Beta", "Gamma"],
        yDataMap: { a: [90, 50, 70] },
        yFields: ["a"],
        colors: ["#f00"],
        showLegend: false,
        chartWidth,
        chartHeight,
      }) as unknown as { radar: { splitNumber: number; nameGap: number } }
    ).radar;

  test("a small radar draws fewer rings", () => {
    expect(radar(400, 200).splitNumber).toBeLessThan(5);
  });

  test("a large radar keeps five rings", () => {
    expect(radar(600, 500).splitNumber).toBe(5);
  });

  test("metric names sit further out than the top ring value", () => {
    expect(radar(400, 300).nameGap).toBe(20);
  });
});
