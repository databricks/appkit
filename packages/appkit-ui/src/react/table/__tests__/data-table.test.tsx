import { cleanup, render, screen } from "@testing-library/react";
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

describe("DataTable with data", () => {
  test("renders the rows it is given without running a query", () => {
    render(
      <DataTable
        data={[
          { zone: "Midtown", trips: 1200 },
          { zone: "Harlem", trips: 800 },
        ]}
        testId="zones"
      />,
    );

    expect(screen.getByText("Midtown")).toBeTruthy();
    expect(screen.getByText("Harlem")).toBeTruthy();
    expect(mockUseAnalyticsQuery).not.toHaveBeenCalled();
  });
});

test("requires exactly one data source", () => {
  const validQuery = <DataTable queryKey="q" parameters={{}} />;
  const validData = <DataTable data={[]} />;
  // @ts-expect-error A data source is required.
  const missing = <DataTable />;
  // @ts-expect-error Query parameters are required with a query key.
  const missingParameters = <DataTable queryKey="q" />;
  // @ts-expect-error Query and direct data cannot be combined.
  const mixed = <DataTable queryKey="q" parameters={{}} data={[]} />;
  expect([
    validQuery,
    validData,
    missing,
    missingParameters,
    mixed,
  ]).toHaveLength(5);
});
