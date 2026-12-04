import { tableFromArrays } from "apache-arrow";
import { describe, expect, test, vi } from "vitest";

import { initializeTypeIdSets } from "@/js/arrow";

import { normalizeChartData, normalizeHeatmapData } from "../normalize";

describe("normalizeChartData", () => {
  describe("JSON data - categorical", () => {
    test("detects categorical data with string x-axis", () => {
      const data = [
        { name: "Product A", sales: 100 },
        { name: "Product B", sales: 200 },
        { name: "Product C", sales: 150 },
      ];

      const result = normalizeChartData(data);

      expect(result.chartType).toBe("categorical");
      expect(result.xField).toBe("name");
      expect(result.xData).toEqual(["Product A", "Product B", "Product C"]);
      expect(result.yFields).toContain("sales");
      expect(result.yDataMap.sales).toEqual([100, 200, 150]);
    });

    test("handles multiple y-fields", () => {
      const data = [
        { category: "A", sales: 100, profit: 20, cost: 80 },
        { category: "B", sales: 200, profit: 50, cost: 150 },
      ];

      const result = normalizeChartData(data);

      expect(result.xField).toBe("category");
      expect(result.yFields).toContain("sales");
      expect(result.yFields).toContain("profit");
      expect(result.yFields).toContain("cost");
      expect(result.yDataMap.sales).toEqual([100, 200]);
      expect(result.yDataMap.profit).toEqual([20, 50]);
    });

    test("handles numeric string values (SQL decimals)", () => {
      const data = [
        { name: "A", value: "123.45" },
        { name: "B", value: "678.90" },
      ];

      const result = normalizeChartData(data);

      // Numeric strings should be converted to numbers for y-values
      expect(result.yDataMap.value).toEqual([123.45, 678.9]);
    });

    test("respects explicit xKey override", () => {
      const data = [
        { id: 1, name: "A", value: 100 },
        { id: 2, name: "B", value: 200 },
      ];

      const result = normalizeChartData(data, "id");

      expect(result.xField).toBe("id");
      expect(result.xData).toEqual([1, 2]);
    });

    test("respects explicit yKey override (single)", () => {
      const data = [
        { name: "A", sales: 100, profit: 20 },
        { name: "B", sales: 200, profit: 50 },
      ];

      const result = normalizeChartData(data, undefined, "profit");

      expect(result.yFields).toEqual(["profit"]);
      expect(result.yDataMap.profit).toEqual([20, 50]);
      expect(result.yDataMap.sales).toBeUndefined();
    });

    test("respects explicit yKey override (array)", () => {
      const data = [
        { name: "A", sales: 100, profit: 20, cost: 80 },
        { name: "B", sales: 200, profit: 50, cost: 150 },
      ];

      const result = normalizeChartData(data, undefined, ["sales", "profit"]);

      expect(result.yFields).toEqual(["sales", "profit"]);
      expect(result.yDataMap.sales).toEqual([100, 200]);
      expect(result.yDataMap.profit).toEqual([20, 50]);
      expect(result.yDataMap.cost).toBeUndefined();
    });

    test("excludes fields ending with _id from name detection", () => {
      const data = [
        { user_id: 1, category: "Electronics", value: 100 },
        { user_id: 2, category: "Books", value: 200 },
      ];

      const result = normalizeChartData(data);

      // Should prefer 'category' over 'user_id' for x-axis
      expect(result.xField).toBe("category");
      expect(result.xData).toEqual(["Electronics", "Books"]);
    });

    test("uses all non-x fields as y-fields when no numeric fields detected", () => {
      const data = [
        { name: "A", status: "active", type: "primary" },
        { name: "B", status: "inactive", type: "secondary" },
      ];

      const result = normalizeChartData(data);

      expect(result.xField).toBe("name");
      expect(result.yFields).toContain("status");
      expect(result.yFields).toContain("type");
    });
  });

  describe("JSON data - time-series", () => {
    test("detects time-series data with ISO date strings", () => {
      const data = [
        { date: "2025-01-01", value: 100 },
        { date: "2025-01-02", value: 200 },
        { date: "2025-01-03", value: 150 },
      ];

      const result = normalizeChartData(data);

      expect(result.chartType).toBe("timeseries");
      expect(result.xField).toBe("date");
      // Dates should be converted to timestamps
      expect(typeof result.xData[0]).toBe("number");
    });

    test("detects time-series with date field patterns", () => {
      const data = [
        { timestamp: "2025-01-01T10:00:00Z", count: 5 },
        { timestamp: "2025-01-01T11:00:00Z", count: 10 },
      ];

      const result = normalizeChartData(data);

      expect(result.chartType).toBe("timeseries");
      expect(result.xField).toBe("timestamp");
    });

    test("sorts time-series data in ascending order", () => {
      const shuffledData = [
        { date: "2025-01-01", value: 100 },
        { date: "2025-01-03", value: 300 },
        { date: "2025-01-02", value: 200 },
      ];

      const result = normalizeChartData(shuffledData);

      // First timestamp should be earliest after sorting
      expect(result.xData[0]).toBeLessThan(result.xData[1] as number);
      expect(result.xData[1]).toBeLessThan(result.xData[2] as number);
    });

    test("converts ISO date strings to timestamps", () => {
      const data = [{ date: "2025-01-15T12:00:00Z", value: 100 }];

      const result = normalizeChartData(data);

      const expectedTimestamp = new Date("2025-01-15T12:00:00Z").getTime();
      expect(result.xData[0]).toBe(expectedTimestamp);
    });

    // Spark JSON_ARRAY separates date and time with a space rather than "T".
    // Detection and sorting must agree on that form, or the rows reach the
    // chart in whatever order SQL returned them.
    test("sorts space-separated SQL timestamps", () => {
      const shuffledData = [
        { created_at: "2025-01-01 00:00:00", arr: 100 },
        { created_at: "2025-03-01 00:00:00", arr: 300 },
        { created_at: "2025-02-01 00:00:00", arr: 200 },
      ];

      const result = normalizeChartData(shuffledData);

      expect(result.chartType).toBe("timeseries");
      expect(result.yDataMap.arr).toEqual([100, 200, 300]);
      expect(result.xData[0]).toBeLessThan(result.xData[1] as number);
      expect(result.xData[1]).toBeLessThan(result.xData[2] as number);
    });

    test("treats a date-shaped but unparseable value as categorical", () => {
      const data = [
        { created_at: "2025-01-01 not-a-time", arr: 100 },
        { created_at: "2025-03-01 also-not", arr: 300 },
      ];

      const result = normalizeChartData(data);

      expect(result.chartType).toBe("categorical");
      expect(result.xData).toEqual([
        "2025-01-01 not-a-time",
        "2025-03-01 also-not",
      ]);
    });
  });

  describe("edge cases", () => {
    test("returns default structure for empty array", () => {
      const result = normalizeChartData([]);

      expect(result.xData).toEqual([]);
      expect(result.yFields).toBeDefined();
      expect(result.chartType).toBe("categorical");
    });

    test("handles null values in data", () => {
      const data = [
        { name: "A", value: 100 },
        { name: "B", value: null },
        { name: "C", value: 300 },
      ];

      const result = normalizeChartData(data);

      // Null y-values should be converted to 0
      expect(result.yDataMap.value).toEqual([100, 0, 300]);
    });

    test("handles undefined values in data", () => {
      const data = [
        { name: "A", value: 100 },
        { name: "B" }, // value is undefined
        { name: "C", value: 300 },
      ];

      const result = normalizeChartData(data);

      // Undefined y-values should be converted to 0
      expect(result.yDataMap.value).toEqual([100, 0, 300]);
    });

    test("handles single row of data", () => {
      const data = [{ name: "Only One", value: 42 }];

      const result = normalizeChartData(data);

      expect(result.xData).toEqual(["Only One"]);
      expect(result.yDataMap.value).toEqual([42]);
    });

    test("handles data with only one column", () => {
      const data = [{ value: 100 }, { value: 200 }, { value: 300 }];

      const result = normalizeChartData(data);

      // When there's only one column, it becomes both x and potentially y
      expect(result.xData.length).toBe(3);
    });

    test("handles bigint values", () => {
      const data = [
        { name: "A", value: BigInt(9007199254740991) },
        { name: "B", value: BigInt(123) },
      ];

      const result = normalizeChartData(data);

      // BigInt should be converted to number
      expect(typeof result.yDataMap.value[0]).toBe("number");
      expect(typeof result.yDataMap.value[1]).toBe("number");
    });

    test("handles mixed valid and invalid numeric strings", () => {
      const data = [
        { name: "A", value: "100" },
        { name: "B", value: "not a number" },
        { name: "C", value: "200.50" },
      ];

      const result = normalizeChartData(data);

      expect(result.yDataMap.value[0]).toBe(100);
      expect(result.yDataMap.value[1]).toBe("not a number"); // Non-numeric stays as string
      expect(result.yDataMap.value[2]).toBe(200.5);
    });

    test('labels null x-values "(null)"', () => {
      const data = [
        { name: null, value: 100 },
        { name: "B", value: 200 },
      ];

      const result = normalizeChartData(data);

      expect(result.xData[0]).toBe("(null)");
      expect(result.xData[1]).toBe("B");
    });

    test("handles boolean values by converting to string", () => {
      const data = [
        { name: "A", active: true },
        { name: "B", active: false },
      ];

      const result = normalizeChartData(data);

      // Boolean values are converted to string representation
      expect(result.yDataMap.active).toEqual(["true", "false"]);
    });

    test("handles object values by converting to string", () => {
      const data = [
        { name: "A", meta: { nested: true } },
        { name: "B", meta: { nested: false } },
      ];

      const result = normalizeChartData(data);

      // Objects are converted via String()
      expect(result.yDataMap.meta[0]).toBe("[object Object]");
      expect(result.yDataMap.meta[1]).toBe("[object Object]");
    });
  });

  describe("orientation", () => {
    test("horizontal orientation prioritizes name fields", () => {
      const data = [
        { date: "2025-01-01", name: "A", value: 100 },
        { date: "2025-01-02", name: "B", value: 200 },
      ];

      const result = normalizeChartData(
        data,
        undefined,
        undefined,
        "horizontal",
      );

      expect(result.chartType).toBe("categorical");
      expect(result.xField).toBe("name");
    });
  });

  describe("number-like x values by chart type", () => {
    const codes = [
      { code: "10", value: 1 },
      { code: "9", value: 2 },
      { code: "02", value: 3 },
    ];

    test.each(["bar", "pie", "donut", "radar"] as const)(
      "%s keeps string categories as strings, in data order",
      (chartType) => {
        const result = normalizeChartData(
          codes,
          "code",
          "value",
          undefined,
          chartType,
        );

        expect(result.xData).toEqual(["10", "9", "02"]);
        expect(result.yDataMap.value).toEqual([1, 2, 3]);
      },
    );

    test("horizontal bar keeps string categories as strings, in data order", () => {
      const result = normalizeChartData(
        codes,
        "code",
        "value",
        "horizontal",
        "bar",
      );

      expect(result.xData).toEqual(["10", "9", "02"]);
      expect(result.yDataMap.value).toEqual([1, 2, 3]);
    });

    test("bar with mixed numbers and strings keeps data order", () => {
      const data = [
        { code: 10, value: 1 },
        { code: "9", value: 2 },
        { code: "02", value: 3 },
      ];

      const result = normalizeChartData(
        data,
        "code",
        "value",
        undefined,
        "bar",
      );

      expect(result.xData).toEqual([10, "9", "02"]);
      expect(result.yDataMap.value).toEqual([1, 2, 3]);
    });

    test("bar with real numbers on x still sorts ascending", () => {
      const data = [
        { code: 10, value: 1 },
        { code: 9, value: 2 },
        { code: 2, value: 3 },
      ];

      const result = normalizeChartData(
        data,
        "code",
        "value",
        undefined,
        "bar",
      );

      expect(result.xData).toEqual([2, 9, 10]);
      expect(result.yDataMap.value).toEqual([3, 2, 1]);
    });

    test.each(["line", "area", "scatter"] as const)(
      "%s still sorts number-like strings numerically",
      (chartType) => {
        const result = normalizeChartData(
          codes,
          "code",
          "value",
          undefined,
          chartType,
        );

        expect(result.xData).toEqual([2, 9, 10]);
        expect(result.yDataMap.value).toEqual([3, 2, 1]);
        expect(result.rowIndex).toEqual([2, 1, 0]);
      },
    );

    test("an explicit category axis keeps numeric-looking labels and source order", () => {
      const result = normalizeChartData(codes, "code", "value", undefined, {
        chartType: "line",
        xType: "category",
      });
      expect(result.xData).toEqual(["10", "9", "02"]);
      expect(result.yDataMap.value).toEqual([1, 2, 3]);
      expect(result.rowIndex).toEqual([0, 1, 2]);
    });

    test("bar with an Arrow string column keeps string categories, in data order", async () => {
      await initializeTypeIdSets();
      const table = tableFromArrays({
        code: ["10", "9", "02"],
        value: Float64Array.from([1, 2, 3]),
      });

      const result = normalizeChartData(
        table,
        "code",
        "value",
        undefined,
        "bar",
      );

      expect(result.xData).toEqual(["10", "9", "02"]);
      expect(result.yDataMap.value).toEqual([1, 2, 3]);
    });
  });
});

