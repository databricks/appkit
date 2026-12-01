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
  graphic?: unknown[];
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
