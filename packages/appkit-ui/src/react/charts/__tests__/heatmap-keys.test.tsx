import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";

import { HeatmapChart } from "../heatmap";
import { normalizeHeatmapData } from "../normalize";
import { chartOption, installEChartsEnv } from "./helpers/echarts-env";

beforeAll(() => installEChartsEnv());
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const rows = [
  { hour: 9, day: "Mon", orders: 4 },
  { hour: 10, day: "Tue", orders: 7 },
];

describe("heatmap keys (HM-02)", () => {
  test("yKey used as the row dimension is reported", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { getByRole } = render(
      <HeatmapChart data={rows} xKey="hour" yKey="day" />,
    );
    expect(getByRole("alert").textContent).toContain("holds text");
  });

  test("a mistyped yAxisKey is reported", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { getByRole } = render(
      <HeatmapChart data={rows} xKey="hour" yAxisKey="dya" yKey="orders" />,
    );
    expect(getByRole("alert").textContent).toContain('yAxisKey "dya"');
  });

  test("columnKey, rowKey and valueKey name the three roles", async () => {
    const { container } = render(
      <HeatmapChart
        data={rows}
        columnKey="hour"
        rowKey="day"
        valueKey="orders"
      />,
    );
    const option = await waitFor(() => {
      const o = chartOption<{
        xAxis: { data: unknown[] }[];
        yAxis: { data: unknown[] }[];
      }>(container);
      expect(o).toBeDefined();
      return o as NonNullable<typeof o>;
    });
    expect(option.xAxis[0].data).toEqual([9, 10]);
    expect(option.yAxis[0].data).toEqual(["Mon", "Tue"]);
  });

  test("without keys the value is the numeric column, not the third one", () => {
    const norm = normalizeHeatmapData(
      [{ orders: 4, day: "Mon", hour_label: "9am" }],
      undefined,
      undefined,
      undefined,
    );
    expect(norm.yFields).toEqual(["orders"]);
    expect(norm.xField).toBe("day");
  });
});

describe("diverging heatmap (HM-04)", () => {
  test("the color scale is centred on zero", async () => {
    const { container } = render(
      <HeatmapChart
        data={[
          { d: "Mon", h: 1, delta: -40 },
          { d: "Tue", h: 1, delta: 10 },
        ]}
        xKey="h"
        yAxisKey="d"
        yKey="delta"
        colorPalette="diverging"
      />,
    );
    const option = await waitFor(() => {
      const o = chartOption<{ visualMap: { min: number; max: number }[] }>(
        container,
      );
      expect(o).toBeDefined();
      return o as NonNullable<typeof o>;
    });
    expect(option.visualMap[0]).toMatchObject({ min: -40, max: 40 });
  });
});

describe("heatmap P2 (HEATMAP-P2)", () => {
  async function visualMap(container: HTMLElement) {
    return waitFor(() => {
      const o = chartOption<{
        visualMap: { min: number; max: number; inRange: { color: string[] } }[];
      }>(container);
      expect(o).toBeDefined();
      return (o as NonNullable<typeof o>).visualMap[0];
    });
  }

  test("all-equal values get a padded scale", async () => {
    const { container } = render(
      <HeatmapChart
        data={[
          { d: "Mon", h: 1, n: 7 },
          { d: "Tue", h: 1, n: 7 },
        ]}
        xKey="h"
        yAxisKey="d"
        yKey="n"
      />,
    );
    expect(await visualMap(container)).toMatchObject({ min: 6, max: 8 });
  });

  test("a categorical palette falls back to sequential with a warning", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const props = { data: rows, xKey: "hour", yAxisKey: "day", yKey: "orders" };
    const cat = render(<HeatmapChart {...props} colorPalette="categorical" />);
    const seq = render(<HeatmapChart {...props} colorPalette="sequential" />);
    const a = await visualMap(cat.container);
    const b = await visualMap(seq.container);
    expect(a.inRange.color).toEqual(b.inRange.color);
    expect(warn).toHaveBeenCalled();
  });
});
