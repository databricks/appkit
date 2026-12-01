import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";

import { buildPieOption } from "../options";
import { DonutChart, PieChart } from "../pie";
import { chartOption, installEChartsEnv } from "./helpers/echarts-env";

beforeAll(() => installEChartsEnv());
afterEach(() => cleanup());

type PieOption = {
  series: {
    data: { name: string; value: number | null }[];
    radius: unknown;
    center: unknown;
    minAngle?: number;
    label: { show: boolean };
  }[];
  legend?: { formatter?: unknown; type?: string }[];
  title?: unknown;
};

async function pieOption(container: HTMLElement) {
  return waitFor(() => {
    const option = chartOption<PieOption>(container);
    expect(option).toBeDefined();
    return option as PieOption;
  });
}

describe("negative values (PIE-01)", () => {
  test("show an error instead of dropping the slice", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { getByRole } = render(
      <PieChart
        data={[
          { seg: "A", v: 60 },
          { seg: "B", v: -20 },
          { seg: "C", v: 40 },
        ]}
        xKey="seg"
        yKey="v"
      />,
    );
    expect(getByRole("alert").textContent).toContain("negative");
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });
});

describe("nothing to draw (PIE-02)", () => {
  test("all-zero data shows the empty state", () => {
    const { getByText, container } = render(
      <DonutChart
        data={[
          { seg: "A", v: 0 },
          { seg: "B", v: 0 },
        ]}
        xKey="seg"
        yKey="v"
      />,
    );
    expect(getByText("No data")).toBeTruthy();
    expect(container.querySelector("canvas")).toBeNull();
  });

  test("an unknown yKey shows the key error", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { getByRole } = render(
      <PieChart data={[{ seg: "A", v: 1 }]} xKey="seg" yKey="value" />,
    );
    expect(getByRole("alert").textContent).toContain('yKey "value"');
    error.mockRestore();
  });

  test("a normal pie still renders", async () => {
    const { container } = render(
      <PieChart
        data={[
          { seg: "A", v: 1 },
          { seg: "B", v: 2 },
        ]}
        xKey="seg"
        yKey="v"
      />,
    );
    const option = await pieOption(container);
    expect(option.series[0].data).toHaveLength(2);
  });
});

const sevenSlices = [
  { seg: "A", v: 5 },
  { seg: "B", v: 40 },
  { seg: "C", v: 10 },
  { seg: "D", v: 30 },
  { seg: "E", v: 3 },
  { seg: "F", v: 2 },
  { seg: "G", v: 10 },
];

describe("v3 pie defaults (C17)", () => {
  test("largest first, the tail as Other, labels off, legend with share", async () => {
    const { container } = render(
      <PieChart data={sevenSlices} xKey="seg" yKey="v" defaults="v3" />,
    );
    const option = await pieOption(container);
    const series = option.series[0];
    expect(series.data.map((d) => d.name)).toEqual([
      "B",
      "D",
      "C",
      "G",
      "Other",
    ]);
    expect(series.data[4].value).toBe(10);
    expect(series.label.show).toBe(false);
    expect(series.center).toEqual(["50%", "44%"]);
    const formatter = option.legend?.[0].formatter as (name: string) => string;
    expect(formatter("B")).toBe("B  40  40%");
  });

  test("a v3 donut shows the total in the hole", async () => {
    const { container } = render(
      <DonutChart data={sevenSlices} xKey="seg" yKey="v" defaults="v3" />,
    );
    const option = await pieOption(container);
    const titles = option.title as { text: string }[];
    expect(titles.map((t) => t.text)).toContain("100");
  });

  test("without v3 nothing changes", async () => {
    const { container } = render(
      <PieChart data={sevenSlices} xKey="seg" yKey="v" />,
    );
    const option = await pieOption(container);
    expect(option.series[0].data.map((d) => d.name)).toEqual(
      sevenSlices.map((r) => r.seg),
    );
    expect(option.series[0].label.show).toBe(true);
  });
});

describe("small and zero slices (PIE-03)", () => {
  test("zero and null slices are not drawn; tiny slices keep their true size", async () => {
    const { container } = render(
      <PieChart
        data={[
          { seg: "Ok", v: 999 },
          { seg: "Failed", v: 1 },
          { seg: "Zero", v: 0 },
          { seg: "Null", v: null },
        ]}
        xKey="seg"
        yKey="v"
      />,
    );
    const option = await pieOption(container);
    expect(option.series[0].data.map((d) => d.name)).toEqual(["Ok", "Failed"]);
    expect(option.series[0].minAngle ?? 0).toBe(0);
  });
});

