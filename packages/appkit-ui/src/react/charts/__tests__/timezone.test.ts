import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { normalizeChartData } from "../normalize";
import { buildCartesianOption } from "../options";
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
