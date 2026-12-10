import { render, waitFor } from "@testing-library/react";
import * as echarts from "echarts/core";
import { beforeAll, describe, expect, test, vi } from "vitest";

import { BaseChart } from "../base";
import { nearestRadarIndicator, resolveClickDatum } from "../click";
import type { ChartClickDatum } from "../types";
import { installEChartsEnv } from "./helpers/echarts-env";

beforeAll(() => installEChartsEnv());

function datum(overrides: Partial<ChartClickDatum>): ChartClickDatum {
  return {
    name: "",
    value: null,
    dataIndex: 0,
    seriesIndex: 0,
    raw: {},
    ...overrides,
  };
}

describe("resolveClickDatum", () => {
  test("a bar on a date axis reports the original date and its row", () => {
    const data = [
      { day: "2026-01-03", n: 3 },
      { day: "2026-01-01", n: 1 },
    ];
    const result = resolveClickDatum(datum({ name: "", dataIndex: 0 }), {
      chartType: "bar",
      data,
      xField: "day",
      yFields: ["n"],
      xData: [Date.UTC(2026, 0, 1), Date.UTC(2026, 0, 3)],
      rowIndex: [1, 0],
      seriesLabels: ["N"],
    });
    expect(result.name).toBe("2026-01-01");
    expect(result.row).toBe(data[1]);
  });

  test("a scatter point maps back to its source row, not plot order", () => {
    const data = [
      { x: 5, y: null },
      { x: 9, y: 2 },
      { x: 1, y: 4 },
    ];
    const result = resolveClickDatum(datum({ dataIndex: 1 }), {
      chartType: "scatter",
      data,
      xField: "x",
      yFields: ["y"],
      // sorted by x: rows 2, 0, 1
      xData: [1, 5, 9],
      yDataMap: { y: [4, null, 2] },
      rowIndex: [2, 0, 1],
      seriesLabels: ["Y"],
    });
    expect(result.row).toBe(data[1]);
    expect(result.dataIndex).toBe(1);
  });

  test("pie and heatmap placeholders never reach seriesName", () => {
    const data = [{ seg: "A", v: 1 }];
    const pie = resolveClickDatum(
      datum({
        name: "A",
        seriesName: "\u0000series\u00000\u00000",
        raw: { data: { sourceIndex: 0 } },
      }),
      {
        chartType: "pie",
        data,
        xField: "seg",
        yFields: ["v"],
        xData: ["A"],
        rowIndex: [0],
        seriesLabels: ["V"],
      },
    );
    expect(pie.seriesName).toBeUndefined();
    expect(pie.name).toBe("A");
    expect(pie.row).toBe(data[0]);
  });

  test("a radar click names the nearest metric and its value", () => {
    const data = [
      { metric: "speed", a: 1 },
      { metric: "power", a: 2 },
      { metric: "range", a: 3 },
      { metric: "cost", a: 4 },
    ];
    const ctx = {
      chartType: "radar",
      data,
      xField: "metric",
      yFields: ["a"],
      xData: ["speed", "power", "range", "cost"],
      yDataMap: { a: [1, 2, 3, 4] },
      rowIndex: [0, 1, 2, 3],
      seriesLabels: ["A"],
    };
    // Spokes: 0 up, 1 left, 2 down, 3 right (counter-clockwise from 90°).
    const left = resolveClickDatum(
      datum({ seriesName: "\u0000series\u00000\u00000" }),
      ctx,
      { width: 200, height: 200 },
      { x: 20, y: 100 },
    );
    expect(left.name).toBe("power");
    expect(left.value).toBe(2);
    expect(left.seriesName).toBe("A");
    expect(left.row).toBe(data[1]);
  });
});

describe("nearestRadarIndicator", () => {
  test("honours clockwise layout", () => {
    expect(
      nearestRadarIndicator(20, 100, 4, {
        width: 200,
        height: 200,
        clockwise: true,
      }),
    ).toBe(3);
  });
});

describe("BaseChart onDataClick", () => {
  test("a click on a date bar returns the date string and the row", async () => {
    const onDataClick = vi.fn();
    const data = [
      { day: "2026-01-02", orders: 5 },
      { day: "2026-01-01", orders: 3 },
    ];
    const { container } = render(
      <BaseChart
        data={data}
        chartType="bar"
        xKey="day"
        yKey="orders"
        onDataClick={onDataClick}
      />,
    );
    const element = await waitFor(() => {
      const el = container.querySelector<HTMLElement>(".echarts-for-react");
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    const instance = await waitFor(() => {
      type Instance = {
        trigger(name: string, params: unknown): void;
        isSilent(name: string): boolean;
      };
      const current = echarts.getInstanceByDom(element) as unknown as
        | Instance
        | undefined;
      expect(current?.isSilent("click")).toBe(false);
      return current as Instance;
    });
    instance.trigger("click", {
      seriesType: "bar",
      seriesIndex: 0,
      dataIndex: 0,
      name: "",
      value: 3,
    });
    expect(onDataClick).toHaveBeenCalledWith(
      expect.objectContaining({ name: "2026-01-01", row: data[1] }),
    );
  });
});
