import { describe, expect, test } from "vitest";

import {
  applySelectionEmphasis,
  buildCartesianOption,
  buildHorizontalBarOption,
  type CartesianContext,
  mergeChartOptions,
} from "../options";

type Series = Record<string, unknown>;
type Option = { series: Series[]; [key: string]: unknown };

function cartesian(overrides: Partial<CartesianContext> = {}): Option {
  return buildCartesianOption({
    xData: ["A", "B", "C"],
    yDataMap: { a: [1, 2, 3], b: [4, 5, 6] },
    yFields: ["a", "b"],
    colors: ["#ff0000", "#00ff00"],
    showLegend: true,
    chartType: "bar",
    isTimeSeries: false,
    stacked: false,
    smooth: false,
    showSymbol: false,
    symbolSize: 8,
    ...overrides,
  }) as Option;
}

describe("vertical stacked bars", () => {
  test("stacked applies a stack to vertical bar series", () => {
    const option = cartesian({ stacked: true });
    expect(option.series.map((s) => s.stack)).toEqual(["total", "total"]);
  });

  test("unstacked bars have no stack", () => {
    const option = cartesian();
    expect(option.series.map((s) => s.stack)).toEqual([undefined, undefined]);
  });
});

describe("horizontal bar row order", () => {
  const ctx = {
    xData: ["Big", "Mid", "Small"],
    yDataMap: { v: [30, 20, 10] },
    yFields: ["v"],
    colors: ["#ff0000"],
    showLegend: false,
  };

  test("v3 puts the first row on top", () => {
    const option = buildHorizontalBarOption({ ...ctx, v3: true }, false) as {
      yAxis: { inverse?: boolean };
    };
    expect(option.yAxis.inverse).toBe(true);
  });

  test("without v3 the axis is unchanged", () => {
    const option = buildHorizontalBarOption(ctx, false) as {
      yAxis: { inverse?: boolean };
    };
    expect(option.yAxis.inverse).toBeUndefined();
  });
});

describe("category labels sized by width", () => {
  const labels = Array.from(
    { length: 12 },
    (_, i) => `Consumer Electronics ${i}`,
  );
  const yDataMap = { a: labels.map((_, i) => i) };

  test("with a measured width every label is drawn and truncated to its slot", () => {
    const option = cartesian({
      xData: labels.slice(0, 5),
      yDataMap: { a: [1, 2, 3, 4, 5] },
      yFields: ["a"],
      chartWidth: 800,
    }) as unknown as { xAxis: { axisLabel: Record<string, unknown> } };
    expect(option.xAxis.axisLabel).toMatchObject({
      interval: 0,
      width: 120,
      overflow: "truncate",
    });
    expect(option.xAxis.axisLabel.formatter).toBeUndefined();
  });

  test("narrow slots rotate the labels", () => {
    const option = cartesian({
      xData: labels,
      yDataMap,
      yFields: ["a"],
      chartWidth: 400,
    }) as unknown as { xAxis: { axisLabel: Record<string, unknown> } };
    expect(option.xAxis.axisLabel).toMatchObject({
      rotate: 45,
      overflow: "truncate",
    });
  });

  test("horizontal bar labels get a share of the width", () => {
    const option = buildHorizontalBarOption(
      {
        xData: labels,
        yDataMap,
        yFields: ["a"],
        colors: ["#ff0000"],
        showLegend: false,
        chartWidth: 600,
      },
      false,
    ) as { yAxis: { axisLabel: Record<string, unknown> } };
    expect(option.yAxis.axisLabel).toMatchObject({
      width: 180,
      overflow: "truncate",
    });
    expect(option.yAxis.axisLabel.formatter).toBeUndefined();
  });

  test("without a width labels keep the character cut", () => {
    const option = cartesian({
      xData: labels.slice(0, 2),
      yDataMap: { a: [1, 2] },
      yFields: ["a"],
    }) as unknown as {
      xAxis: { axisLabel: { formatter: (v: string) => string } };
    };
    expect(option.xAxis.axisLabel.formatter("Consumer Electronics")).toBe(
      "Consumer E...",
    );
  });
});

describe("axis names", () => {
  type Axes = {
    xAxis: Record<string, unknown>;
    yAxis: Record<string, unknown>;
  };

  test("today: names at the axis end", () => {
    const option = cartesian({ yFields: ["a"] }) as unknown as Axes;
    expect(option.xAxis.name).toBeUndefined();
    const withField = cartesian({
      yFields: ["a"],
      xField: "segment",
    }) as unknown as Axes;
    expect(withField.xAxis.name).toBe("Segment");
    expect(withField.yAxis.name).toBe("A");
  });

  test("v3: no axis names on bar, line and area", () => {
    const option = cartesian({
      yFields: ["a"],
      xField: "segment",
      v3: true,
    }) as unknown as Axes;
    expect(option.xAxis).not.toHaveProperty("name");
    expect(option.yAxis).not.toHaveProperty("name");
  });

  test("v3: scatter keeps centred axis names", () => {
    const option = cartesian({
      chartType: "scatter",
      xData: [1, 2],
      yDataMap: { a: [3, 4] },
      yFields: ["a"],
      xField: "spend",
      v3: true,
    }) as unknown as Axes;
    expect(option.xAxis).toMatchObject({
      name: "Spend",
      nameLocation: "middle",
    });
    expect(option.yAxis).toMatchObject({ name: "A", nameLocation: "middle" });
  });
});

describe("horizontal bar grid", () => {
  test("reserves label space with pixel margins", () => {
    const option = buildHorizontalBarOption(
      {
        xData: ["A", "B"],
        yDataMap: { a: [1, 2] },
        yFields: ["a"],
        colors: ["#ff0000"],
        showLegend: true,
      },
      false,
    ) as { grid: Record<string, unknown> };
    expect(option.grid).toEqual({
      left: 8,
      right: 24,
      top: 12,
      bottom: 8,
      containLabel: true,
    });
  });
});

