import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";

import { buildRadarOption } from "../options";
import { RadarChart } from "../radar";
import { chartOption, installEChartsEnv } from "./helpers/echarts-env";

beforeAll(() => installEChartsEnv());
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

type RadarOption = {
  radar: {
    indicator: { name: string; max: number; axisLabel?: { show: boolean } }[];
  }[];
  series: { data: { name: string; value: (number | null)[] }[] }[];
};

async function radarOption(container: HTMLElement) {
  return waitFor(() => {
    const option = chartOption<RadarOption>(container);
    expect(option).toBeDefined();
    return option as RadarOption;
  });
}

const scores = [
  { metric: "speed", a: 72 },
  { metric: "power", a: 64 },
  { metric: "range", a: 91 },
];

describe("rim value (RAD-02)", () => {
  test("max sets the rim and the first spoke shows ring values", async () => {
    const { container } = render(
      <RadarChart data={scores} xKey="metric" yKey="a" max={100} />,
    );
    const option = await radarOption(container);
    const indicator = option.radar[0].indicator;
    expect(indicator.map((i) => i.max)).toEqual([100, 100, 100]);
    expect(indicator[0].axisLabel?.show).toBe(true);
    expect(indicator[1].axisLabel).toBeUndefined();
  });

  test("max per metric", () => {
    const opt = buildRadarOption(
      {
        xData: ["a", "b"],
        yDataMap: { v: [1, 2] },
        yFields: ["v"],
        colors: ["#111"],
        showLegend: false,
      },
      true,
      [10, 5],
    ) as unknown as RadarOption & { radar: RadarOption["radar"][number] };
    expect(opt.radar.indicator.map((i) => i.max)).toEqual([10, 5]);
  });
});
