import { describe, expect, test } from "vitest";

import {
  createTimeSeriesData,
  escapeHtml,
  formatCompactNumber,
  formatExactNumber,
  formatFullNumber,
  formatLabelNumber,
  formatLabel,
  mapToDatum,
  sortTimeSeriesAscending,
  toChartArray,
  toChartValue,
  truncateLabel,
} from "../utils";

describe("toChartValue", () => {
  test("converts BigInt to number", () => {
    expect(toChartValue(BigInt(123))).toBe(123);
    expect(toChartValue(BigInt(-456))).toBe(-456);
    expect(toChartValue(BigInt(0))).toBe(0);
  });

  test("converts Date to timestamp", () => {
    const date = new Date("2025-01-01T00:00:00Z");
    expect(toChartValue(date)).toBe(date.getTime());
  });

  test("returns numbers as-is", () => {
    expect(toChartValue(42)).toBe(42);
    expect(toChartValue(3.14)).toBe(3.14);
    expect(toChartValue(-100)).toBe(-100);
  });

  test("returns strings as-is", () => {
    expect(toChartValue("hello")).toBe("hello");
    expect(toChartValue("")).toBe("");
  });

  test("handles null", () => {
    expect(toChartValue(null)).toBe(0);
  });

  test("handles undefined", () => {
    expect(toChartValue(undefined)).toBe(0);
  });

  test("converts other types to string", () => {
    // Implementation uses String() for other types
    expect(toChartValue(true)).toBe("true");
    expect(toChartValue(false)).toBe("false");
    expect(toChartValue({})).toBe("[object Object]");
  });
});

describe("toChartArray", () => {
  test("converts array of BigInt values", () => {
    const input = [BigInt(1), BigInt(2), BigInt(3)];
    const result = toChartArray(input);

    expect(result).toEqual([1, 2, 3]);
    result.forEach((v) => {
      expect(typeof v).toBe("number");
    });
  });

  test("converts array of Date values", () => {
    const dates = [new Date("2025-01-01"), new Date("2025-01-02")];
    const result = toChartArray(dates);

    expect(result[0]).toBe(dates[0].getTime());
    expect(result[1]).toBe(dates[1].getTime());
  });

  test("converts mixed array", () => {
    const input = [BigInt(1), new Date("2025-01-01"), 3, "four"];
    const result = toChartArray(input);

    expect(typeof result[0]).toBe("number");
    expect(typeof result[1]).toBe("number");
    expect(result[2]).toBe(3);
    expect(result[3]).toBe("four");
  });

  test("handles empty array", () => {
    expect(toChartArray([])).toEqual([]);
  });

  test("handles array with nulls", () => {
    const input = [1, null, 3];
    const result = toChartArray(input);

    expect(result).toEqual([1, 0, 3]);
  });
});

describe("formatLabel", () => {
  test("converts camelCase to Title Case", () => {
    expect(formatLabel("totalSpend")).toBe("Total Spend");
    expect(formatLabel("userCount")).toBe("User Count");
  });

  test("converts snake_case to Title Case", () => {
    expect(formatLabel("total_spend")).toBe("Total Spend");
    expect(formatLabel("user_count")).toBe("User Count");
  });

  test("handles single word", () => {
    expect(formatLabel("value")).toBe("Value");
    expect(formatLabel("count")).toBe("Count");
  });

  test("handles empty string", () => {
    expect(formatLabel("")).toBe("");
  });

  test("handles single letter", () => {
    expect(formatLabel("a")).toBe("A");
  });

  test("handles consecutive uppercase letters (acronyms)", () => {
    // Acronyms are kept together, then normalized to title case
    expect(formatLabel("userID")).toBe("User Id");
    expect(formatLabel("getHTTPUrl")).toBe("Get Http Url");
  });

  test("handles ALL_CAPS snake_case", () => {
    // ALL_CAPS is normalized to title case
    expect(formatLabel("TOTAL_SPEND")).toBe("Total Spend");
    expect(formatLabel("USER_COUNT")).toBe("User Count");
  });

  test("handles mixed camelCase and snake_case", () => {
    expect(formatLabel("total_spendAmount")).toBe("Total Spend Amount");
  });
});