describe("bars over dates", () => {
  const days = [
    Date.UTC(2026, 0, 1),
    Date.UTC(2026, 0, 2),
    Date.UTC(2026, 0, 3),
  ].map((t) => new Date(t).setHours(0, 0, 0, 0));

  test("use a category axis of formatted dates with one label per bar", () => {
    const option = cartesian({
      xData: days,
      yDataMap: { a: [1, 2, 3] },
      yFields: ["a"],
      isTimeSeries: true,
      xDateOnly: true,
    }) as unknown as {
      xAxis: {
        type: string;
        data: number[];
        axisLabel: { formatter: (v: number) => string };
      };
      series: { data: unknown[] }[];
    };
    expect(option.xAxis.type).toBe("category");
    expect(option.xAxis.data).toEqual(days);
    expect(option.xAxis.axisLabel.formatter(days[0])).toBe("2026-01-01");
    expect(option.series[0].data).toEqual([1, 2, 3]);
  });

  test("lines over dates keep the time axis", () => {
    const option = cartesian({
      chartType: "line",
      xData: days,
      yDataMap: { a: [1, 2, 3] },
      yFields: ["a"],
      isTimeSeries: true,
    }) as unknown as { xAxis: { type: string } };
    expect(option.xAxis.type).toBe("time");
  });
});

describe("selection that matches nothing, and date bars", () => {
  const bars = {
    xAxis: { type: "category", data: ["East", "West"] },
    series: [{ type: "bar", data: [1, 2] }],
  };

  test("a selected name not in the data leaves the chart undimmed", () => {
    expect(applySelectionEmphasis(bars, "North")).toBe(bars);
  });

  test("a matching name still dims the rest", () => {
    const out = applySelectionEmphasis(bars, "West") as unknown as {
      series: { data: { itemStyle: { opacity: number } }[] }[];
    };
    expect(out.series[0].data.map((d) => d.itemStyle.opacity)).toEqual([
      0.3, 1,
    ]);
  });

  test("a date selection matches bars over dates", () => {
    const jan1 = new Date(2026, 0, 1).getTime();
    const jan2 = new Date(2026, 0, 2).getTime();
    const dateBars = {
      xAxis: { type: "category", data: [jan1, jan2] },
      series: [{ type: "bar", data: [1, 2] }],
    };
    const out = applySelectionEmphasis(dateBars, "2026-01-02") as unknown as {
      series: { data: { itemStyle: { opacity: number } }[] }[];
    };
    expect(out.series[0].data.map((d) => d.itemStyle.opacity)).toEqual([
      0.3, 1,
    ]);
  });

  test("a pie selection not in the slices leaves the pie undimmed", () => {
    const pie = {
      series: [{ type: "pie", data: [{ name: "A", value: 1 }] }],
    };
    expect(applySelectionEmphasis(pie, "Z")).toBe(pie);
  });
});

describe("a single data point", () => {
  test("line and area show the symbol of a one-point series", () => {
    for (const chartType of ["line", "area"] as const) {
      const option = cartesian({
        chartType,
        xData: ["Jan"],
        yDataMap: { a: [5] },
        yFields: ["a"],
      });
      expect(option.series[0].showSymbol).toBe(true);
    }
  });

  test("a series with several points keeps showSymbol off", () => {
    const option = cartesian({ chartType: "line", yFields: ["a"] });
    expect(option.series[0].showSymbol).toBe(false);
  });

  test("a single date pads the time axis by a day", () => {
    const day = new Date(2026, 0, 1).getTime();
    const option = cartesian({
      chartType: "line",
      xData: [day],
      yDataMap: { a: [5] },
      yFields: ["a"],
      isTimeSeries: true,
      xDateOnly: true,
    }) as unknown as { xAxis: Record<string, number> };
    expect(option.xAxis.min).toBe(day - 86400000);
    expect(option.xAxis.max).toBe(day + 86400000);
    expect(option.xAxis.minInterval).toBe(86400000);
  });

  test("a single bar is capped in width", () => {
    const option = cartesian({
      xData: ["Only"],
      yDataMap: { a: [5] },
      yFields: ["a"],
    });
    expect(option.series[0].barMaxWidth).toBe(80);
  });
});

describe("scatter axes and tooltip", () => {
  const scatter = () =>
    cartesian({
      chartType: "scatter",
      xData: [5000, 5500, 6000],
      yDataMap: { uptime_pct: [97, 98.5, 99.5] },
      yFields: ["uptime_pct"],
      xField: "monthly_spend",
    }) as unknown as {
      xAxis: { scale?: boolean };
      yAxis: { scale?: boolean };
      tooltip: { formatter: (p: unknown) => string };
    };

  test("both axes fit the data", () => {
    const option = scatter();
    expect(option.xAxis.scale).toBe(true);
    expect(option.yAxis.scale).toBe(true);
  });

  test("the tooltip shows both fields", () => {
    const text = scatter().tooltip.formatter({
      seriesName: "Uptime Pct",
      seriesIndex: 0,
      value: [5500, 98.5],
    });
    expect(text).toContain("5500");
    expect(text).toContain("98.5");
    expect(text).toMatch(/Monthly Spend: 5500/);
  });

  test("bar value axes still start at 0", () => {
    const option = cartesian() as unknown as { yAxis: { scale?: boolean } };
    expect(option.yAxis.scale).toBeUndefined();
  });
});

describe("scatter point opacity", () => {
  const opacityFor = (count: number) => {
    const xs = Array.from({ length: count }, (_, i) => i);
    const option = cartesian({
      chartType: "scatter",
      xData: xs,
      yDataMap: { a: xs },
      yFields: ["a"],
    });
    return (option.series[0].itemStyle as { opacity: number }).opacity;
  };

  test("falls as the point count grows", () => {
    expect(opacityFor(20)).toBe(0.8);
    expect(opacityFor(200)).toBe(0.6);
    expect(opacityFor(2000)).toBe(0.35);
    expect(opacityFor(10000)).toBe(0.2);
  });
});

