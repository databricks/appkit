/**
 * Mount tests for BaseChart with the modular ECharts build.
 *
 * `base.tsx` imports from `echarts/core` and registers only the chart types,
 * components, and renderer that the option builders use. ECharts does NOT
 * throw when a series type or component is missing from the registration —
 * it logs an error like "Series heatmap is used but not imported" and renders
 * nothing. These tests mount every chart family and assert no such error is
 * emitted, so a missing registration fails the suite instead of silently
 * producing blank charts.
 */
import { cleanup, render, waitFor } from "@testing-library/react";
import * as echarts from "echarts/core";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";

import { BaseChart } from "../base";
import type { ChartType } from "../types";

// ----------------------------------------------------------------------------
// jsdom canvas stub: ECharts' CanvasRenderer needs a 2D context, which jsdom
// does not implement. A Proxy that no-ops every method (and returns a metrics
// object for measureText) is enough for ECharts to lay out and "paint".
// ----------------------------------------------------------------------------
beforeAll(() => {
  // jsdom doesn't implement window.matchMedia, which the chart theme hook
  // reads to track color-scheme changes.
  if (!window.matchMedia) {
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      value: (query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      }),
    });
  }

  const contextStub = new Proxy(
    {},
    {
      get(target: Record<string, unknown>, prop: string) {
        if (prop === "measureText") {
          return () => ({ width: 10 });
        }
        if (
          prop === "createLinearGradient" ||
          prop === "createRadialGradient"
        ) {
          return () => ({ addColorStop: () => {} });
        }
        if (!(prop in target)) {
          target[prop] = vi.fn();
        }
        return target[prop];
      },
      set() {
        return true;
      },
    },
  );

  Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
    writable: true,
    value: () => contextStub,
  });
});

const registrationErrors: string[] = [];

