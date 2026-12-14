import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";

import { useAnalyticsQuery } from "../../hooks/use-analytics-query";
import { AreaChart } from "../area";
import { BarChart } from "../bar";
import { FALLBACK_COLORS_SEQUENTIAL } from "../constants";
import { LineChart } from "../line";
import { PieChart } from "../pie";
import { RadarChart } from "../radar";
import { chartOption, installEChartsEnv } from "./helpers/echarts-env";

vi.mock("../../hooks/use-analytics-query", () => ({
  useAnalyticsQuery: vi.fn(),
}));

beforeAll(installEChartsEnv);
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const rows = [
  { month: "Jan", revenue: 100 },
  { month: "Feb", revenue: 120 },
];

describe("chart-specific props", () => {
  test.each([
    ["LineChart", LineChart],
    ["AreaChart", AreaChart],
  ] as const)("%s accepts symbolSize", async (_name, Chart) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { container } = render(
      <Chart data={rows} xKey="month" yKey="revenue" symbolSize={3} />,
    );
    await waitFor(() => expect(chartOption(container)).toBeDefined());
    const option = chartOption<{ series: { symbolSize: number }[] }>(container);
    expect(option?.series[0].symbolSize).toBe(3);
    expect(warn.mock.calls.some((c) => String(c[0]).includes("ignores"))).toBe(
      false,
    );
  });

  test.each([
    ["LineChart", LineChart],
    ["AreaChart", AreaChart],
  ] as const)(
    "%s preserves deprecated horizontal orientation",
    async (_name, Chart) => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const { container } = render(
        <Chart
          data={rows}
          xKey="month"
          yKey="revenue"
          orientation="horizontal"
        />,
      );
      await waitFor(() => expect(chartOption(container)).toBeDefined());
      const option = chartOption<{
        series: { type: string }[];
        xAxis: { type: string }[];
        yAxis: { type: string }[];
      }>(container);
      expect(option?.series[0].type).toBe("bar");
      expect(option?.xAxis[0].type).toBe("value");
      expect(option?.yAxis[0].type).toBe("category");
      expect(
        warn.mock.calls.some((c) =>
          String(c[0]).includes("ignores `orientation`"),
        ),
      ).toBe(false);
    },
  );

  test("query chart forwards transformer to the data hook", async () => {
    vi.mocked(useAnalyticsQuery).mockReturnValue({
      data: rows,
      loading: false,
      error: null,
      errorCode: null,
      warehouseStatus: null,
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const transformer = vi.fn((input: Record<string, unknown>[]) =>
      input.slice(1),
    );
    const { container } = render(
      <LineChart
        queryKey="revenue"
        xKey="month"
        yKey="revenue"
        transformer={transformer}
      />,
    );
    await waitFor(() => expect(chartOption(container)).toBeDefined());
    expect(transformer).toHaveBeenCalledWith(rows);
    const option = chartOption<{ xAxis: { data: string[] }[] }>(container);
    expect(option?.xAxis[0].data).toEqual(["Feb"]);
    expect(
      warn.mock.calls.some((c) =>
        String(c[0]).includes("ignores `transformer`"),
      ),
    ).toBe(false);
  });

  test("query chart forwards v3 defaults for Arrow transformers", async () => {
    const { tableFromArrays } = await import("apache-arrow");
    const table = tableFromArrays({
      month: ["Jan", "Feb"],
      revenue: [100, 120],
    });
    vi.mocked(useAnalyticsQuery).mockReturnValue({
      data: table,
      loading: false,
      error: null,
      errorCode: null,
      warehouseStatus: null,
    });
    const transformer = vi.fn((input: Record<string, unknown>[]) => input);
    const { container } = render(
      <LineChart
        queryKey="revenue"
        xKey="month"
        yKey="revenue"
        defaults="v3"
        transformer={transformer}
      />,
    );
    await waitFor(() => expect(chartOption(container)).toBeDefined());
    expect(transformer).toHaveBeenCalledWith(rows);
  });

  test("line charts apply numeric sorting unless category type is explicit", async () => {
    const data = [
      { code: "10", value: 1 },
      { code: "9", value: 2 },
      { code: "02", value: 3 },
    ];
    const { container, rerender } = render(
      <LineChart data={data} xKey="code" yKey="value" />,
    );
    type Option = {
      xAxis: { data: unknown[] }[];
      series: { data: unknown[] }[];
    };
    await waitFor(() =>
      expect(chartOption<Option>(container)?.xAxis[0].data).toEqual([2, 9, 10]),
    );
    expect(chartOption<Option>(container)?.series[0].data).toEqual([3, 2, 1]);
    rerender(
      <LineChart data={data} xKey="code" yKey="value" xType="category" />,
    );
    await waitFor(() =>
      expect(chartOption<Option>(container)?.xAxis[0].data).toEqual([
        "10",
        "9",
        "02",
      ]),
    );
    expect(chartOption<Option>(container)?.series[0].data).toEqual([1, 2, 3]);
  });

  test("series and axis ids remain stable when data updates", async () => {
    const { container, rerender } = render(
      <LineChart
        data={rows}
        xKey="month"
        yKey="revenue"
        defaults="v3"
        options={{ series: [{ lineStyle: { width: 4 } }] }}
      />,
    );
    type Option = {
      series: { id: string; data: unknown[]; lineStyle: { width: number } }[];
      xAxis: { id: string }[];
      yAxis: { id: string }[];
    };
    await waitFor(() =>
      expect(chartOption<Option>(container)?.series[0].data).toHaveLength(2),
    );
    const before = chartOption<Option>(container);
    expect(before?.series[0].id).toMatch(/^appkit-series-/);
    expect(before?.xAxis[0].id).toMatch(/^appkit-xAxis-/);
    expect(before?.yAxis[0].id).toMatch(/^appkit-yAxis-/);
    expect(before?.series[0].lineStyle.width).toBe(4);
    rerender(
      <LineChart
        data={[...rows, { month: "Mar", revenue: 150 }]}
        xKey="month"
        yKey="revenue"
        defaults="v3"
        options={{ series: [{ lineStyle: { width: 4 } }] }}
      />,
    );
    await waitFor(() =>
      expect(chartOption<Option>(container)?.series[0].data).toHaveLength(3),
    );
    const after = chartOption<Option>(container);
    expect(after?.series[0].id).toBe(before?.series[0].id);
    expect(after?.xAxis[0].id).toBe(before?.xAxis[0].id);
    expect(after?.yAxis[0].id).toBe(before?.yAxis[0].id);
  });

  test("a prop the chart type ignores warns in development", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const props = { min: 0, yAxisKey: "x" } as Record<string, unknown>;
    render(
      <RadarChart
        data={[
          { metric: "Speed", a: 80 },
          { metric: "Power", a: 60 },
        ]}
        xKey="metric"
        yKey="a"
        {...props}
      />,
    );
    expect(
      warn.mock.calls.some((c) =>
        String(c[0]).includes("RadarChart ignores `min`, `yAxisKey`"),
      ),
    ).toBe(true);
  });
});