describe("value labels", () => {
  type Label = {
    show: boolean;
    position: string;
    formatter: (p: { value: unknown }) => string;
  };

  test("bars print their values on top", () => {
    const option = cartesian({ yFields: ["a"], showValues: true });
    const label = option.series[0].label as Label;
    expect(label.position).toBe("top");
    expect(label.formatter({ value: 3 })).toBe("3");
  });

  test("value labels group digits without rounding the measure", () => {
    const option = cartesian({
      yFields: ["a"],
      yDataMap: { a: [1.2345, 4200000000000] },
      showValues: true,
    });
    const label = option.series[0].label as Label;
    expect(label.formatter({ value: 1.2345 })).toBe("1.2345");
    expect(label.formatter({ value: 4200000000000 })).toBe(
      (4200000000000).toLocaleString(),
    );
  });

  test("stacked bars print inside, formatted like the axis", () => {
    const option = cartesian({
      showValues: true,
      stacked: true,
      axisValueFormatter: (v) => `${v} pts`,
    });
    const label = option.series[0].label as Label;
    expect(label.position).toBe("inside");
    expect(label.formatter({ value: 4 })).toBe("4 pts");
  });

  test("stacked bars print no label for a zero or missing segment", () => {
    const option = cartesian({ showValues: true, stacked: true });
    const label = option.series[0].label as Label;
    expect(label.formatter({ value: 0 })).toBe("");
    expect(label.formatter({ value: null })).toBe("");
    expect(label.formatter({ value: 5 })).toBe("5");
  });

  test("without a formatter labels are grouped like the axis", () => {
    const option = cartesian({ yFields: ["a"], showValues: true });
    const label = option.series[0].label as Label;
    expect(label.formatter({ value: 4.2e12 })).toBe(
      (4.2e12).toLocaleString(undefined, { maximumFractionDigits: 2 }),
    );
    expect(label.formatter({ value: 0.00000012 })).not.toContain("e-");
  });

  test("unstacked bars still print 0", () => {
    const option = cartesian({ yFields: ["a"], showValues: true });
    expect((option.series[0].label as Label).formatter({ value: 0 })).toBe("0");
  });

  test("scatter points print y", () => {
    const option = cartesian({
      chartType: "scatter",
      xData: [1, 2],
      yDataMap: { a: [3, 4] },
      yFields: ["a"],
      showValues: true,
    });
    expect((option.series[0].label as Label).formatter({ value: [1, 3] })).toBe(
      "3",
    );
  });

  test("off by default and never on lines", () => {
    expect(cartesian().series[0].label).toBeUndefined();
    expect(
      cartesian({ chartType: "line", showValues: true }).series[0].label,
    ).toBeUndefined();
  });

  test("stacked horizontal rows thinner than a label print no values", () => {
    const rows = Array.from({ length: 60 }, (_, i) => `Cat ${i}`);
    const ctx = {
      xData: rows,
      yDataMap: { a: rows.map(() => 1), b: rows.map(() => 2) },
      yFields: ["a", "b"],
      colors: ["#ff0000", "#00ff00"],
      showLegend: false,
      showValues: true,
    };
    const dense = buildHorizontalBarOption(
      { ...ctx, chartHeight: 600 },
      true,
    ) as { series: { label?: Label }[] };
    expect(dense.series[0].label).toBeUndefined();
    const roomy = buildHorizontalBarOption(
      { ...ctx, xData: rows.slice(0, 10), chartHeight: 600 },
      true,
    ) as { series: { label?: Label }[] };
    expect(roomy.series[0].label?.position).toBe("inside");
    const zoomable = buildHorizontalBarOption(
      { ...ctx, chartHeight: 600, zoom: true },
      true,
    ) as { series: { label?: Label }[] };
    expect(zoomable.series[0].label?.position).toBe("inside");
  });

  test("horizontal bars print to the right", () => {
    const option = buildHorizontalBarOption(
      {
        xData: ["A"],
        yDataMap: { a: [1] },
        yFields: ["a"],
        colors: ["#ff0000"],
        showLegend: false,
        showValues: true,
      },
      false,
    ) as { series: { label: Label }[] };
    expect(option.series[0].label.position).toBe("right");
  });
});

describe("combo charts and a second y axis", () => {
  test("a yKey drawn as a line on the right axis", () => {
    const option = cartesian({
      yFields: ["revenue", "margin_pct"],
      yDataMap: { revenue: [100, 200, 300], margin_pct: [10, 12, 9] },
      seriesConfig: { margin_pct: { type: "line", axis: "right" } },
    }) as unknown as {
      yAxis: Record<string, unknown>[];
      series: Record<string, unknown>[];
    };
    expect(option.yAxis).toHaveLength(2);
    expect(option.yAxis[1]).toMatchObject({
      type: "value",
      position: "right",
      splitLine: { show: false },
    });
    expect(option.series[0]).toMatchObject({ type: "bar" });
    expect(option.series[0]).not.toHaveProperty("yAxisIndex");
    expect(option.series[1]).toMatchObject({
      type: "line",
      yAxisIndex: 1,
      smooth: false,
    });
  });

  test("with a right axis the x axis name sits below the axis", () => {
    const base = {
      xField: "quarter",
      yFields: ["revenue", "margin_pct"],
      yDataMap: { revenue: [100, 200, 300], margin_pct: [10, 12, 9] },
    };
    const combo = cartesian({
      ...base,
      seriesConfig: { margin_pct: { type: "line", axis: "right" } },
    }) as unknown as { xAxis: Record<string, unknown> };
    expect(combo.xAxis).toMatchObject({
      name: "Quarter",
      nameLocation: "middle",
    });
    const plain = cartesian(base) as unknown as {
      xAxis: Record<string, unknown>;
    };
    expect(plain.xAxis.nameLocation).toBeUndefined();
  });

  test("the right-axis x name clears rotated labels and the zoom slider", () => {
    const quarters = Array.from({ length: 30 }, (_, i) => `Q${i}`);
    const base = {
      xField: "quarter",
      xData: quarters,
      yFields: ["revenue", "margin_pct"],
      yDataMap: {
        revenue: quarters.map(() => 1),
        margin_pct: quarters.map(() => 2),
      },
      seriesConfig: {
        margin_pct: { type: "line" as const, axis: "right" as const },
      },
    };
    type Option = {
      xAxis: { nameGap: number };
      grid: { bottom: number };
    };
    const upright = cartesian({
      ...base,
      chartWidth: 2000,
    }) as unknown as Option;
    const rotated = cartesian({
      ...base,
      chartWidth: 400,
    }) as unknown as Option;
    expect(rotated.xAxis.nameGap).toBeGreaterThan(upright.xAxis.nameGap);
    const zoomed = cartesian({
      ...base,
      chartWidth: 2000,
      zoom: true,
    }) as unknown as Option;
    const zoomedPlain = cartesian({
      ...base,
      seriesConfig: undefined,
      chartWidth: 2000,
      zoom: true,
    }) as unknown as Option;
    expect(zoomed.grid.bottom).toBeGreaterThan(zoomedPlain.grid.bottom);
  });

  test("without series config there is one value axis", () => {
    const option = cartesian() as unknown as { yAxis: unknown };
    expect(Array.isArray(option.yAxis)).toBe(false);
  });

  test("stacked bars stack per axis when series are configured", () => {
    const option = cartesian({
      stacked: true,
      seriesConfig: { b: { axis: "left" } },
    });
    expect(option.series.map((s) => s.stack)).toEqual(["bar-left", "bar-left"]);
  });
});

