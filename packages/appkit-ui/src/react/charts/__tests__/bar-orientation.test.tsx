import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, test } from "vitest";

import { BaseChart } from "../base";
import type { ChartDefaults } from "../types";
import { chartOption, installEChartsEnv } from "./helpers/echarts-env";

beforeAll(installEChartsEnv);
afterEach(cleanup);

type AxisOption = { yAxis: { type: string }[] };

async function isHorizontal(
  data: Record<string, unknown>[],
  xKey: string,
  defaults?: ChartDefaults,
): Promise<boolean> {
  const { container } = render(
    <BaseChart
      data={data}
      chartType="bar"
      xKey={xKey}
      yKey="v"
      defaults={defaults}
    />,
  );
  await waitFor(() => expect(chartOption(container)).toBeDefined());
  const horizontal =
    chartOption<AxisOption>(container)?.yAxis[0].type === "category";
  cleanup();
  return horizontal;
}

const segments = ["Retail", "Online", "Partner"].map((segment, i) => ({
  segment,
  v: i + 1,
}));
const years = [2021, 2022, 2023].map((year, i) => ({ year, v: i + 1 }));
const manyLabels = Array.from({ length: 9 }, (_, i) => ({
  segment: `S${i}`,
  v: i,
}));
const longLabels = [
  { segment: "Consumer Electronics", v: 1 },
  { segment: "Home", v: 2 },
];
const days = [
  { day: "2026-01-01", v: 1 },
  { day: "2026-01-02", v: 2 },
];

describe("bar orientation without the prop (C12)", () => {
  test("today's rule: category labels horizontal, dates vertical", async () => {
    expect(await isHorizontal(segments, "segment")).toBe(true);
    expect(await isHorizontal(days, "day")).toBe(false);
  });

  test("v3: up to 7 short labels are vertical", async () => {
    expect(await isHorizontal(segments, "segment", "v3")).toBe(false);
  });

  test("v3: more than 7 labels or long labels are horizontal", async () => {
    expect(await isHorizontal(manyLabels, "segment", "v3")).toBe(true);
    expect(await isHorizontal(longLabels, "segment", "v3")).toBe(true);
  });

  test("v3: dates stay vertical", async () => {
    expect(await isHorizontal(days, "day", "v3")).toBe(false);
  });
});

describe("numeric x such as years (BAR-07)", () => {
  test("v3: years render vertical", async () => {
    expect(await isHorizontal(years, "year", "v3")).toBe(false);
  });
});