describe("normalizeHeatmapData", () => {
  test("extracts x, y, value triplets", () => {
    const data = [
      { hour: "9AM", day: "Mon", count: 10 },
      { hour: "10AM", day: "Mon", count: 20 },
      { hour: "9AM", day: "Tue", count: 15 },
      { hour: "10AM", day: "Tue", count: 25 },
    ];

    const result = normalizeHeatmapData(data, "hour", "day", "count");

    expect(result.xData).toContain("9AM");
    expect(result.xData).toContain("10AM");
    expect(result.yAxisData).toContain("Mon");
    expect(result.yAxisData).toContain("Tue");
  });

  test("calculates min/max values correctly", () => {
    const data = [
      { x: "A", y: "1", value: 10 },
      { x: "B", y: "1", value: 50 },
      { x: "A", y: "2", value: 25 },
      { x: "B", y: "2", value: 5 },
    ];

    const result = normalizeHeatmapData(data, "x", "y", "value");

    expect(result.min).toBe(5);
    expect(result.max).toBe(50);
  });

  test("formats data as [xIndex, yIndex, value] tuples", () => {
    const data = [
      { col: "A", row: "1", val: 100 },
      { col: "B", row: "1", val: 200 },
    ];

    const result = normalizeHeatmapData(data, "col", "row", "val");

    // Each heatmap data point should be [xIndex, yIndex, value]
    expect(result.heatmapData.length).toBe(2);
    expect(result.heatmapData[0]).toHaveLength(3);
    expect(typeof result.heatmapData[0][0]).toBe("number"); // xIndex
    expect(typeof result.heatmapData[0][1]).toBe("number"); // yIndex
    expect(typeof result.heatmapData[0][2]).toBe("number"); // value
  });

  test("handles numeric string values", () => {
    const data = [
      { x: "A", y: "1", value: "123.45" },
      { x: "B", y: "1", value: "678.90" },
    ];

    const result = normalizeHeatmapData(data, "x", "y", "value");

    // Values should be converted to numbers
    const values = result.heatmapData.map((d) => d[2]);
    expect(values).toContain(123.45);
    expect(values).toContain(678.9);
  });

  test("returns empty structure for empty data", () => {
    const result = normalizeHeatmapData([]);

    expect(result.xData).toEqual([]);
    expect(result.yAxisData).toEqual([]);
    expect(result.heatmapData).toEqual([]);
    expect(result.min).toBe(0);
    expect(result.max).toBe(0);
  });

  test("auto-detects fields when not provided", () => {
    const data = [
      { col: "A", row: "1", value: 100 },
      { col: "B", row: "2", value: 200 },
    ];

    // Don't provide explicit keys
    const result = normalizeHeatmapData(data);

    // Should use first 3 columns in order
    expect(result.xField).toBe("col");
    expect(result.xData).toContain("A");
    expect(result.xData).toContain("B");
  });

  test("preserves unique categories for x and y axes", () => {
    const data = [
      { x: "A", y: "1", v: 10 },
      { x: "A", y: "2", v: 20 },
      { x: "B", y: "1", v: 30 },
      { x: "B", y: "2", v: 40 },
    ];

    const result = normalizeHeatmapData(data, "x", "y", "v");

    // Should have unique x values
    expect(result.xData).toEqual(["A", "B"]);
    // Should have unique y values
    expect(result.yAxisData).toEqual(["1", "2"]);
    // Should have all 4 data points
    expect(result.heatmapData).toHaveLength(4);
  });

  test("handles null values as zero", () => {
    const data = [
      { x: "A", y: "1", value: 100 },
      { x: "B", y: "1", value: null },
    ];

    const result = normalizeHeatmapData(data, "x", "y", "value");

    const values = result.heatmapData.map((d) => d[2]);
    expect(values).toContain(100);
    expect(values).toContain(0); // null converted to 0
  });

  test("handles negative values for min/max", () => {
    const data = [
      { x: "A", y: "1", value: -50 },
      { x: "B", y: "1", value: 25 },
      { x: "A", y: "2", value: -10 },
    ];

    const result = normalizeHeatmapData(data, "x", "y", "value");

    expect(result.min).toBe(-50);
    expect(result.max).toBe(25);
  });

  test("uses first value when valueKey is an array", () => {
    const data = [
      { x: "A", y: "1", val1: 100, val2: 200 },
      { x: "B", y: "1", val1: 300, val2: 400 },
    ];

    const result = normalizeHeatmapData(data, "x", "y", ["val1", "val2"]);

    // Should use first value key from array
    expect(result.yFields).toEqual(["val1"]);
    const values = result.heatmapData.map((d) => d[2]);
    expect(values).toContain(100);
    expect(values).toContain(300);
  });

  test("handles all zero values", () => {
    const data = [
      { x: "A", y: "1", value: 0 },
      { x: "B", y: "1", value: 0 },
    ];

    const result = normalizeHeatmapData(data, "x", "y", "value");

    expect(result.min).toBe(0);
    expect(result.max).toBe(0);
  });

  test("handles single data point", () => {
    const data = [{ x: "A", y: "1", value: 42 }];

    const result = normalizeHeatmapData(data, "x", "y", "value");

    expect(result.xData).toEqual(["A"]);
    expect(result.yAxisData).toEqual(["1"]);
    expect(result.heatmapData).toEqual([[0, 0, 42]]);
    expect(result.min).toBe(42);
    expect(result.max).toBe(42);
  });
});

