import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, test } from "vitest";

import { AreaChart } from "../area";
import { LineChart } from "../line";
import { chartOption, installEChartsEnv } from "./helpers/echarts-env";

beforeAll(() => installEChartsEnv());
afterEach(() => cleanup());

type SparkOption = {
  xAxis: { show: boolean }[];
  yAxis: { show: boolean; scale: boolean }[];
  legend?: unknown[];
  grid: { left: number }[];
  series: { data: unknown[]; showSymbol?: boolean }[];
};

async function sparkOption(container: HTMLElement) {
  return waitFor(() => {
    const o = chartOption<SparkOption>(container);
    expect(o).toBeDefined();
    return o as SparkOption;
  });
}

describe("sparkline", () => {
  test("no axes or legend, fitted y range, 48 px tall", async () => {
    const { container } = render(
      <LineChart
        data={[
          { day: "Mon", a: 10, b: 1 },
          { day: "Tue", a: 12, b: 2 },
        ]}
        xKey="day"
        yKey={["a", "b"]}
        sparkline
      />,
    );
    const option = await sparkOption(container);
    expect(option.xAxis[0].show).toBe(false);
    expect(option.yAxis[0]).toMatchObject({ show: false, scale: true });
    expect(option.legend ?? []).toHaveLength(0);
    expect(option.grid[0].left).toBe(2);
    const box = container.querySelector<HTMLElement>("[role=img]");
    expect(box?.style.height).toBe("48px");
  });

  test("an area that crosses zero fills down to the bottom of the tile", async () => {
    const { container } = render(
      <AreaChart
        data={[
          { day: "Mon", a: 20 },
          { day: "Tue", a: -16 },
        ]}
        xKey="day"
        yKey="a"
        sparkline
      />,
    );
    const option = (await sparkOption(container)) as unknown as {
      series: { areaStyle?: { origin?: string } }[];
    };
    expect(option.series[0].areaStyle?.origin).toBe("start");
  });

  test("a stacked sparkline area keeps its stacked baseline", async () => {
    const { container } = render(
      <AreaChart
        data={[
          { day: "Mon", a: 20, b: 5 },
          { day: "Tue", a: -16, b: 3 },
        ]}
        xKey="day"
        yKey={["a", "b"]}
        stacked
        sparkline
      />,
    );
    const option = (await sparkOption(container)) as unknown as {
      series: { areaStyle?: { origin?: string } }[];
    };
    expect(option.series.map((s) => s.areaStyle?.origin)).toEqual([
      undefined,
      undefined,
    ]);
  });

  test("a missing day is a gap, not a drop to 0", async () => {
    const { container } = render(
      <AreaChart
        data={[
          { day: "Mon", a: 10 },
          { day: "Tue", a: null },
          { day: "Wed", a: 12 },
        ]}
        xKey="day"
        yKey="a"
        sparkline
      />,
    );
    const option = await sparkOption(container);
    expect(option.series[0].data[1]).toBeNull();
  });

  test("one point is visible", async () => {
    const { container } = render(
      <LineChart
        data={[{ day: "Mon", a: 10 }]}
        xKey="day"
        yKey="a"
        sparkline
      />,
    );
    const option = await sparkOption(container);
    expect(option.series[0].showSymbol).toBe(true);
  });
});