describe("reference lines widen the value axis", () => {
  type Range = {
    max?: (e: { min: number; max: number }) => number | undefined;
    min?: (e: { min: number; max: number }) => number | undefined;
  };
  const yAxis = (o: Option) => o.yAxis as unknown as Range;

  test("a line above the data raises the axis max past the line", () => {
    const option = cartesian({ referenceLines: [{ value: 110 }] });
    expect(yAxis(option).max?.({ min: 0, max: 98 })).toBe(120);
  });

  test("a line inside the data leaves the max to ECharts", () => {
    const option = cartesian({ referenceLines: [{ value: 40 }] });
    expect(yAxis(option).max?.({ min: 0, max: 98 })).toBeUndefined();
  });

  test("a line below zero lowers the min; bars still start at zero", () => {
    const option = cartesian({ referenceLines: [{ value: -20 }] });
    expect(yAxis(option).min?.({ min: 5, max: 98 })).toBeLessThan(-20);
    const inside = cartesian({ referenceLines: [{ value: 3 }] });
    expect(yAxis(inside).min?.({ min: 5, max: 98 })).toBeUndefined();
  });

  test("a line just under a positive data minimum keeps its place in the axis", () => {
    const option = cartesian({
      chartType: "scatter",
      referenceLines: [{ value: 7.9 }],
    });
    const min = yAxis(option).min?.({ min: 8, max: 8.5 });
    expect(min).toBeDefined();
    expect(min as number).toBeLessThanOrEqual(7.9);
  });

  test("without reference lines the axis has no min or max", () => {
    expect(yAxis(cartesian()).max).toBeUndefined();
  });

  test("horizontal bars widen the x axis", () => {
    const option = buildHorizontalBarOption(
      {
        xData: ["A"],
        yDataMap: { v: [50] },
        yFields: ["v"],
        colors: ["#f00"],
        showLegend: false,
        referenceLines: [{ value: 400 }],
      },
      false,
    ) as unknown as { xAxis: Range };
    expect(option.xAxis.max?.({ min: 0, max: 50 })).toBeGreaterThan(400);
  });
});

describe("title width", () => {
  type Title = { textStyle: { width?: number; overflow?: string } };

  test("a title is truncated to the card width", () => {
    const option = cartesian({ title: "A very long title", chartWidth: 280 });
    const title = option.title as unknown as Title;
    expect(title.textStyle.width).toBe(280 - 32);
    expect(title.textStyle.overflow).toBe("truncate");
  });

  test("an unmeasured chart keeps the plain title", () => {
    const title = cartesian({ title: "T" }).title as unknown as Title;
    expect(title.textStyle.width).toBeUndefined();
  });
});

describe("room for the title", () => {
  const top = (o: Option) => (o.grid as { top: unknown }).top;

  test("a short chart reserves at least 44 px for the title", () => {
    expect(top(cartesian({ title: "T", chartHeight: 200 }))).toBe(44);
  });

  test("a tall chart keeps 15% of the height", () => {
    expect(top(cartesian({ title: "T", chartHeight: 400 }))).toBe(60);
  });

  test("without a measured height the old share is kept", () => {
    expect(top(cartesian({ title: "T" }))).toBe("15%");
  });
});

describe("series legend width", () => {
  type Legend = {
    width?: number;
    textStyle: { width?: number; overflow?: string };
  };

  test("a measured legend is bounded and truncates long names", () => {
    const legend = cartesian({ chartWidth: 400 }).legend as unknown as Legend;
    expect(legend.width).toBe(352);
    expect(legend.textStyle.width).toBe(140);
    expect(legend.textStyle.overflow).toBe("truncate");
  });

  test("an unmeasured legend is unchanged", () => {
    const legend = cartesian().legend as unknown as Legend;
    expect(legend.width).toBeUndefined();
    expect(legend.textStyle.width).toBeUndefined();
  });
});

describe("rotated category labels", () => {
  const axisLabel = (o: Option) =>
    (o.xAxis as { axisLabel: Record<string, unknown> }).axisLabel;
  const many = Array.from({ length: 100 }, (_, i) => `Category ${i}`);

  test("rotated labels hide the ones that would overlap", () => {
    const option = cartesian({
      xData: many,
      yDataMap: { a: many.map((_, i) => i) },
      yFields: ["a"],
      chartWidth: 600,
    });
    expect(axisLabel(option)).toMatchObject({
      rotate: 45,
      hideOverlap: true,
    });
  });

  test("upright labels keep every label", () => {
    const option = cartesian({ chartWidth: 600 });
    expect(axisLabel(option).hideOverlap).toBeUndefined();
  });
});

describe("reference line labels", () => {
  type MarkLine = { data: { label: { position?: string } }[] };
  const positions = (o: Option) =>
    (o.series[0].markLine as MarkLine).data.map((d) => d.label.position);

  test("v3: two close lines put their labels on opposite sides", () => {
    const option = cartesian({
      v3: true,
      referenceLines: [
        { value: 1000, label: "SLO" },
        { value: 1040, label: "Alert" },
      ],
    });
    expect(positions(option)).toEqual(["insideEndBottom", "insideEndTop"]);
  });

  test("v3: one line keeps its label above it", () => {
    const option = cartesian({ v3: true, referenceLines: [{ value: 5 }] });
    expect(positions(option)).toEqual(["insideEndTop"]);
  });

  test("without v3 the labels are not staggered", () => {
    const option = cartesian({
      referenceLines: [{ value: 1 }, { value: 2 }],
    });
    expect(positions(option)).toEqual([undefined, undefined]);
  });
});