describe("smooth default", () => {
  test.each([
    [undefined, true],
    ["v3", false],
  ] as const)("defaults=%s smooths: %s", async (defaults, expected) => {
    const { container } = render(
      <LineChart data={rows} xKey="month" yKey="revenue" defaults={defaults} />,
    );
    await waitFor(() => expect(chartOption(container)).toBeDefined());
    const option = chartOption<{ series: { smooth: boolean }[] }>(container);
    expect(option?.series[0].smooth).toBe(expected);
  });

  test("an explicit smooth wins under v3", async () => {
    const { container } = render(
      <LineChart
        data={rows}
        xKey="month"
        yKey="revenue"
        defaults="v3"
        smooth
      />,
    );
    await waitFor(() => expect(chartOption(container)).toBeDefined());
    const option = chartOption<{ series: { smooth: boolean }[] }>(container);
    expect(option?.series[0].smooth).toBe(true);
  });
});

describe("default number format", () => {
  const big = [
    { month: "Jan", revenue: 15234567.891 },
    { month: "Feb", revenue: 18000000 },
  ];
  type Fmt = {
    yAxis: { axisLabel: { formatter?: (v: number) => string } }[];
    series: { tooltip?: { valueFormatter?: (v: unknown) => string } }[];
  };

  test("v3: compact ticks and full-value tooltips", async () => {
    const { container } = render(
      <LineChart data={big} xKey="month" yKey="revenue" defaults="v3" />,
    );
    await waitFor(() => expect(chartOption(container)).toBeDefined());
    const option = chartOption<Fmt>(container);
    expect(option?.yAxis[0].axisLabel.formatter?.(18000000)).toBe("18M");
    expect(option?.series[0].tooltip?.valueFormatter?.(15234567.891)).toBe(
      "15,234,567.89",
    );
  });

  test("without v3 ticks stay raw", async () => {
    const { container } = render(
      <LineChart data={big} xKey="month" yKey="revenue" />,
    );
    await waitFor(() => expect(chartOption(container)).toBeDefined());
    const option = chartOption<Fmt>(container);
    expect(option?.yAxis[0].axisLabel.formatter).toBeUndefined();
  });

  test("a valueFormatter wins under v3", async () => {
    const { container } = render(
      <LineChart
        data={big}
        xKey="month"
        yKey="revenue"
        defaults="v3"
        valueFormatter={(v) => "USD " + String(v)}
      />,
    );
    await waitFor(() => expect(chartOption(container)).toBeDefined());
    const option = chartOption<Fmt>(container);
    expect(option?.yAxis[0].axisLabel.formatter?.(5)).toBe("USD 5");
  });
});

