import { describe, expect, test } from "vitest";

import { EMPTY_CELL, formatCell, inferColumnKind } from "../cell-format";

describe("inferColumnKind", () => {
  test.each([
    [[1, 2, null], "number"],
    [["12.50", "3"], "number"],
    [["02134", "10021"], "text"],
    [[true, false], "boolean"],
    [["2026-01-01", "2026-01-02"], "date"],
    [["2026-01-01 10:00:00", "2026-01-01"], "timestamp"],
    [[{ a: 1 }], "json"],
    [[1, "abc"], "text"],
    [[null, ""], "text"],
  ])("%j is %s", (values, kind) => {
    expect(inferColumnKind(values)).toBe(kind);
  });
});

describe("formatCell", () => {
  test("numbers keep full precision and are never abbreviated", () => {
    expect(formatCell(10021, "number")).toBe("10,021");
    expect(formatCell(2024, "number")).toBe("2024");
    expect(formatCell("15234567.891", "number")).toBe("15,234,567.891");
    expect(formatCell(-12.5, "number")).toBe("-12.5");
  });

  test("a double shows the digits it holds, not float noise", () => {
    expect(formatCell(12.333333333333334, "number")).toBe("12.3333333333333");
    expect(formatCell(0.1 + 0.2, "number")).toBe("0.3");
    // DECIMAL text is kept as written, digit for digit.
    expect(formatCell("12.333333333333334", "number")).toBe(
      "12.333333333333334",
    );
  });

  test("boolean cells read the text and numbers as well as booleans", () => {
    expect(formatCell("false", "boolean")).toBe("false");
    expect(formatCell("FALSE", "boolean")).toBe("false");
    expect(formatCell("0", "boolean")).toBe("false");
    expect(formatCell(0, "boolean")).toBe("false");
    expect(formatCell("true", "boolean")).toBe("true");
    expect(formatCell(1, "boolean")).toBe("true");
    expect(formatCell(true, "boolean")).toBe("true");
  });

  test("empty values are a dash, not 0", () => {
    expect(formatCell(null, "number")).toBe(EMPTY_CELL);
    expect(formatCell(undefined, "text")).toBe(EMPTY_CELL);
    expect(formatCell("", "number")).toBe(EMPTY_CELL);
  });

  test("other kinds", () => {
    expect(formatCell(false, "boolean")).toBe("false");
    expect(formatCell([], "json")).toBe("[]");
    expect(formatCell({ a: 1 }, "json")).toBe('{"a":1}');
    expect(formatCell("2026-01-01T10:00:00.000Z", "timestamp")).toBe(
      "2026-01-01 10:00:00 UTC",
    );
    expect(formatCell("02134", "text")).toBe("02134");
  });
});
