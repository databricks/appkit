import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { normalizeChartData } from "../normalize";
import { buildCartesianOption, buildHorizontalBarOption } from "../options";
import { formatLocalDate, toChronologicalValue } from "../utils";

// Run as a viewer west of UTC, where a UTC-midnight DATE is the previous day.
const originalTz = process.env.TZ;
beforeAll(() => {
  process.env.TZ = "America/Los_Angeles";
});
afterAll(() => {
  process.env.TZ = originalTz;
});

describe("DATE strings west of UTC (C6)", () => {
  test("a DATE is the same calendar day for the viewer", () => {
    const ts = toChronologicalValue("2026-01-01");
    expect(ts).not.toBeNull();
    const d = new Date(ts as number);
    expect([d.getFullYear(), d.getMonth(), d.getDate(), d.getHours()]).toEqual([
      2026, 0, 1, 0,
    ]);
    expect(formatLocalDate(ts as number)).toBe("2026-01-01");
  });

  test("an impossible DATE is not a date", () => {
    expect(toChronologicalValue("2026-02-31")).toBeNull();
  });

  test("date-only data shows the tooltip header without a time", () => {
    const n = normalizeChartData(
      [
        { day: "2026-01-01", v: 1 },
        { day: "2026-01-02", v: 2 },
      ],
      "day",
      "v",
    );
    expect(n.xDateOnly).toBe(true);
    const opt = buildCartesianOption({
      ...n,
      colors: ["#000"],
      showLegend: false,
      chartType: "line",
      isTimeSeries: true,
      xDateOnly: n.xDateOnly,
      stacked: false,
      smooth: false,
      showSymbol: false,
      symbolSize: 4,
    }) as {
      xAxis: {
        axisPointer?: {
          label: { formatter: (p: { value: number }) => string };
        };
      };
    };
    const header = opt.xAxis.axisPointer?.label.formatter({
      value: n.xData[0] as number,
    });
    expect(header).toBe("2026-01-01");
  });
});

describe("one timezone rule (X7)", () => {
  test("a DATE and a zone-less DATE_TRUNC timestamp of the same day agree", () => {
    expect(toChronologicalValue("2026-01-01 00:00:00")).toBe(
      toChronologicalValue("2026-01-01"),
    );
    expect(toChronologicalValue("2026-01-01T00:00:00.000000")).toBe(
      toChronologicalValue("2026-01-01"),
    );
  });

  test("a zone-less timestamp is a wall-clock time", () => {
    const d = new Date(
      toChronologicalValue("2026-03-05 14:30:15.250") as number,
    );
    expect([
      d.getHours(),
      d.getMinutes(),
      d.getSeconds(),
      d.getMilliseconds(),
    ]).toEqual([14, 30, 15, 250]);
  });

  test("a timestamp with Z or an offset stays an absolute instant", () => {
    expect(toChronologicalValue("2026-01-01T00:00:00Z")).toBe(
      Date.UTC(2026, 0, 1),
    );
    expect(toChronologicalValue("2026-01-01T00:00:00+02:00")).toBe(
      Date.UTC(2025, 11, 31, 22),
    );
  });
});

describe("dates on category axes (C10)", () => {
  test("JS Date objects are time values, not category strings", () => {
    const n = normalizeChartData(
      [
        { day: new Date(2026, 0, 2), v: 2 },
        { day: new Date(2026, 0, 1), v: 1 },
      ],
      "day",
      "v",
    );
    expect(n.chartType).toBe("timeseries");
    expect(n.xData).toEqual([
      new Date(2026, 0, 1).getTime(),
      new Date(2026, 0, 2).getTime(),
    ]);
  });

  test("horizontal bars with a date xKey label dates, not epoch milliseconds", () => {
    const n = normalizeChartData(
      [
        { day: "2026-01-01", v: 1 },
        { day: "2026-01-02", v: 2 },
      ],
      "day",
      "v",
      "horizontal",
    );
    const opt = buildHorizontalBarOption(
      {
        ...n,
        colors: ["#000"],
        showLegend: false,
        xIsTime: n.chartType === "timeseries",
        xDateOnly: n.xDateOnly,
      },
      false,
    ) as {
      yAxis: {
        axisLabel: { formatter: (v: string) => string };
        axisPointer: { label: { formatter: (p: { value: number }) => string } };
      };
    };
    expect(opt.yAxis.axisLabel.formatter(String(n.xData[0]))).toBe(
      "2026-01-01",
    );
    expect(
      opt.yAxis.axisPointer.label.formatter({ value: n.xData[1] as number }),
    ).toBe("2026-01-02");
  });
});