describe("x axis type from the xKey values", () => {
  test("a measure whose name contains `time` does not make a time axis", () => {
    const data = [
      { category: "A", avg_response_time: 12 },
      { category: "B", avg_response_time: 15 },
    ];
    const result = normalizeChartData(data, "category", "avg_response_time");
    expect(result.chartType).toBe("categorical");
    expect(result.xAxisType).toBe("category");
    expect(result.xData).toEqual(["A", "B"]);
  });

  test.each(["previous_period", "lifetime_value", "update_count"])(
    "an unused column named %s does not change the axis",
    (extra) => {
      const data = [
        { region: "East", revenue: 10, [extra]: 1 },
        { region: "West", revenue: 20, [extra]: 2 },
      ];
      expect(normalizeChartData(data, "region", "revenue").chartType).toBe(
        "categorical",
      );
    },
  );

  test("an unused column that holds dates does not change the axis", () => {
    const data = [
      { region: "East", revenue: 10, as_of: "2026-01-01" },
      { region: "West", revenue: 20, as_of: "2026-01-02" },
    ];
    const result = normalizeChartData(data, "region", "revenue");
    expect(result.chartType).toBe("categorical");
    expect(result.xData).toEqual(["East", "West"]);
  });

  test("an xKey that holds dates gives a time axis whatever its name", () => {
    const data = [
      { bucket: "2026-01-02", n: 2 },
      { bucket: "2026-01-01", n: 1 },
    ];
    const result = normalizeChartData(data, "bucket", "n");
    expect(result.chartType).toBe("timeseries");
    expect(result.yDataMap.n).toEqual([1, 2]);
  });

  test("xType overrides the inferred type", () => {
    const data = [
      { day: "2026-01-01", n: 1 },
      { day: "2026-01-02", n: 2 },
    ];
    const result = normalizeChartData(data, "day", "n", undefined, {
      xType: "category",
    });
    expect(result.chartType).toBe("categorical");
    expect(result.xAxisType).toBe("category");
    expect(result.xData).toEqual(["2026-01-01", "2026-01-02"]);
  });
});

