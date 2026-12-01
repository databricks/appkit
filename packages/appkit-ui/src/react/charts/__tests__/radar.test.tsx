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

describe("values a radar can't draw (RAD-04)", () => {
  test("negative values show an error", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { getByRole } = render(
      <RadarChart
        data={[
          { metric: "a", v: -3 },
          { metric: "b", v: -1 },
        ]}
        xKey="metric"
        yKey="v"
      />,
    );
    expect(getByRole("alert").textContent).toContain("negative");
  });

  test("all zeros show the empty state", () => {
    const { getByText } = render(
      <RadarChart
        data={[
          { metric: "a", v: 0 },
          { metric: "b", v: 0 },
        ]}
        xKey="metric"
        yKey="v"
      />,
    );
    expect(getByText("No data")).toBeTruthy();
  });
});

describe("one row per entity (RAD-06)", () => {
  test("metrics turns entity rows into spokes and polygons", async () => {
    const { container } = render(
      <RadarChart
        data={[
          { team: "Red", speed: 70, power: 50, range: 90 },
          { team: "Blue", speed: 40, power: 80, range: 60 },
        ]}
        xKey="team"
        metrics={["speed", "power", "range"]}
      />,
    );
    const option = await radarOption(container);
    expect(option.radar[0].indicator.map((i) => i.name)).toEqual([
      "speed",
      "power",
      "range",
    ]);
    expect(option.series[0].data.map((d) => d.name)).toEqual(["Red", "Blue"]);
    expect(option.series[0].data[1].value).toEqual([40, 80, 60]);
  });

  test("an unknown metric is reported", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { getByRole } = render(
      <RadarChart
        data={[{ team: "Red", speed: 70 }]}
        xKey="team"
        metrics={["speed", "power"]}
      />,
    );
    expect(getByRole("alert").textContent).toContain('metrics "power"');
  });
});

describe("narrow radar (RAD-08)", () => {
  test("names are truncated to their space and the radius fills the rest", () => {
    const opt = buildRadarOption(
      {
        xData: [
          "Customer satisfaction score",
          "Net revenue retention",
          "Uptime",
        ],
        yDataMap: { v: [1, 2, 3] },
        yFields: ["v"],
        colors: ["#111"],
        showLegend: false,
        chartWidth: 280,
        chartHeight: 240,
      },
      true,
    ) as unknown as {
      radar: { radius: number; axisName: { width: number; overflow: string } };
    };
    expect(opt.radar.axisName).toMatchObject({
      width: 70,
      overflow: "truncate",
    });
    expect(opt.radar.radius).toBe(58);
  });
});

describe("dark theme (RAD-09)", () => {
  test("ring bands use the theme grid color", () => {
    const grid = "hsla(240, 4%, 20%, 1)";
    const opt = buildRadarOption(
      {
        xData: ["a", "b", "c"],
        yDataMap: { v: [1, 2, 3] },
        yFields: ["v"],
        colors: ["#111"],
        showLegend: false,
        ui: {
          axisLabel: "#aaa",
          axisTitle: "#eee",
          grid,
          tooltipBg: "#000",
        },
      },
      true,
    ) as unknown as {
      radar: { splitArea: { areaStyle: { color: string[] } } };
    };
    expect(opt.radar.splitArea.areaStyle.color).toEqual([grid, "transparent"]);
  });
});

describe("radar P2 (RADAR-P2)", () => {
  test("a polygon keeps its color when another series is removed", async () => {
    const rows = [
      { metric: "a", x: 1, y: 2 },
      { metric: "b", x: 3, y: 4 },
    ];
    const colors = ["#111111", "#222222", "#333333"];
    const { container, rerender } = render(
      <RadarChart
        data={rows}
        xKey="metric"
        yKey={["x", "y"]}
        colors={colors}
      />,
    );
    const colorOf = async (name: string) =>
      waitFor(() => {
        const o = chartOption<{
          series: { data: { name: string; itemStyle: { color: string } }[] }[];
        }>(container);
        const item = o?.series[0].data.find((d) => d.name === name);
        expect(item).toBeDefined();
        return item?.itemStyle.color;
      });
    expect(await colorOf("Y")).toBe("#222222");
    rerender(
      <RadarChart data={rows} xKey="metric" yKey={["y"]} colors={colors} />,
    );
    await waitFor(async () => {
      const o = chartOption<{ series: { data: unknown[] }[] }>(container);
      expect(o?.series[0].data).toHaveLength(1);
    });
    expect(await colorOf("Y")).toBe("#222222");
  });
});
