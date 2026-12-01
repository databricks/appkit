import { cleanup, render, screen } from "@testing-library/react";
import { tableFromArrays } from "apache-arrow";
import { afterEach, describe, expect, test, vi } from "vitest";

const mockUseAnalyticsQuery = vi.fn();

vi.mock("../../hooks/use-analytics-query", () => ({
  useAnalyticsQuery: (...args: unknown[]) => mockUseAnalyticsQuery(...args),
}));

import { DataTable } from "../data-table";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("DataTable data mode", () => {
  test("renders rows passed as data without fetching", () => {
    render(
      <DataTable
        data={[
          { region: "EMEA", orders: 12 },
          { region: "APAC", orders: 7 },
        ]}
      />,
    );
    expect(mockUseAnalyticsQuery).not.toHaveBeenCalled();
    expect(screen.getByText("EMEA")).toBeTruthy();
    expect(screen.getByText("APAC")).toBeTruthy();
  });

  test("accepts an Arrow Table", () => {
    const table = tableFromArrays({
      region: ["EMEA", "AMER"],
      orders: Int32Array.from([3, 4]),
    });
    render(<DataTable data={table} />);
    expect(screen.getByText("AMER")).toBeTruthy();
  });

  test("shows loading and error states in data mode", () => {
    const { rerender } = render(<DataTable data={[]} loading />);
    expect(screen.queryByText("No data available")).toBeNull();
    rerender(<DataTable data={[]} error="boom" />);
    expect(screen.getByText(/boom/)).toBeTruthy();
  });
});