describe("hole radius (PIE-05)", () => {
  test("is clamped to 90% of the outer radius", async () => {
    const { container } = render(
      <DonutChart data={sevenSlices} xKey="seg" yKey="v" innerRadius={100} />,
    );
    const option = await pieOption(container);
    expect(option.series[0].radius).toEqual(["63%", "70%"]);
  });

  test("0 on a DonutChart draws a pie, unset gives 40", async () => {
    const zero = render(
      <DonutChart data={sevenSlices} xKey="seg" yKey="v" innerRadius={0} />,
    );
    expect((await pieOption(zero.container)).series[0].radius).toBe("70%");
    cleanup();
    const unset = render(<DonutChart data={sevenSlices} xKey="seg" yKey="v" />);
    expect((await pieOption(unset.container)).series[0].radius).toEqual([
      "40%",
      "70%",
    ]);
  });
});

describe("legend layout (PIE-06)", () => {
  const ctx = (over: Record<string, unknown>) => ({
    xData: ["Critical - customer facing outage", "Low"],
    yDataMap: { v: [3, 7] },
    yFields: ["v"],
    colors: ["#111", "#222"],
    showLegend: true,
    ...over,
  });
  type Built = {
    legend: { orient: string; textStyle: { width: number; overflow: string } };
    series: { center: string[] }[];
  };

  test("a wide chart gets a width-limited side legend and the pie centred in the rest", () => {
    const opt = buildPieOption(
      ctx({ chartWidth: 600, chartHeight: 300 }),
      "donut",
      undefined,
      false,
      "outside",
    ) as unknown as Built;
    expect(opt.legend.orient).toBe("vertical");
    expect(opt.legend.textStyle).toMatchObject({
      width: 150,
      overflow: "truncate",
    });
    expect(opt.series[0].center).toEqual(["65%", "50%"]);
  });

  test("a narrow chart puts the legend underneath", () => {
    const opt = buildPieOption(
      ctx({ chartWidth: 240, chartHeight: 240 }),
      "pie",
      undefined,
      false,
      "outside",
    ) as unknown as Built;
    expect(opt.legend.orient).toBe("horizontal");
    expect(opt.series[0].center).toEqual(["50%", "44%"]);
  });

  test("without a legend the pie is centred", () => {
    const opt = buildPieOption(
      ctx({ showLegend: false, chartWidth: 480 }),
      "donut",
      undefined,
      false,
      "outside",
    ) as unknown as Built;
    expect(opt.series[0].center).toEqual(["50%", "50%"]);
  });
});

describe("donut hole text (PIE-07)", () => {
  const big = [
    { seg: "A", v: 5_000_000 },
    { seg: "B", v: 4_700_000 },
  ];
  test("a total that does not fit the hole is compacted", () => {
    const opt = buildPieOption(
      {
        xData: big.map((r) => r.seg),
        yDataMap: { v: big.map((r) => r.v) },
        yFields: ["v"],
        colors: ["#111"],
        showLegend: false,
        chartWidth: 120,
        chartHeight: 120,
      },
      "donut",
      undefined,
      false,
      "outside",
      { centerLabel: true },
    ) as unknown as {
      title: { text: string; textStyle: { fontSize: number } }[];
    };
    expect(opt.title[0].text).toBe("9.7M");
    expect(opt.title[0].textStyle.fontSize).toBeGreaterThanOrEqual(11);
  });

  test("centerLabel text is shown on a DonutChart", async () => {
    const { container } = render(
      <DonutChart data={big} xKey="seg" yKey="v" centerLabel="Tickets" />,
    );
    const option = await pieOption(container);
    expect((option.title as { text: string }[]).map((t) => t.text)).toContain(
      "Tickets",
    );
  });
});

describe("pie P2 (PIE-P2)", () => {
  test("null and empty names are labelled, duplicates and extra yKeys warn", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { container } = render(
      <PieChart
        data={[
          { seg: null, v: 1, w: 9 },
          { seg: "", v: 2, w: 9 },
          { seg: "Dup", v: 3, w: 9 },
          { seg: "Dup", v: 4, w: 9 },
        ]}
        xKey="seg"
        yKey={["v", "w"]}
      />,
    );
    const option = await pieOption(container);
    expect(option.series[0].data.map((d) => d.name)).toEqual([
      "(null)",
      "(empty)",
      "Dup",
      "Dup",
    ]);
    expect(
      warn.mock.calls.some(([m]) => String(m).includes("first yKey")),
    ).toBe(true);
    warn.mockRestore();
  });

  test("inside labels contrast; legend clicks don't rescale", () => {
    const opt = buildPieOption(
      {
        xData: ["a", "b"],
        yDataMap: { v: [1, 2] },
        yFields: ["v"],
        colors: ["#111"],
        showLegend: true,
      },
      "pie",
      undefined,
      true,
      "inside",
    ) as unknown as {
      legend: { selectedMode: boolean };
      series: { label: { color: string } }[];
    };
    expect(opt.series[0].label.color).toBe("#fff");
    expect(opt.legend.selectedMode).toBe(false);
  });
});
