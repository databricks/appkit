// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";

import { PickupZonesPanel } from "./pickup-zones-panel";

const twoZones = [
  { zip: "10001", trips: 12, avgFare: 13.5 },
  { zip: "10003", trips: 8, avgFare: 9.25 },
];

// BarChart renders an ECharts canvas: echarts initializes on a canvas
// context jsdom does not implement. Everything the tests assert lives in
// the table and the panel's states, so the chart is stubbed out.
const mockAnalyticsQuery = vi.fn();
vi.mock("@databricks/appkit-ui/react", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  BarChart: () => <div data-testid="bar-chart" />,
  useAnalyticsQuery: (...args: unknown[]) => mockAnalyticsQuery(...args),
}));

const mockToolResult = vi.fn();
vi.mock("@databricks/appkit-ui/react/beta/mcp", () => ({
  useToolResult: () => mockToolResult(),
}));

const view = async () =>
  (await import("../../../mcp/views/pickup-zones")).default;

afterEach(cleanup);

describe("pickup-zones MCP view (thin wrapper)", () => {
  test("renders the zones from structuredContent in the table", async () => {
    mockToolResult.mockReturnValue({
      structuredContent: { zones: twoZones },
      isError: false,
      args: { limit: 10 },
      theme: "light",
      callTool: vi.fn(),
    });
    const PickupZones = await view();
    render(<PickupZones />);

    const panel = screen.getByRole("region", { name: "Top pickup zones" });
    expect(within(panel).getByText("10001")).toBeTruthy();
    expect(within(panel).getByText("10003")).toBeTruthy();
    expect(within(panel).getByText("$13.50")).toBeTruthy();
    expect(within(panel).getByText("$9.25")).toBeTruthy();
    // The limit buttons come from onLimitChange (they sit outside the
    // table's labelled section).
    expect(screen.getByText("Top 25")).toBeTruthy();
  });

  test("hostError shows the retry alert and no table", async () => {
    mockToolResult.mockReturnValue({
      structuredContent: undefined,
      isError: true,
      args: undefined,
      theme: undefined,
      callTool: vi.fn(),
    });
    const PickupZones = await view();
    render(<PickupZones />);

    expect(screen.getAllByRole("alert")[0].textContent).toMatch(
      /top_pickup_zones tool call failed/,
    );
    expect(screen.queryByRole("region")).toBeNull();
  });

  test("before the first host result it shows loading, not the empty state", async () => {
    mockToolResult.mockReturnValue({
      structuredContent: undefined,
      isError: false,
      args: undefined,
      theme: undefined,
      callTool: vi.fn(),
    });
    const PickupZones = await view();
    render(<PickupZones />);

    expect(screen.getByRole("status").textContent).toBe(
      "Loading pickup zones…",
    );
    expect(screen.queryByText(/No pickup zones/)).toBeNull();
  });
});

describe("pickup-zones page", () => {
  async function renderPage(result: {
    data: unknown[] | null;
    loading: boolean;
    error: string | null;
  }) {
    mockAnalyticsQuery.mockReturnValue(result);
    const { Route } = await import("../../routes/pickup-zones.route");
    const Component = Route.options.component;
    if (!Component) throw new Error("the /pickup-zones route has no component");
    render(<Component />);
  }

  test("renders the same zones from useAnalyticsQuery", async () => {
    await renderPage({
      data: [
        { pickup_zip: "10001", trip_count: 12, avg_fare: 13.5 },
        { pickup_zip: "10003", trip_count: 8, avg_fare: 9.25 },
      ],
      loading: false,
      error: null,
    });

    const panel = screen.getByRole("region", { name: "Top pickup zones" });
    expect(within(panel).getByText("10001")).toBeTruthy();
    expect(within(panel).getByText("10003")).toBeTruthy();
    expect(within(panel).getByText("$13.50")).toBeTruthy();
    // No onLimitChange on the page: the limit buttons stay hidden.
    expect(screen.queryByText("Top 25")).toBeNull();
    expect(screen.getByText(/same component as the/i)).toBeTruthy();
  });

  test("a NULL average fare shows a dash; a NULL zip is skipped", async () => {
    await renderPage({
      data: [
        { pickup_zip: null, trip_count: 99, avg_fare: 10 },
        { pickup_zip: "10001", trip_count: 12, avg_fare: null },
      ],
      loading: false,
      error: null,
    });

    const panel = screen.getByRole("region", { name: "Top pickup zones" });
    expect(within(panel).getByText("10001")).toBeTruthy();
    expect(within(panel).getByText("—")).toBeTruthy();
    expect(within(panel).queryByText("99")).toBeNull();
  });

  test("a failed query shows only the error", async () => {
    await renderPage({
      data: null,
      loading: false,
      error: "Warehouse unavailable",
    });

    expect(screen.getByRole("alert").textContent).toBe("Warehouse unavailable");
    expect(screen.queryByText(/No pickup zones/)).toBeNull();
  });
});

describe("PickupZonesPanel", () => {
  test("empty zones show the empty state", () => {
    render(<PickupZonesPanel zones={[]} limit={10} />);
    expect(screen.getByRole("status").textContent).toMatch(/No pickup zones/);
  });

  test("an error with no zones shows the error", () => {
    render(<PickupZonesPanel zones={[]} limit={10} error="boom" />);
    expect(screen.getByRole("alert").textContent).toBe("boom");
  });
});
