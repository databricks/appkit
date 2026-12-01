import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";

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