describe("unlabelled reference line format", () => {
  type MarkLine = { data: { label: { formatter: string } }[] };
  const formatted = (o: Option) =>
    (o.series[0].markLine as MarkLine).data[0].label.formatter;

  test("a line without a label uses the axis format, not the tooltip format", () => {
    const option = cartesian({
      referenceLines: [{ value: 30000000 }],
      valueFormatter: (v) => "full " + v,
      axisValueFormatter: (v) => "short " + v,
    });
    expect(formatted(option)).toBe("short 30000000");
  });

  test("a user valueFormatter still applies when there is no axis format", () => {
    const option = cartesian({
      referenceLines: [{ value: 5 }],
      valueFormatter: (v) => "#" + v,
    });
    expect(formatted(option)).toBe("#5");
  });
});

describe("value axis ticks", () => {
  test("value axis labels hide ticks that overlap", () => {
    const option = cartesian({ valueFormatter: (v) => "$" + v });
    expect(
      (option.yAxis as { axisLabel: { hideOverlap?: boolean } }).axisLabel,
    ).toMatchObject({
      hideOverlap: true,
    });
  });

  test("horizontal bars hide overlapping x ticks too", () => {
    const option = buildHorizontalBarOption(
      {
        xData: ["A"],
        yDataMap: { v: [1] },
        yFields: ["v"],
        colors: ["#f00"],
        showLegend: false,
      },
      false,
    ) as unknown as { xAxis: { axisLabel: { hideOverlap?: boolean } } };
    expect(option.xAxis.axisLabel.hideOverlap).toBe(true);
  });
});

describe("horizontal bar combo series", () => {
  const build = (seriesConfig?: Record<string, object>) =>
    buildHorizontalBarOption(
      {
        xData: ["A", "B"],
        yDataMap: { revenue: [500000, 400000], margin_pct: [20, 30] },
        yFields: ["revenue", "margin_pct"],
        colors: ["#f00", "#0f0"],
        showLegend: true,
        seriesConfig,
      },
      false,
    ) as unknown as {
      xAxis: unknown;
      series: { type: string; xAxisIndex?: number }[];
    };

  test("a line series on the right axis uses a second x axis on top", () => {
    const option = build({ margin_pct: { type: "line", axis: "right" } });
    expect(option.series.map((s) => s.type)).toEqual(["bar", "line"]);
    expect(option.series[1].xAxisIndex).toBe(1);
    expect(option.xAxis).toHaveLength(2);
    expect((option.xAxis as { position?: string }[])[1].position).toBe("top");
  });

  test("without series config every series is a bar on one axis", () => {
    const option = build();
    expect(option.series.map((s) => s.type)).toEqual(["bar", "bar"]);
    expect(Array.isArray(option.xAxis)).toBe(false);
  });
});

describe("daily bars over two years", () => {
  const days = Array.from({ length: 730 }, (_, i) => 1735689600000 + i * 864e5);
  const daily = (chartWidth: number) =>
    cartesian({
      xData: days,
      yDataMap: { a: days.map((_, i) => i) },
      yFields: ["a"],
      isTimeSeries: true,
      xDateOnly: true,
      chartWidth,
    }) as unknown as { xAxis: { axisLabel: Record<string, unknown> } };

  test("labels are thinned to every nth date, upright", () => {
    const label = daily(900).xAxis.axisLabel;
    expect(label.interval).toBe(Math.ceil(72 / ((900 * 0.8) / 730)) - 1);
    expect(label).toMatchObject({ rotate: 0, hideOverlap: true });
  });

  test("a few dates keep the regular category labels", () => {
    const few = cartesian({
      xData: days.slice(0, 5),
      yDataMap: { a: [1, 2, 3, 4, 5] },
      yFields: ["a"],
      isTimeSeries: true,
      xDateOnly: true,
      chartWidth: 900,
    }) as unknown as { xAxis: { axisLabel: Record<string, unknown> } };
    expect(few.xAxis.axisLabel.interval).toBe(0);
  });
});

describe("overlapping value labels on bars", () => {
  test("showValues hides labels that overlap", () => {
    const option = cartesian({ showValues: true });
    expect(option.series.map((s) => s.labelLayout)).toEqual([
      { hideOverlap: true },
      { hideOverlap: true },
    ]);
  });

  test("horizontal bars hide overlapping labels too", () => {
    const option = buildHorizontalBarOption(
      {
        xData: ["A"],
        yDataMap: { v: [1] },
        yFields: ["v"],
        colors: ["#f00"],
        showLegend: false,
        showValues: true,
      },
      false,
    ) as unknown as { series: { labelLayout?: unknown }[] };
    expect(option.series[0].labelLayout).toEqual({ hideOverlap: true });
  });

  test("no labelLayout without showValues", () => {
    expect(cartesian().series[0].labelLayout).toBeUndefined();
  });
});

describe("labels of negative bars", () => {
  const data = (o: Option) => o.series[0].data as unknown[];

  test("a negative bar's label goes below its end", () => {
    const option = cartesian({
      showValues: true,
      yFields: ["a"],
      yDataMap: { a: [5, -3, 0] },
    });
    expect(data(option)[1]).toMatchObject({
      value: -3,
      label: { position: "bottom" },
    });
    expect(data(option)[0]).toBe(5);
  });

  test("without showValues no label is set", () => {
    const option = cartesian({ yFields: ["a"], yDataMap: { a: [5, -3, 0] } });
    expect(data(option)[1]).not.toHaveProperty("label");
  });

  test("stacked labels sit inside, no label position per item", () => {
    const option = cartesian({
      showValues: true,
      stacked: true,
      yDataMap: { a: [5, -3, 0], b: [1, 2, 3] },
    });
    expect(data(option)[1]).not.toHaveProperty("label");
  });

  test("horizontal negative bars put the label on the left", () => {
    const option = buildHorizontalBarOption(
      {
        xData: ["A", "B"],
        yDataMap: { v: [4, -4] },
        yFields: ["v"],
        colors: ["#f00"],
        showLegend: false,
        showValues: true,
      },
      false,
    ) as unknown as { series: { data: unknown[] }[] };
    expect(option.series[0].data[1]).toMatchObject({
      value: -4,
      label: { position: "left" },
    });
  });
});