describe("axis type ignores column names and the first row", () => {
  test.each(["month", "period"])(
    "YYYY-MM strings under %s are categories",
    (key) => {
      const data = [
        { [key]: "2026-01", n: 1 },
        { [key]: "2026-02", n: 2 },
      ];
      expect(normalizeChartData(data, key, "n").chartType).toBe("categorical");
    },
  );

  test.each(["ts", "timestamp"])(
    "epoch numbers under %s get the same axis",
    (key) => {
      const data = [
        { [key]: 1767225600000, n: 1 },
        { [key]: 1767312000000, n: 2 },
      ];
      expect(normalizeChartData(data, key, "n").chartType).toBe("categorical");
    },
  );

  test("a null in the first row keeps a date column on a time axis", () => {
    const data = [
      { day: null, n: 0 },
      { day: "2026-01-01", n: 1 },
      { day: "2026-01-02", n: 2 },
    ];
    expect(normalizeChartData(data, "day", "n").chartType).toBe("timeseries");
  });
});

describe("scatter auto-detection", () => {
  test("uptime_pct is not taken as a date column", () => {
    const data = [
      { customer: "a", monthly_spend: 100, uptime_pct: 99.1 },
      { customer: "b", monthly_spend: 200, uptime_pct: 98.4 },
    ];
    const result = normalizeChartData(data);
    expect(result.chartType).toBe("categorical");
    expect(result.xField).toBe("customer");
    expect(result.yFields).toEqual(["monthly_spend", "uptime_pct"]);
  });
});