describe("escapeHtml", () => {
  test("escapes all five HTML special characters", () => {
    expect(escapeHtml("&")).toBe("&amp;");
    expect(escapeHtml("<")).toBe("&lt;");
    expect(escapeHtml(">")).toBe("&gt;");
    expect(escapeHtml('"')).toBe("&quot;");
    expect(escapeHtml("'")).toBe("&#39;");
  });

  test("escapes all special characters in a combined string", () => {
    expect(escapeHtml(`<img src="x" onerror='alert(1)'>&`)).toBe(
      "&lt;img src=&quot;x&quot; onerror=&#39;alert(1)&#39;&gt;&amp;",
    );
  });

  test("escapes ampersand first so generated entities are not double-encoded", () => {
    // "&" is replaced before "<" and ">", so the entities produced by
    // escaping "<" and ">" keep their single "&" prefix.
    expect(escapeHtml("<&>")).toBe("&lt;&amp;&gt;");
  });

  test("double-escapes pre-escaped input (expected for raw data)", () => {
    // escapeHtml assumes raw, unescaped input; already-escaped entities
    // are escaped again. This is intentional for untrusted data.
    expect(escapeHtml("&amp;")).toBe("&amp;amp;");
  });

  test("leaves safe strings unchanged", () => {
    expect(escapeHtml("hello world 123")).toBe("hello world 123");
    expect(escapeHtml("")).toBe("");
  });
});

describe("truncateLabel", () => {
  test("truncates long strings with ellipsis", () => {
    // Implementation: value.slice(0, maxLength) + "..."
    expect(truncateLabel("This is a very long label", 10)).toBe(
      "This is a ...",
    );
  });

  test("keeps short strings intact", () => {
    expect(truncateLabel("Short", 10)).toBe("Short");
  });

  test("handles exact length strings", () => {
    expect(truncateLabel("Exactly10!", 10)).toBe("Exactly10!");
  });

  test("handles empty string", () => {
    expect(truncateLabel("", 10)).toBe("");
  });

  test("handles maxLength of 0", () => {
    expect(truncateLabel("Hello", 0)).toBe("...");
  });

  test("handles maxLength of 1", () => {
    expect(truncateLabel("Hello", 1)).toBe("H...");
  });

  test("uses default maxLength of 15", () => {
    const short = "Short";
    const long = "This is definitely too long";
    expect(truncateLabel(short)).toBe("Short");
    expect(truncateLabel(long)).toBe("This is definit...");
  });
});

describe("sortTimeSeriesAscending", () => {
  test("sorts timestamp arrays in ascending order", () => {
    const xData = [3000, 1000, 2000];
    const yDataMap = { val: [30, 10, 20] };
    const yFields = ["val"];

    const result = sortTimeSeriesAscending(xData, yDataMap, yFields);

    expect(result.xData).toEqual([1000, 2000, 3000]);
    expect(result.yDataMap.val).toEqual([10, 20, 30]);
  });

  test("maintains correlation between x and y values", () => {
    const xData = [300, 100, 200];
    const yDataMap = {
      sales: [30, 10, 20],
      profit: [3, 1, 2],
    };
    const yFields = ["sales", "profit"];

    const result = sortTimeSeriesAscending(xData, yDataMap, yFields);

    expect(result.xData).toEqual([100, 200, 300]);
    expect(result.yDataMap.sales).toEqual([10, 20, 30]);
    expect(result.yDataMap.profit).toEqual([1, 2, 3]);
  });

  test("handles already sorted data", () => {
    const xData = [1, 2, 3];
    const yDataMap = { val: [10, 20, 30] };
    const yFields = ["val"];

    const result = sortTimeSeriesAscending(xData, yDataMap, yFields);

    expect(result.xData).toEqual([1, 2, 3]);
    expect(result.yDataMap.val).toEqual([10, 20, 30]);
  });

  test("handles reverse sorted data", () => {
    const xData = [3, 2, 1];
    const yDataMap = { val: [30, 20, 10] };
    const yFields = ["val"];

    const result = sortTimeSeriesAscending(xData, yDataMap, yFields);

    expect(result.xData).toEqual([1, 2, 3]);
    expect(result.yDataMap.val).toEqual([10, 20, 30]);
  });

  test("handles single element", () => {
    const xData = [1];
    const yDataMap = { val: [10] };
    const yFields = ["val"];

    const result = sortTimeSeriesAscending(xData, yDataMap, yFields);

    expect(result.xData).toEqual([1]);
    expect(result.yDataMap.val).toEqual([10]);
  });

  test("handles empty arrays", () => {
    const xData: number[] = [];
    const yDataMap = { val: [] as number[] };
    const yFields = ["val"];

    const result = sortTimeSeriesAscending(xData, yDataMap, yFields);

    expect(result.xData).toEqual([]);
    expect(result.yDataMap.val).toEqual([]);
  });

  test("does not sort string x-values", () => {
    // Only numeric timestamps get sorted
    const xData = ["C", "A", "B"];
    const yDataMap = { val: [30, 10, 20] };
    const yFields = ["val"];

    const result = sortTimeSeriesAscending(xData, yDataMap, yFields);

    // String values are not sorted (not time series)
    expect(result.xData).toEqual(["C", "A", "B"]);
    expect(result.yDataMap.val).toEqual([30, 10, 20]);
  });

  test("sorts partially shuffled timestamps where first <= last", () => {
    const xData = [1, 3, 2];
    const yDataMap = { val: [10, 30, 20] };
    const yFields = ["val"];

    const result = sortTimeSeriesAscending(xData, yDataMap, yFields);

    expect(result.xData).toEqual([1, 2, 3]);
    expect(result.yDataMap.val).toEqual([10, 20, 30]);
  });

  test("sorts shuffled ISO date strings and keeps series correlated", () => {
    const xData = ["2025-01-01", "2025-03-01", "2025-02-01"];
    const yDataMap = {
      sales: [10, 30, 20],
      profit: [1, 3, 2],
    };

    const result = sortTimeSeriesAscending(xData, yDataMap, [
      "sales",
      "profit",
    ]);

    expect(result.xData).toEqual(["2025-01-01", "2025-02-01", "2025-03-01"]);
    expect(result.yDataMap.sales).toEqual([10, 20, 30]);
    expect(result.yDataMap.profit).toEqual([1, 2, 3]);
  });

  test("sorts SQL timestamp strings returned by JSON_ARRAY", () => {
    const xData = [
      "2025-02-01 12:00:00",
      "2025-01-01 12:00:00",
      "2025-03-01 12:00:00",
    ];
    const yDataMap = { val: [20, 10, 30] };

    const result = sortTimeSeriesAscending(xData, yDataMap, ["val"]);

    expect(result.xData).toEqual([
      "2025-01-01 12:00:00",
      "2025-02-01 12:00:00",
      "2025-03-01 12:00:00",
    ]);
    expect(result.yDataMap.val).toEqual([10, 20, 30]);
  });
});