describe("value labels at the right edge", () => {
  const grid = (showValues: boolean, stacked = false) =>
    (
      buildHorizontalBarOption(
        {
          xData: ["A", "B"],
          yDataMap: { v: [7450000, 12] },
          yFields: ["v"],
          colors: ["#f00"],
          showLegend: false,
          showValues,
          valueFormatter: (v) => "$" + Number(v).toLocaleString("en-US"),
        },
        stacked,
      ) as unknown as { grid: { right: number } }
    ).grid;

  test("the right margin fits the widest label", () => {
    expect(grid(true).right).toBe("$7,450,000".length * 7 + 8);
  });

  test("without showValues the margin is 24", () => {
    expect(grid(false).right).toBe(24);
  });

  test("stacked labels sit inside, margin stays 24", () => {
    expect(grid(true, true).right).toBe(24);
  });
});

describe("horizontal bar row labels", () => {
  test("row labels hide the ones that overlap", () => {
    const option = buildHorizontalBarOption(
      {
        xData: ["A", "B"],
        yDataMap: { v: [1, 2] },
        yFields: ["v"],
        colors: ["#f00"],
        showLegend: false,
        chartWidth: 400,
      },
      false,
    ) as unknown as { yAxis: { axisLabel: { hideOverlap?: boolean } } };
    expect(option.yAxis.axisLabel.hideOverlap).toBe(true);
  });
});

describe("time axis tick labels", () => {
  test("a time axis hides labels that overlap", () => {
    const option = cartesian({
      chartType: "line",
      isTimeSeries: true,
      xData: [1735689600000, 1735776000000],
      yFields: ["a"],
      yDataMap: { a: [1, 2] },
    }) as unknown as { xAxis: { type: string; axisLabel: object } };
    expect(option.xAxis.type).toBe("time");
    expect(option.xAxis.axisLabel).toMatchObject({
      show: true,
      hideOverlap: true,
    });
  });

  test("day ticks name the month instead of a bare day or the year", () => {
    const day = (d: number) => new Date(2026, 0, d).getTime();
    const option = cartesian({
      chartType: "line",
      isTimeSeries: true,
      xData: [day(1), day(10)],
      yFields: ["a"],
      yDataMap: { a: [1, 2] },
    }) as unknown as {
      xAxis: { axisLabel: { formatter: (v: number) => string } };
    };
    const format = option.xAxis.axisLabel.formatter;
    expect(format(day(1))).toBe("Jan 1, 2026");
    expect(format(day(2))).toBe("Jan 2");
    expect(format(new Date(2026, 0, 2, 14).getTime())).toBe("14:00");
  });

  test("ticks seconds apart keep their seconds", () => {
    const option = cartesian({
      chartType: "line",
      isTimeSeries: true,
      xData: [
        new Date(2026, 0, 2, 12, 0, 1).getTime(),
        new Date(2026, 0, 2, 12, 0, 9).getTime(),
      ],
      yFields: ["a"],
      yDataMap: { a: [1, 2] },
    }) as unknown as {
      xAxis: { axisLabel: { formatter: (v: number) => string } };
    };
    const format = option.xAxis.axisLabel.formatter;
    expect(format(new Date(2026, 0, 2, 12, 0, 1).getTime())).toBe("12:00:01");
    expect(format(new Date(2026, 0, 2, 12, 0, 9).getTime())).toBe("12:00:09");
    expect(format(new Date(2026, 0, 2, 12, 0, 0).getTime())).toBe("12:00");
  });

  test("a long span keeps month and year ticks short", () => {
    const option = cartesian({
      chartType: "line",
      isTimeSeries: true,
      xData: [new Date(2025, 0, 1).getTime(), new Date(2026, 5, 1).getTime()],
      yFields: ["a"],
      yDataMap: { a: [1, 2] },
    }) as unknown as {
      xAxis: { axisLabel: { formatter: (v: number) => string } };
    };
    const format = option.xAxis.axisLabel.formatter;
    expect(format(new Date(2026, 0, 1).getTime())).toBe("2026");
    expect(format(new Date(2026, 1, 1).getTime())).toBe("Feb");
    expect(format(new Date(2026, 1, 15).getTime())).toBe("Feb 15");
  });

  test("a series of 200k timestamps builds without overflowing", () => {
    const xData = Array.from({ length: 200_000 }, (_, i) => 1735689600000 + i);
    const option = cartesian({
      chartType: "line",
      isTimeSeries: true,
      xData,
      yFields: ["a"],
      yDataMap: { a: xData.map(() => 1) },
    }) as unknown as {
      xAxis: { axisLabel: { formatter: (v: number) => string } };
    };
    expect(typeof option.xAxis.axisLabel.formatter).toBe("function");
  });

  test("a category axis is not affected", () => {
    const label = (
      cartesian().xAxis as { axisLabel: { hideOverlap?: boolean } }
    ).axisLabel;
    expect(label.hideOverlap).toBeUndefined();
  });
});

describe("scatter point labels", () => {
  test("showValues on a scatter hides overlapping labels", () => {
    const option = cartesian({
      chartType: "scatter",
      showValues: true,
      xData: [1, 2, 3],
      yFields: ["a"],
      yDataMap: { a: [1, 2, 3] },
    });
    expect(option.series[0].labelLayout).toEqual({ hideOverlap: true });
  });
});

describe("scatter x ticks", () => {
  const scatter = (xs: number[]) =>
    cartesian({
      chartType: "scatter",
      xData: xs,
      xField: "seats",
      yFields: ["a"],
      yDataMap: { a: xs.map(() => 1) },
      axisValueFormatter: (v) => "c" + v,
    }) as unknown as {
      xAxis: { axisLabel: { formatter?: (v: number) => string } };
    };

  test("large x values get the compact axis format", () => {
    expect(scatter([1000000, 9000000]).xAxis.axisLabel.formatter?.(2e6)).toBe(
      "c2000000",
    );
  });

  test("small x values (years) keep their digits", () => {
    expect(scatter([2019, 2024]).xAxis.axisLabel.formatter).toBeUndefined();
  });
});