function captureRegistrationIssues(...args: unknown[]) {
  const message = args.map(String).join(" ");
  // Matches ECharts messages such as:
  //   "Series heatmap is used but not imported."
  //   "Component visualMap is used but not imported."
  //   "Renderer 'canvas' is not imported."
  //   "Specified `grid.containLabel` but no `use(LegacyGridContainLabel)`"
  if (/not (imported|exists|registered)|no `?use\(/i.test(message)) {
    registrationErrors.push(message);
  }
}

beforeEach(() => {
  registrationErrors.length = 0;
  vi.spyOn(console, "error").mockImplementation(captureRegistrationIssues);
  vi.spyOn(console, "warn").mockImplementation(captureRegistrationIssues);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const cartesianData = [
  { month: "Jan", revenue: 100, cost: 60 },
  { month: "Feb", revenue: 120, cost: 70 },
  { month: "Mar", revenue: 90, cost: 50 },
];

const scatterData = [
  { spend: 10, revenue: 100, cost: 60 },
  { spend: 20, revenue: 120, cost: 70 },
  { spend: 30, revenue: 90, cost: 50 },
];

const heatmapData = [
  { day: "Mon", hour: "9am", value: 3 },
  { day: "Mon", hour: "10am", value: 7 },
  { day: "Tue", hour: "9am", value: 5 },
  { day: "Tue", hour: "10am", value: 1 },
];

describe("BaseChart ECharts registration", () => {
  const cartesianTypes: ChartType[] = ["line", "area", "bar", "scatter"];

  test.each(cartesianTypes)(
    "renders %s chart without missing-registration errors",
    async (chartType) => {
      // A scatter needs a numeric x; the others plot months.
      const isScatter = chartType === "scatter";
      const { container } = render(
        <BaseChart
          data={isScatter ? scatterData : cartesianData}
          chartType={chartType}
          xKey={isScatter ? "spend" : "month"}
          yKey={["revenue", "cost"]}
          title="Test"
        />,
      );

      await waitFor(() =>
        expect(container.querySelector("canvas")).not.toBeNull(),
      );
      expect(registrationErrors).toEqual([]);
    },
  );

  test("renders horizontal bar chart without missing-registration errors", async () => {
    const { container } = render(
      <BaseChart
        data={cartesianData}
        chartType="bar"
        xKey="month"
        yKey="revenue"
        orientation="horizontal"
      />,
    );

    await waitFor(() =>
      expect(container.querySelector("canvas")).not.toBeNull(),
    );
    expect(registrationErrors).toEqual([]);
  });

  test.each(["pie", "donut"] as ChartType[])(
    "renders %s chart without missing-registration errors",
    async (chartType) => {
      const { container } = render(
        <BaseChart
          data={cartesianData}
          chartType={chartType}
          xKey="month"
          yKey="revenue"
        />,
      );

      await waitFor(() =>
        expect(container.querySelector("canvas")).not.toBeNull(),
      );
      expect(registrationErrors).toEqual([]);
    },
  );

  test("renders radar chart without missing-registration errors", async () => {
    const { container } = render(
      <BaseChart
        data={cartesianData}
        chartType="radar"
        xKey="month"
        yKey={["revenue", "cost"]}
      />,
    );

    await waitFor(() =>
      expect(container.querySelector("canvas")).not.toBeNull(),
    );
    expect(registrationErrors).toEqual([]);
  });

  test("renders heatmap (visualMap component) without missing-registration errors", async () => {
    const { container } = render(
      <BaseChart
        data={heatmapData}
        chartType="heatmap"
        xKey="day"
        yAxisKey="hour"
        yKey="value"
      />,
    );

    await waitFor(() =>
      expect(container.querySelector("canvas")).not.toBeNull(),
    );
    expect(registrationErrors).toEqual([]);
  });

  test("renders custom `options` using a registered component without registration errors", async () => {
    const { container } = render(
      <BaseChart
        data={cartesianData}
        chartType="line"
        xKey="month"
        yKey="revenue"
        options={{ title: { subtext: "custom" } }}
      />,
    );

    await waitFor(() =>
      expect(container.querySelector("canvas")).not.toBeNull(),
    );
    expect(registrationErrors).toEqual([]);
  });

  test("passes the chart instance when normalizing a line stroke click", async () => {
    const onDataClick = vi.fn();
    const { container } = render(
      <BaseChart
        data={cartesianData}
        chartType="line"
        xKey="month"
        yKey="revenue"
        onDataClick={onDataClick}
      />,
    );

    const chartElement = await waitFor(() => {
      const element =
        container.querySelector<HTMLElement>(".echarts-for-react");
      expect(element).not.toBeNull();
      return element as HTMLElement;
    });
    type TestChartInstance = {
      convertToPixel(
        finder: { seriesIndex: number },
        value: (string | number)[],
      ): unknown;
      isSilent(eventName: string): boolean;
      trigger(eventName: string, params: unknown): void;
    };
    const instance = await waitFor(() => {
      const current = echarts.getInstanceByDom(chartElement) as
        | (ReturnType<typeof echarts.getInstanceByDom> & TestChartInstance)
        | undefined;
      expect(current).toBeDefined();
      expect(current?.isSilent("click")).toBe(false);
      return current as TestChartInstance;
    });

    instance.convertToPixel = vi.fn((_finder, point) => [
      cartesianData.findIndex((row) => row.month === point[0]) * 100,
      point[1],
    ]);

    instance.trigger("click", {
      seriesType: "line",
      seriesName: "Revenue",
      seriesIndex: 0,
      event: { offsetX: 185, offsetY: 90 },
    });

    expect(onDataClick).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "Mar",
        value: 90,
        x: "Mar",
        y: 90,
        dataIndex: 2,
        seriesIndex: 0,
      }),
    );
  });

  test("renders the no-data fallback for empty data without mounting ECharts", () => {
    const { container, getByText } = render(
      <BaseChart data={[]} chartType="line" />,
    );

    expect(getByText("No data")).toBeTruthy();
    expect(container.querySelector("canvas")).toBeNull();
    expect(registrationErrors).toEqual([]);
  });
});

describe("BaseChart category labels", () => {
  test("bar chart shows number-like string categories as given, in data order", async () => {
    const { container } = render(
      <BaseChart
        data={[
          { code: "10", value: 1 },
          { code: "9", value: 2 },
          { code: "02", value: 3 },
        ]}
        chartType="bar"
        xKey="code"
        yKey="value"
      />,
    );

    const chartElement = await waitFor(() => {
      const element =
        container.querySelector<HTMLElement>(".echarts-for-react");
      expect(element).not.toBeNull();
      return element as HTMLElement;
    });
    const instance = await waitFor(() => {
      const current = echarts.getInstanceByDom(chartElement);
      expect(current).toBeDefined();
      return current as NonNullable<typeof current>;
    });
    const option = instance.getOption() as {
      xAxis: { type: string; data?: unknown[] }[];
      yAxis: { type: string; data?: unknown[] }[];
    };
    const categoryAxis = [...option.xAxis, ...option.yAxis].find(
      (axis) => axis.type === "category",
    );

    expect(categoryAxis?.data).toEqual(["10", "9", "02"]);
  });
});

describe("BaseChart sizing", () => {
  test("fills its parent's height by default, with a minimum height", async () => {
    const { container } = render(
      <BaseChart
        data={cartesianData}
        chartType="bar"
        xKey="month"
        yKey="revenue"
      />,
    );
    await waitFor(() =>
      expect(container.querySelector("canvas")).not.toBeNull(),
    );
    const root = container.firstElementChild as HTMLElement;
    expect(root.style.height).toBe("100%");
    expect(root.style.minHeight).toBe("160px");
  });

  test("an explicit height is exactly that tall", async () => {
    const { container } = render(
      <BaseChart
        data={cartesianData}
        chartType="bar"
        xKey="month"
        yKey="revenue"
        height={208}
      />,
    );
    await waitFor(() =>
      expect(container.querySelector("canvas")).not.toBeNull(),
    );
    const root = container.firstElementChild as HTMLElement;
    expect(root.style.height).toBe("208px");
    expect(root.style.minHeight).toBe("");
  });
});

describe("unknown keys", () => {
  test("a yKey that is not in the rows shows an error with the available keys", () => {
    const errors: string[] = [];
    vi.mocked(console.error).mockImplementation((...args: unknown[]) => {
      errors.push(args.map(String).join(" "));
    });
    const { getByRole, container } = render(
      <BaseChart
        data={cartesianData}
        chartType="bar"
        xKey="month"
        yKey="revnue"
      />,
    );
    const alert = getByRole("alert");
    expect(alert.textContent).toContain('yKey "revnue"');
    expect(alert.textContent).toContain("Available keys: month, revenue, cost");
    expect(container.querySelector("canvas")).toBeNull();
    expect(errors.some((e) => e.includes('yKey "revnue"'))).toBe(true);
  });

  test("an unknown xKey is reported too", () => {
    const { getByRole } = render(
      <BaseChart data={cartesianData} chartType="line" xKey="mnth" />,
    );
    expect(getByRole("alert").textContent).toContain('xKey "mnth"');
  });
});

describe("date-only time axis", () => {
  test("renders a DATE time axis without uncaught errors", async () => {
    const { container } = render(
      <BaseChart
        data={[
          { day: "2026-01-01", v: 1 },
          { day: "2026-01-02", v: 2 },
        ]}
        chartType="line"
        xKey="day"
        yKey="v"
      />,
    );
    await waitFor(() =>
      expect(container.querySelector("canvas")).not.toBeNull(),
    );
  });
});

describe("repeated x values", () => {
  const longRows = [
    { day: "Mon", region: "east", revenue: 1 },
    { day: "Mon", region: "west", revenue: 2 },
    { day: "Tue", region: "east", revenue: 3 },
  ];

  test("warns and points at seriesKey", () => {
    render(
      <BaseChart data={longRows} chartType="line" xKey="day" yKey="revenue" />,
    );
    expect(
      vi
        .mocked(console.warn)
        .mock.calls.some((c) => String(c[0]).includes("pass seriesKey")),
    ).toBe(true);
  });

  test("no warning with seriesKey", () => {
    render(
      <BaseChart
        data={longRows}
        chartType="line"
        xKey="day"
        yKey="revenue"
        seriesKey="region"
      />,
    );
    expect(
      vi
        .mocked(console.warn)
        .mock.calls.some((c) => String(c[0]).includes("pass seriesKey")),
    ).toBe(false);
  });
});

describe("radar options", () => {
  test("a partial radar option keeps the metric list and renders", async () => {
    const pageErrors: unknown[] = [];
    const onError = (e: ErrorEvent) => pageErrors.push(e.error);
    window.addEventListener("error", onError);
    const { container } = render(
      <BaseChart
        data={[
          { metric: "Speed", a: 80 },
          { metric: "Power", a: 60 },
          { metric: "Range", a: 70 },
        ]}
        chartType="radar"
        xKey="metric"
        yKey="a"
        defaults="v3"
        options={{ radar: { splitNumber: 4 } }}
      />,
    );
    await waitFor(() =>
      expect(container.querySelector("canvas")).not.toBeNull(),
    );
    window.removeEventListener("error", onError);
    const root = container.querySelector("[_echarts_instance_]") as HTMLElement;
    const option = echarts.getInstanceByDom(root)?.getOption() as {
      radar: { indicator: { name: string }[]; splitNumber: number }[];
    };
    expect(option.radar[0].indicator.map((i) => i.name)).toEqual([
      "Speed",
      "Power",
      "Range",
    ]);
    expect(option.radar[0].splitNumber).toBe(4);
    expect(pageErrors).toEqual([]);
  });
});

describe("updates after mount", () => {
  test("series removed from yKey leave the chart", async () => {
    const { container, rerender } = render(
      <BaseChart
        data={cartesianData}
        chartType="line"
        xKey="month"
        yKey={["revenue", "cost"]}
      />,
    );
    await waitFor(() =>
      expect(container.querySelector("canvas")).not.toBeNull(),
    );
    rerender(
      <BaseChart
        data={cartesianData}
        chartType="line"
        xKey="month"
        yKey="revenue"
      />,
    );
    const root = container.querySelector("[_echarts_instance_]") as HTMLElement;
    await waitFor(() => {
      const option = echarts.getInstanceByDom(root)?.getOption() as {
        series: unknown[];
        legend?: unknown[];
      };
      expect(option.series).toHaveLength(1);
      expect(option.legend ?? []).toHaveLength(0);
    });
  });
});

describe("rebuilding the option keeps the reader's zoom and legend", () => {
  test("a zoomed range survives an option rebuild", async () => {
    const { container, rerender } = render(
      <BaseChart
        data={cartesianData}
        chartType="line"
        xKey="month"
        yKey="revenue"
        zoom
        title="first"
      />,
    );
    await waitFor(() =>
      expect(container.querySelector("canvas")).not.toBeNull(),
    );
    const root = container.querySelector("[_echarts_instance_]") as HTMLElement;
    const chart = echarts.getInstanceByDom(root);
    chart?.dispatchAction({ type: "dataZoom", start: 20, end: 60 });
    rerender(
      <BaseChart
        data={cartesianData}
        chartType="line"
        xKey="month"
        yKey="revenue"
        zoom
        title="second"
      />,
    );
    await waitFor(() => {
      const option = chart?.getOption() as {
        title: { text: string }[];
        dataZoom: { start: number; end: number }[];
      };
      expect(option.title[0].text).toBe("second");
      expect(option.dataZoom[0]).toMatchObject({ start: 20, end: 60 });
    });
  });

  test("a legend entry the reader hid stays hidden after a rebuild", async () => {
    const { container, rerender } = render(
      <BaseChart
        data={cartesianData}
        chartType="line"
        xKey="month"
        yKey={["revenue", "cost"]}
        title="first"
      />,
    );
    await waitFor(() =>
      expect(container.querySelector("canvas")).not.toBeNull(),
    );
    const root = container.querySelector("[_echarts_instance_]") as HTMLElement;
    const chart = echarts.getInstanceByDom(root);
    chart?.dispatchAction({ type: "legendToggleSelect", name: "Cost" });
    rerender(
      <BaseChart
        data={cartesianData}
        chartType="line"
        xKey="month"
        yKey={["revenue", "cost"]}
        title="second"
      />,
    );
    await waitFor(() => {
      const option = chart?.getOption() as {
        title: { text: string }[];
        legend: { selected: Record<string, boolean> }[];
      };
      expect(option.title[0].text).toBe("second");
      expect(option.legend[0].selected.Cost).toBe(false);
      expect(option.legend[0].selected.Revenue).toBe(true);
    });
  });
});

describe("scatter with text x", () => {
  test("shows an error instead of an empty plot", () => {
    const errors: string[] = [];
    vi.mocked(console.error).mockImplementation((...args: unknown[]) => {
      errors.push(args.map(String).join(" "));
    });
    const { getByRole, container } = render(
      <BaseChart
        data={[
          { customer: "Acme", spend: 10 },
          { customer: "Globex", spend: 20 },
        ]}
        chartType="scatter"
        xKey="customer"
        yKey="spend"
      />,
    );
    expect(getByRole("alert").textContent).toContain(
      'xKey "customer" holds text',
    );
    expect(container.querySelector("canvas")).toBeNull();
    expect(errors.some((e) => e.includes("holds text"))).toBe(true);
  });

  test("numeric x still renders", async () => {
    const { container, queryByRole } = render(
      <BaseChart
        data={[
          { spend: 1, uptime: 2 },
          { spend: 3, uptime: 4 },
        ]}
        chartType="scatter"
        xKey="spend"
        yKey="uptime"
      />,
    );
    await waitFor(() =>
      expect(container.querySelector("canvas")).not.toBeNull(),
    );
    expect(queryByRole("alert")).toBeNull();
  });
});

describe("scatter over dates", () => {
  test("plots DATE strings on a time axis", async () => {
    const { container } = render(
      <BaseChart
        data={[
          { day: "2026-01-01", v: 1 },
          { day: "2026-01-05", v: 3 },
        ]}
        chartType="scatter"
        xKey="day"
        yKey="v"
      />,
    );
    await waitFor(() =>
      expect(container.querySelector("canvas")).not.toBeNull(),
    );
    const root = container.querySelector("[_echarts_instance_]") as HTMLElement;
    const option = echarts.getInstanceByDom(root)?.getOption() as {
      xAxis: { type: string }[];
      series: { data: [number, number][] }[];
    };
    expect(option.xAxis[0].type).toBe("time");
    expect(option.series[0].data[0][0]).toBe(new Date(2026, 0, 1).getTime());
  });
});

describe("reference lines", () => {
  test.each([
    ["line", undefined],
    ["bar", "horizontal"],
  ] as const)(
    "%s %s draws a labelled markLine",
    async (chartType, orientation) => {
      const { container } = render(
        <BaseChart
          data={cartesianData}
          chartType={chartType}
          orientation={orientation}
          xKey="month"
          yKey="revenue"
          referenceLines={[{ value: 100, label: "Target" }]}
        />,
      );
      await waitFor(() =>
        expect(container.querySelector("canvas")).not.toBeNull(),
      );
      const root = container.querySelector(
        "[_echarts_instance_]",
      ) as HTMLElement;
      const option = echarts.getInstanceByDom(root)?.getOption() as {
        series: { markLine?: { data: Record<string, unknown>[] } }[];
      };
      const line = option.series[0].markLine?.data[0];
      expect(line?.[orientation ? "xAxis" : "yAxis"]).toBe(100);
      expect((line?.label as { formatter: string }).formatter).toBe("Target");
      expect(registrationErrors).toEqual([]);
    },
  );
});

describe("zoom", () => {
  test("adds inside and slider zoom along x without registration errors", async () => {
    const { container } = render(
      <BaseChart
        data={cartesianData}
        chartType="line"
        xKey="month"
        yKey="revenue"
        zoom
      />,
    );
    await waitFor(() =>
      expect(container.querySelector("canvas")).not.toBeNull(),
    );
    const root = container.querySelector("[_echarts_instance_]") as HTMLElement;
    const option = echarts.getInstanceByDom(root)?.getOption() as {
      dataZoom: { type: string; xAxisIndex: number[] }[];
    };
    expect(option.dataZoom.map((z) => z.type).sort()).toEqual([
      "inside",
      "slider",
    ]);
    expect(registrationErrors).toEqual([]);
  });

  test("no zoom by default", async () => {
    const { container } = render(
      <BaseChart
        data={cartesianData}
        chartType="line"
        xKey="month"
        yKey="revenue"
      />,
    );
    await waitFor(() =>
      expect(container.querySelector("canvas")).not.toBeNull(),
    );
    const root = container.querySelector("[_echarts_instance_]") as HTMLElement;
    const option = echarts.getInstanceByDom(root)?.getOption() as {
      dataZoom?: unknown[];
    };
    expect(option.dataZoom ?? []).toHaveLength(0);
  });
});
