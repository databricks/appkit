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