describe("createTimeSeriesData", () => {
  test("creates [timestamp, value] pairs", () => {
    const xData = [1704067200000, 1704153600000];
    const yData = [100, 200];

    const result = createTimeSeriesData(xData, yData);

    expect(result).toEqual([
      [1704067200000, 100],
      [1704153600000, 200],
    ]);
  });

  test("handles empty arrays", () => {
    expect(createTimeSeriesData([], [])).toEqual([]);
  });

  test("handles single data point", () => {
    const result = createTimeSeriesData([1000], [42]);
    expect(result).toEqual([[1000, 42]]);
  });

  test("uses xData length for result size with undefined for missing y values", () => {
    // Implementation uses xData.length, so missing y values become undefined
    const xData = [1, 2, 3];
    const yData = [10, 20];

    const result = createTimeSeriesData(xData, yData);

    expect(result).toEqual([
      [1, 10],
      [2, 20],
      [3, undefined],
    ]);
  });
});

describe("mapToDatum", () => {
  test("normalizes a scalar (bar/pie) click: name + value, no x/y", () => {
    const d = mapToDatum({
      name: "EMEA",
      value: 42,
      seriesName: "ARR",
      dataIndex: 1,
      seriesIndex: 0,
    });
    expect(d).toMatchObject({
      name: "EMEA",
      value: 42,
      seriesName: "ARR",
      dataIndex: 1,
      seriesIndex: 0,
    });
    expect(d.x).toBeUndefined();
    expect(d.y).toBeUndefined();
  });

  test("splits an [x, y] tuple point into x/y and surfaces y as value", () => {
    // A time-series point: value is [epochMs, amount].
    const d = mapToDatum({
      value: [1704067200000, 8_100_000],
      seriesName: "ARR",
      seriesIndex: 0,
      dataIndex: 3,
    });
    expect(d.x).toBe(1704067200000);
    expect(d.y).toBe(8_100_000);
    expect(d.value).toBe(8_100_000);
    // No explicit name → the x component's string form fills in.
    expect(d.name).toBe("1704067200000");
  });

  test("keeps an explicit name even for a tuple datum", () => {
    const d = mapToDatum({ name: "Apr 2026", value: [1704067200000, 5] });
    expect(d.name).toBe("Apr 2026");
    expect(d.x).toBe(1704067200000);
    expect(d.y).toBe(5);
  });

  test("missing name and non-tuple value falls back to empty string / null", () => {
    const d = mapToDatum({ seriesIndex: 0 });
    expect(d.name).toBe("");
    expect(d.value).toBeNull();
    expect(d.dataIndex).toBe(-1);
    expect(d.seriesIndex).toBe(0);
  });

  test("preserves the raw params untouched", () => {
    const params = { name: "X", value: 1, extra: { deep: true } };
    expect(mapToDatum(params).raw).toBe(params);
  });

  // Heatmap data items are `[xIndex, yIndex, value]` INDEX triples, so the
  // generic [x, y] tuple reading would report the y *index* as the cell value.
  test("reads a heatmap triple's cell value, not an axis index", () => {
    const d = mapToDatum(
      {
        seriesType: "heatmap",
        value: [2, 1, 87],
        dataIndex: 5,
        seriesIndex: 0,
      },
      { xLabels: ["Jan", "Feb", "Mar"], yLabels: ["EMEA", "APAC"] },
    );
    expect(d.value).toBe(87);
    expect(d.x).toBe("Mar");
    expect(d.y).toBe("APAC");
  });

  test("falls back to raw heatmap indices when axis labels are absent", () => {
    const d = mapToDatum({ seriesType: "heatmap", value: [2, 1, 87] });
    expect(d.value).toBe(87);
    expect(d.x).toBe(2);
    expect(d.y).toBe(1);
  });

  test("uses an out-of-range heatmap index verbatim", () => {
    const d = mapToDatum(
      { seriesType: "heatmap", value: [9, 0, 3] },
      { xLabels: ["Jan"], yLabels: ["EMEA"] },
    );
    expect(d.x).toBe(9);
    expect(d.y).toBe("EMEA");
    expect(d.value).toBe(3);
  });

  // A radar item holds one value per indicator; no single scalar is honest.
  test("reports no scalar value for a radar multi-measure item", () => {
    const d = mapToDatum({
      seriesType: "radar",
      name: "ACME",
      value: [10, 20, 30],
      seriesIndex: 0,
    });
    expect(d.name).toBe("ACME");
    expect(d.value).toBeNull();
    expect(d.x).toBeUndefined();
    expect(d.y).toBeUndefined();
    // The full vector stays reachable through `raw`.
    expect((d.raw as { value: number[] }).value).toEqual([10, 20, 30]);
  });

  test("still splits [x, y] tuples for line/scatter series types", () => {
    const d = mapToDatum({ seriesType: "line", value: [1704067200000, 5] });
    expect(d.x).toBe(1704067200000);
    expect(d.y).toBe(5);
    expect(d.value).toBe(5);
  });

  test("resolves a series-level line stroke click to the nearest point", () => {
    const params = {
      seriesType: "line",
      seriesName: "ARR",
      seriesIndex: 0,
      event: { offsetX: 218, offsetY: 75 },
    };
    const instance = {
      getOption: () => ({
        series: [
          {
            data: [
              [1000, 10],
              [2000, 20],
              [3000, 30],
            ],
          },
        ],
      }),
      convertToPixel: (
        _finder: { seriesIndex: number },
        value: (string | number)[],
      ) => [Number(value[0]) / 10, Number(value[1])],
    };

    const d = mapToDatum(params, {}, instance);

    expect(d).toMatchObject({
      name: "2000",
      value: 20,
      x: 2000,
      y: 20,
      seriesName: "ARR",
      dataIndex: 1,
      seriesIndex: 0,
    });
    expect(d.raw).toBe(params);
  });

  test("resolves a categorical line stroke using axis labels", () => {
    const labels = ["Jan", "Feb", "Mar"];
    const instance = {
      getOption: () => ({ series: [{ data: [10, 20, 30] }] }),
      convertToPixel: (
        _finder: { seriesIndex: number },
        value: (string | number)[],
      ) => [labels.indexOf(String(value[0])) * 100, Number(value[1])],
    };

    const d = mapToDatum(
      {
        seriesType: "line",
        seriesIndex: 0,
        event: { offsetX: 185, offsetY: 25 },
      },
      { xLabels: labels },
      instance,
    );

    expect(d).toMatchObject({
      name: "Mar",
      value: 30,
      x: "Mar",
      y: 30,
      dataIndex: 2,
      seriesIndex: 0,
    });
  });

  test("tolerates a non-object payload", () => {
    const d = mapToDatum(null);
    expect(d.name).toBe("");
    expect(d.value).toBeNull();
    expect(d.raw).toBeNull();
  });

  describe("sentinel-based category clicks (round-trip)", () => {
    // When chart data is pre-normalized with sentinels (e.g., __empty__ for "",
    // __none__ for NULL), a click on that sentinel bar/pie slice emits the sentinel
    // name, which can then be decoded back to the original value. These tests
    // verify mapToDatum round-trips sentinel names correctly.

    test("preserves __empty__ sentinel in a bar click (pre-normalized empty string)", () => {
      // A bar chart with pre-normalized data: "" became __empty__
      const EMPTY = "__empty__";
      const d = mapToDatum({
        name: EMPTY,
        value: 42,
        seriesName: "ARR",
        dataIndex: 1,
        seriesIndex: 0,
      });
      expect(d.name).toBe(EMPTY);
      expect(d.value).toBe(42);
    });

    test("preserves __none__ sentinel in a pie click (pre-normalized NULL)", () => {
      // A pie chart with pre-normalized data: NULL became __none__
      const NONE = "__none__";
      const d = mapToDatum({
        name: NONE,
        value: 20,
        seriesName: "ARR",
        dataIndex: 0,
        seriesIndex: 0,
      });
      expect(d.name).toBe(NONE);
      expect(d.value).toBe(20);
    });

    test("distinguishes sentinels: __empty__ vs __none__ vs regular values", () => {
      const EMPTY = "__empty__";
      const NONE = "__none__";

      const empty = mapToDatum({ name: EMPTY, value: 100 });
      const none = mapToDatum({ name: NONE, value: 200 });
      const regular = mapToDatum({ name: "EMEA", value: 300 });

      expect(empty.name).toBe(EMPTY);
      expect(none.name).toBe(NONE);
      expect(regular.name).toBe("EMEA");
    });
  });
});