describe("scatter x axis name and legend", () => {
  const scatter = (yFields: string[]) =>
    cartesian({
      chartType: "scatter",
      v3: true,
      xData: [1, 2],
      xField: "seats",
      yFields,
      yDataMap: Object.fromEntries(yFields.map((f) => [f, [1, 2]])),
    }) as unknown as { grid: { bottom: unknown } };

  test("the name gets its own band above the legend row", () => {
    expect(scatter(["a", "b"]).grid.bottom).toBe(36 + 40);
  });

  test("without a legend the name still has room", () => {
    expect(scatter(["a"]).grid.bottom).toBe(40);
  });
});

describe("scatter y axis name", () => {
  const scatter = (field: string, ys: number[], axisValueFormatter?: never) =>
    cartesian({
      chartType: "scatter",
      v3: true,
      xData: ys.map((_, i) => i),
      xField: "x",
      yFields: [field],
      yDataMap: { [field]: ys },
      chartHeight: 240,
      axisValueFormatter,
    }) as unknown as {
      grid: { left: unknown };
      yAxis: {
        nameGap: number;
        nameTruncate?: { maxWidth: number };
      };
    };

  test("the gap clears the widest tick label", () => {
    const wide = scatter("churn", [10, 1234567]).yAxis.nameGap;
    const narrow = scatter("churn", [1, 4]).yAxis.nameGap;
    expect(wide).toBeGreaterThan(narrow);
    expect(narrow).toBe(1 * 7 + 16);
  });

  test("a long name is truncated to 60% of the height", () => {
    const axis = scatter("net_revenue_retention_pct", [1, 2]).yAxis;
    expect(axis.nameTruncate?.maxWidth).toBe(144);
  });

  test("the left margin leaves room for the name", () => {
    expect(scatter("churn", [1, 2]).grid.left).toBe(28);
  });
});

describe("value label formatter", () => {
  const label = (o: Option) =>
    o.series[0].label as { formatter: (p: { value: unknown }) => string };

  test("labels use valueLabelFormatter before the tick formatter", () => {
    const option = cartesian({
      showValues: true,
      axisValueFormatter: (v) => "tick " + v,
      valueLabelFormatter: (v) => "label " + v,
    });
    expect(label(option).formatter({ value: 5 })).toBe("label 5");
  });

  test("without one, labels fall back to the tick formatter", () => {
    const option = cartesian({
      showValues: true,
      axisValueFormatter: (v) => "tick " + v,
    });
    expect(label(option).formatter({ value: 5 })).toBe("tick 5");
  });
});

describe("stacked tooltip total", () => {
  test("the total is free of float noise", () => {
    const option = cartesian({
      stacked: true,
      yDataMap: { a: [0.1], b: [0.2] },
      xData: ["A"],
      yFields: ["a", "b"],
      valueFormatter: (v) => v + "%",
    });
    const formatter = (
      option.tooltip as {
        formatter: (p: unknown) => string;
      }
    ).formatter;
    const html = formatter([
      { seriesIndex: 0, seriesName: "A", value: 0.1, axisValueLabel: "A" },
      { seriesIndex: 1, seriesName: "B", value: 0.2, axisValueLabel: "A" },
      { seriesIndex: 1, seriesName: "C", value: 1.1, axisValueLabel: "A" },
    ]);
    expect(html).toContain("Total: 1.4%");
    expect(html).not.toContain("1.4000000000000001");
  });
});

describe("bar rounding", () => {
  type Item =
    | number
    | { value: number; itemStyle?: { borderRadius?: number[] } };
  const radius = (s: Series, i: number) => {
    const item = (s.data as Item[])[i];
    return typeof item === "object" ? item.itemStyle?.borderRadius : undefined;
  };
  const seriesRadius = (s: Series) =>
    (s.itemStyle as { borderRadius: number[] }).borderRadius;

  test("a stack rounds only its outermost segment", () => {
    const option = cartesian({
      stacked: true,
      yFields: ["a", "b", "c"],
      yDataMap: { a: [10, 10], b: [20, 0], c: [30, 5] },
    });
    // Series radius is square; the top segment of each column is rounded.
    expect(option.series.map(seriesRadius)).toEqual([
      [0, 0, 0, 0],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
    ]);
    expect(radius(option.series[2], 0)).toEqual([4, 4, 0, 0]);
    expect(radius(option.series[1], 0)).toBeUndefined();
    expect(radius(option.series[0], 0)).toBeUndefined();
  });

  test("a zero or missing top segment hands the radius to the one below", () => {
    const option = cartesian({
      stacked: true,
      yFields: ["a", "b", "c"],
      yDataMap: { a: [10], b: [20], c: [0] },
      xData: ["A"],
    });
    expect(radius(option.series[1], 0)).toEqual([4, 4, 0, 0]);
    expect(radius(option.series[2], 0)).toBeUndefined();
  });

  test("a negative bar is rounded at its far end", () => {
    const option = cartesian({
      yFields: ["a"],
      yDataMap: { a: [40, -25, 15] },
    });
    expect(seriesRadius(option.series[0])).toEqual([4, 4, 0, 0]);
    expect(radius(option.series[0], 1)).toEqual([0, 0, 4, 4]);
    expect(radius(option.series[0], 0)).toBeUndefined();
  });

  test("a mixed-sign stack rounds the outer end on each side", () => {
    const option = cartesian({
      stacked: true,
      yFields: ["a", "b", "c"],
      xData: ["A"],
      yDataMap: { a: [10], b: [-5], c: [-7] },
    });
    expect(radius(option.series[0], 0)).toEqual([4, 4, 0, 0]);
    expect(radius(option.series[1], 0)).toBeUndefined();
    expect(radius(option.series[2], 0)).toEqual([0, 0, 4, 4]);
  });

  test("horizontal bars round the right end, or the left for negatives", () => {
    const option = buildHorizontalBarOption(
      {
        xData: ["A", "B"],
        yDataMap: { a: [4, -4], b: [3, 2] },
        yFields: ["a", "b"],
        colors: ["#f00", "#0f0"],
        showLegend: true,
      },
      true,
    ) as unknown as { series: Series[] };
    expect(radius(option.series[1], 0)).toEqual([0, 4, 4, 0]);
    expect(radius(option.series[0], 1)).toEqual([4, 0, 0, 4]);
  });

  test("an unstacked positive bar keeps the series radius", () => {
    const option = cartesian();
    expect(seriesRadius(option.series[0])).toEqual([4, 4, 0, 0]);
    expect(option.series[0].data).toEqual([1, 2, 3]);
  });

  test("a series radius from options removes the per-item radii", () => {
    const built = cartesian({ yFields: ["a"], yDataMap: { a: [4, -4] } });
    const merged = mergeChartOptions(
      built,
      {
        series: [{ itemStyle: { borderRadius: 0 } }],
      },
      true,
    ) as unknown as Option;
    expect(radius(merged.series[0], 1)).toBeUndefined();
    expect(seriesRadius(merged.series[0])).toBe(0 as unknown as number[]);
  });
});

