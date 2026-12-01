import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";

import { AreaChart } from "../area";
import { BarChart } from "../bar";
import { LineChart } from "../line";
import { RadarChart } from "../radar";
import { chartOption, installEChartsEnv } from "./helpers/echarts-env";

beforeAll(installEChartsEnv);
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const rows = [
  { month: "Jan", revenue: 100 },
  { month: "Feb", revenue: 120 },
];

describe("chart-specific props (X8)", () => {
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

describe("smooth default (C24)", () => {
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

describe("default number format (C22)", () => {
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

describe("default accessible name (C27)", () => {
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

describe("combo chart renders (C33)", () => {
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

describe("many series (C18)", () => {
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