describe("one key given", () => {
  const data = [
    { monthly_spend: 100, uptime_pct: 99.1 },
    { monthly_spend: 200, uptime_pct: 98.4 },
  ];

  test("xKey alone: y is another column", () => {
    const result = normalizeChartData(data, "uptime_pct");
    expect(result.xField).toBe("uptime_pct");
    expect(result.yFields).toEqual(["monthly_spend"]);
  });

  test("yKey alone: x is another column", () => {
    const result = normalizeChartData(data, undefined, "monthly_spend");
    expect(result.yFields).toEqual(["monthly_spend"]);
    expect(result.xField).toBe("uptime_pct");
  });
});

describe("missing measures", () => {
  const data = [
    { day: "2026-01-01", n: 1 },
    { day: "2026-01-02", n: null },
    { day: "2026-01-03" },
    { day: "2026-01-04", n: "" },
    { day: "2026-01-05", n: 5 },
  ];

  test("without v3, missing measures stay 0", () => {
    expect(normalizeChartData(data, "day", "n").yDataMap.n).toEqual([
      1, 0, 0, 0, 5,
    ]);
  });

  test("keepNulls exposes gaps without changing the legacy zero-filled map", () => {
    const result = normalizeChartData(data, "day", "n", undefined, {
      keepNulls: true,
    });
    expect(result.yDataMap.n).toEqual([1, 0, 0, 0, 5]);
    expect(result.yDataMapWithNulls?.n).toEqual([1, null, null, null, 5]);
  });

  test("Arrow keepNulls exposes gaps and preserves legacy values", async () => {
    const { tableFromArrays } = await import("apache-arrow");
    const table = tableFromArrays({ label: ["a", "b"], value: [1, null] });
    const result = normalizeChartData(table, "label", "value", undefined, {
      keepNulls: true,
    });
    expect(result.yDataMap.value).toEqual([1, 0]);
    expect(result.yDataMapWithNulls?.value).toEqual([1, null]);
  });

  test("heatmap: a missing value is an empty cell with keepNulls", () => {
    const rows = [
      { x: "a", y: "r", v: 2 },
      { x: "b", y: "r", v: null },
      { x: "c", y: "r", v: 8 },
    ];
    const legacy = normalizeHeatmapData(rows, "x", "y", "v");
    expect(legacy.heatmapData).toEqual([
      [0, 0, 2],
      [1, 0, 0],
      [2, 0, 8],
    ]);
    const v3 = normalizeHeatmapData(rows, "x", "y", "v", { keepNulls: true });
    expect(v3.heatmapData).toEqual([
      [0, 0, 2],
      [2, 0, 8],
    ]);
    expect(v3.min).toBe(2);
    expect(v3.xData).toEqual(["a", "b", "c"]);
  });
});