describe("options patches replace component lists", () => {
  test("an empty series list removes every built series", () => {
    const built = cartesian();
    expect(built.series).toHaveLength(2);
    const merged = mergeChartOptions(
      built,
      {
        series: [],
      },
      true,
    ) as unknown as Option;
    expect(merged.series).toEqual([]);
  });

  test("a patch with fewer entries keeps the rest of the built list", () => {
    const merged = mergeChartOptions(
      cartesian(),
      {
        series: [{ name: "first" }],
      },
      true,
    ) as unknown as Option;
    expect(merged.series).toHaveLength(2);
    expect(merged.series[0].name).toBe("first");
  });
});

describe("bars clipped by the axis max", () => {
  type Item =
    | number
    | { value: number; itemStyle?: { borderRadius?: number[] } };
  const merged = (patch: Record<string, unknown>) =>
    mergeChartOptions(
      cartesian({ yFields: ["a"], yDataMap: { a: [40, 64, 88] } }),
      patch,
      true,
    ) as unknown as Option;
  const radius = (o: Option, i: number) => {
    const item = (o.series[0].data as Item[])[i];
    return typeof item === "object" ? item.itemStyle?.borderRadius : undefined;
  };

  test("a bar past a fixed axis max gets a square end", () => {
    const option = merged({ yAxis: { max: 60 } });
    expect(radius(option, 0)).toBeUndefined();
    expect(radius(option, 1)).toEqual([0, 0, 0, 0]);
    expect(radius(option, 2)).toEqual([0, 0, 0, 0]);
  });

  test("without a fixed max every bar keeps its rounded end", () => {
    const option = merged({});
    expect(radius(option, 2)).toBeUndefined();
  });

  test("a stack segment that crosses the max is the square one", () => {
    const built = cartesian({
      stacked: true,
      yFields: ["a", "b"],
      xData: ["A"],
      yDataMap: { a: [40], b: [40] },
    });
    const option = mergeChartOptions(
      built,
      {
        yAxis: { max: 60 },
      },
      true,
    ) as unknown as Option;
    const top = (option.series[1].data as Item[])[0];
    expect(typeof top === "object" && top.itemStyle?.borderRadius).toEqual([
      0, 0, 0, 0,
    ]);
  });

  test("horizontal bars past the x axis max get a square end", () => {
    const built = buildHorizontalBarOption(
      {
        xData: ["A"],
        yDataMap: { a: [88] },
        yFields: ["a"],
        colors: ["#f00"],
        showLegend: false,
      },
      false,
    );
    const option = mergeChartOptions(
      built,
      {
        xAxis: { max: 60 },
      },
      true,
    ) as unknown as Option;
    const item = (option.series[0].data as Item[])[0];
    expect(typeof item === "object" && item.itemStyle?.borderRadius).toEqual([
      0, 0, 0, 0,
    ]);
  });
});

describe("rotated label interval", () => {
  test("every nth rotated label is drawn, n from the slot width", () => {
    const many = Array.from({ length: 100 }, (_, i) => `Category ${i}`);
    const option = cartesian({
      xData: many,
      yDataMap: { a: many.map((_, i) => i) },
      yFields: ["a"],
      chartWidth: 600,
    }) as unknown as { xAxis: { axisLabel: { interval: number } } };
    // slot 4.8 px: 18 / 4.8 -> every 4th label.
    expect(option.xAxis.axisLabel.interval).toBe(3);
  });
});

describe("ticks of a narrow horizontal axis", () => {
  const split = (chartWidth: number) =>
    (
      buildHorizontalBarOption(
        {
          xData: ["A"],
          yDataMap: { v: [9000000] },
          yFields: ["v"],
          colors: ["#f00"],
          showLegend: false,
          chartWidth,
          valueFormatter: (v) => "$" + Number(v).toLocaleString("en-US"),
        },
        false,
      ) as unknown as { xAxis: { splitNumber?: number } }
    ).xAxis.splitNumber;

  test("a narrow chart gets fewer ticks for full-number labels", () => {
    expect(split(280)).toBe(2);
  });

  test("a wide chart keeps the default tick count", () => {
    expect(split(900)).toBeUndefined();
  });
});

describe("row label interval", () => {
  const interval = (rows: number, chartHeight: number) => {
    const xData = Array.from({ length: rows }, (_, i) => `Row ${i}`);
    return (
      buildHorizontalBarOption(
        {
          xData,
          yDataMap: { v: xData.map((_, i) => i) },
          yFields: ["v"],
          colors: ["#f00"],
          showLegend: false,
          chartHeight,
        },
        false,
      ) as unknown as { yAxis: { axisLabel: { interval?: number } } }
    ).yAxis.axisLabel.interval;
  };

  test("30 rows in 360 px draw every other label", () => {
    // (360 - 56) / 30 = 10 px a row; 16 / 10 -> every 2nd label.
    expect(interval(30, 360)).toBe(1);
  });

  test("rows with room keep every label", () => {
    expect(interval(6, 360)).toBeUndefined();
  });
});