describe("compact ticks keep small values", () => {
  test("a value under 0.05 is not rounded to 0", () => {
    expect(formatCompactNumber(0.012)).toBe("0.012");
    expect(formatCompactNumber(0.04)).toBe("0.04");
    expect(formatCompactNumber(-0.003)).toBe("-0.003");
  });

  test("zero and larger numbers keep the compact format", () => {
    expect(formatCompactNumber(0)).toBe("0");
    expect(formatCompactNumber(18234567)).toBe("18.2M");
    expect(formatCompactNumber(2500)).toBe("2.5K");
    expect(formatCompactNumber(1)).toBe("1");
  });

  test("a non-number is returned as it is", () => {
    expect(formatCompactNumber("n/a")).toBe("n/a");
  });
});

describe("exact values never read as zero", () => {
  test("a value below 1e-20 keeps its own form", () => {
    expect(formatExactNumber(1e-21)).toBe("1e-21");
    expect(formatExactNumber(-1e-25)).toBe("-1e-25");
    expect(formatExactNumber("1e-21")).toBe("1e-21");
  });
  test("other values keep their grouping", () => {
    expect(formatExactNumber(0)).toBe("0");
    expect(formatExactNumber(0.00000012)).toBe("0.00000012");
    expect(formatExactNumber(4200000000000)).toBe("4,200,000,000,000");
  });
});

describe("full tooltip values keep their digits", () => {
  test("small values keep three significant digits", () => {
    expect(formatFullNumber(0.012)).toBe("0.012");
    expect(formatFullNumber(0.018)).toBe("0.018");
    expect(formatFullNumber(0.123456)).toBe("0.123");
  });

  test("grouped values keep their decimals", () => {
    expect(formatFullNumber(15234567.89)).toBe("15,234,567.89");
    expect(formatFullNumber(0)).toBe("0");
    expect(formatFullNumber("n/a")).toBe("n/a");
  });
});

describe("value labels keep three significant digits", () => {
  test("neighbouring values read differently", () => {
    expect(formatLabelNumber(1249000)).toBe("1.25M");
    expect(formatLabelNumber(1250000)).toBe("1.25M");
    expect(formatLabelNumber(1349999)).toBe("1.35M");
    expect(formatLabelNumber(82812)).toBe("82.8K");
  });

  test("quarters and small values are not rounded to one decimal", () => {
    expect(formatLabelNumber(0.25)).toBe("0.25");
    expect(formatLabelNumber(0.012)).toBe("0.012");
    expect(formatLabelNumber(-999999)).toBe("-1M");
  });
});