describe("heatmap non-numeric values", () => {
  test("text and booleans are empty cells with a warning, not 0", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const rows = [
      { x: "a", y: "r", v: 10 },
      { x: "b", y: "r", v: "high" },
      { x: "c", y: "r", v: true },
      { x: "d", y: "r", v: "1,234.5" },
      { x: "e", y: "r", v: 20 },
    ];
    const result = normalizeHeatmapData(rows, "x", "y", "v");
    expect(result.heatmapData).toEqual([
      [0, 0, 10],
      [4, 0, 20],
    ]);
    expect(result.min).toBe(10);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain("3 value(s)");
    warn.mockRestore();
  });
});

describe("category values without a chart type override", () => {
  test("numeric-looking strings keep their text and row order", () => {
    const n = normalizeChartData(
      [
        { code: "007", v: 7 },
        { code: "010", v: 10 },
        { code: "003", v: 3 },
      ],
      "code",
      "v",
    );
    expect(n.xData).toEqual(["007", "010", "003"]);
    expect(n.yDataMap.v).toEqual([7, 10, 3]);
  });

  test("numeric years keep the row order, with or without an Other row", () => {
    expect(
      normalizeChartData(
        [
          { year: 2024, v: 1 },
          { year: 2022, v: 2 },
        ],
        "year",
        "v",
      ).xData,
    ).toEqual([2024, 2022]);
    expect(
      normalizeChartData(
        [
          { year: 2024, v: 1 },
          { year: 2022, v: 2 },
          { year: "Other", v: 3 },
        ],
        "year",
        "v",
      ).xData,
    ).toEqual([2024, 2022, "Other"]);
  });

  test("xType value still sorts a numeric axis", () => {
    expect(
      normalizeChartData(
        [
          { x: 3, v: 1 },
          { x: 1, v: 2 },
        ],
        "x",
        "v",
        undefined,
        { xType: "value" },
      ).xData,
    ).toEqual([1, 3]);
  });

  test("dates as category names stay text with xType category (pie, radar)", () => {
    expect(
      normalizeChartData(
        [
          { month: "2026-01-01", v: 1 },
          { month: "2026-02-01", v: 2 },
        ],
        "month",
        "v",
        undefined,
        { xType: "category" },
      ).xData,
    ).toEqual(["2026-01-01", "2026-02-01"]);
  });
});

