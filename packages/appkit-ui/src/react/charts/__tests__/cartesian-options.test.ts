import { describe, expect, test } from "vitest";

import {
  buildCartesianOption,
  buildHorizontalBarOption,
  type CartesianContext,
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

describe("vertical stacked bars (C8)", () => {
  test("stacked applies a stack to vertical bar series", () => {
    const option = cartesian({ stacked: true });
    expect(option.series.map((s) => s.stack)).toEqual(["total", "total"]);
  });

  test("unstacked bars have no stack", () => {
    const option = cartesian();
    expect(option.series.map((s) => s.stack)).toEqual([undefined, undefined]);
  });
});

describe("horizontal bar row order (C13)", () => {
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