describe("default accessible name", () => {
  test("built from the chart type and fields", () => {
    const { getByRole } = render(
      <LineChart data={rows} xKey="month" yKey="revenue" />,
    );
    expect(getByRole("img").getAttribute("aria-label")).toBe(
      "Line chart of revenue by month",
    );
  });

  test("uses the title when given", () => {
    const { getByRole } = render(
      <AreaChart data={rows} xKey="month" yKey="revenue" title="Revenue" />,
    );
    expect(getByRole("img").getAttribute("aria-label")).toBe(
      "Area chart: Revenue",
    );
  });

  test("an explicit ariaLabel wins", () => {
    const { getByRole } = render(
      <LineChart data={rows} xKey="month" yKey="revenue" ariaLabel="Trend" />,
    );
    expect(getByRole("img").getAttribute("aria-label")).toBe("Trend");
  });
});

describe("combo chart renders", () => {
  test("bars with a line on a second axis", async () => {
    const { container } = render(
      <BarChart
        data={[
          { month: "Jan", revenue: 100, margin_pct: 10 },
          { month: "Feb", revenue: 120, margin_pct: 12 },
        ]}
        xKey="month"
        yKey={["revenue", "margin_pct"]}
        orientation="vertical"
        series={{ margin_pct: { type: "line", axis: "right" } }}
      />,
    );
    await waitFor(() => expect(chartOption(container)).toBeDefined());
    const option = chartOption<{
      yAxis: unknown[];
      series: { type: string; yAxisIndex: number }[];
    }>(container);
    expect(option?.yAxis).toHaveLength(2);
    expect(option?.series.map((s) => s.type)).toEqual(["bar", "line"]);
    expect(option?.series[1].yAxisIndex).toBe(1);
  });
});

describe("many series", () => {
  const rows = ["Jan", "Feb"].map((month, m) => {
    const row: Record<string, unknown> = { month };
    for (let i = 1; i <= 12; i++) row[`s${i}`] = i + m;
    return row;
  });
  const keys = Array.from({ length: 12 }, (_, i) => `s${i + 1}`);

  test("the legend scrolls in one row and a warning says colors repeat", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { container } = render(
      <LineChart data={rows} xKey="month" yKey={keys} />,
    );
    const option = await waitFor(() => {
      const o = chartOption<{
        legend: { type: string }[];
        grid: { bottom: unknown }[];
      }>(container);
      expect(o).toBeDefined();
      return o as NonNullable<typeof o>;
    });
    expect(option.legend[0].type).toBe("scroll");
    expect(option.grid[0].bottom).toBe(36);
    expect(
      warn.mock.calls.some(([m]) => String(m).includes("colors repeat")),
    ).toBe(true);
    warn.mockRestore();
  });
});

describe('colorPalette="sequential" on pies', () => {
  test("sampling counts the drawn slices, not the input rows", async () => {
    const rows = Array.from({ length: 10 }, (_, i) => ({
      c: `s${i}`,
      v: i < 2 ? 5 : 0,
    }));
    const { container } = render(
      <PieChart data={rows} xKey="c" yKey="v" colorPalette="sequential" />,
    );
    await waitFor(() => expect(chartOption(container)).toBeDefined());
    const option = chartOption<{ color: string[] }>(container);
    expect(option?.color).toEqual([
      FALLBACK_COLORS_SEQUENTIAL[2],
      FALLBACK_COLORS_SEQUENTIAL[7],
    ]);
  });

  test("a non-finite value is not a slice", async () => {
    const rows = [
      { c: "a", v: Infinity },
      { c: "b", v: 5 },
      { c: "c", v: 5 },
    ];
    const { container } = render(
      <PieChart data={rows} xKey="c" yKey="v" colorPalette="sequential" />,
    );
    await waitFor(() => expect(chartOption(container)).toBeDefined());
    const option = chartOption<{ color: string[] }>(container);
    expect(option?.color).toEqual([
      FALLBACK_COLORS_SEQUENTIAL[2],
      FALLBACK_COLORS_SEQUENTIAL[7],
    ]);
  });
});

describe('colorPalette="sequential" on series', () => {
  test("series skip the ramp steps next to the background", async () => {
    const { container } = render(
      <BarChart
        data={[{ c: "A", a: 1, b: 2, d: 3 }]}
        xKey="c"
        yKey={["a", "b", "d"]}
        colorPalette="sequential"
      />,
    );
    await waitFor(() => expect(chartOption(container)).toBeDefined());
    const option = chartOption<{ color: string[] }>(container);
    expect(option?.color).toEqual([
      FALLBACK_COLORS_SEQUENTIAL[2],
      FALLBACK_COLORS_SEQUENTIAL[5],
      FALLBACK_COLORS_SEQUENTIAL[7],
    ]);
  });
});