describe("seriesKey pivots long rows", () => {
  const rows = [
    { day: "2026-01-01", region: "east", revenue: 1 },
    { day: "2026-01-01", region: "west", revenue: 2 },
    { day: "2026-01-02", region: "east", revenue: 3 },
    { day: "2026-01-02", region: "west", revenue: 4 },
    { day: "2026-01-03", region: "east", revenue: 5 },
  ];

  test("one series per distinct seriesKey value", () => {
    const n = normalizeChartData(rows, "day", "revenue", undefined, {
      seriesKey: "region",
    });
    expect(n.chartType).toBe("timeseries");
    expect(n.xData).toHaveLength(3);
    expect(n.yFields).toEqual(["east", "west"]);
    expect(n.yDataMap.east).toEqual([1, 3, 5]);
    expect(n.yDataMap.west).toEqual([2, 4, 0]);
  });

  test("a missing combination is a gap with keepNulls", () => {
    const n = normalizeChartData(rows, "day", "revenue", undefined, {
      seriesKey: "region",
      keepNulls: true,
    });
    expect(n.yDataMap.west).toEqual([2, 4, 0]);
    expect(n.yDataMapWithNulls?.west).toEqual([2, 4, null]);
  });

  test("keys are auto-detected without the series column", () => {
    const n = normalizeChartData(rows, undefined, undefined, undefined, {
      seriesKey: "region",
    });
    expect(n.xField).toBe("day");
    expect(n.yFields).toEqual(["east", "west"]);
  });

  test("a series named like the x column does not overwrite the x values", () => {
    const n = normalizeChartData(
      [
        { region: "north", kind: "region", revenue: 1 },
        { region: "south", kind: "region", revenue: 3 },
      ],
      "region",
      "revenue",
      undefined,
      { seriesKey: "kind" },
    );
    expect(n.xField).toBe("region");
    expect(n.xData).toEqual(["north", "south"]);
    expect(n.yDataMap.region).toEqual([1, 3]);
  });
});
