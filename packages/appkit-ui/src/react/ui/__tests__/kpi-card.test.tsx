import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test } from "vitest";

import { KpiCard } from "../kpi-card";

afterEach(cleanup);

describe("KpiCard", () => {
  test("shows the label, value, change badge and footer", () => {
    const { container } = render(
      <KpiCard
        label="Total Revenue"
        value="$1,250.00"
        change="-20%"
        trend="down"
        summary="Down this period"
        description="Last 6 months"
      />,
    );
    expect(screen.getByText("Total Revenue")).toBeTruthy();
    expect(screen.getByText("$1,250.00")).toBeTruthy();
    const badge = container.querySelector('[data-slot="badge"]');
    expect(badge?.getAttribute("data-trend")).toBe("down");
    expect(badge?.textContent).toBe("Trending down-20%");
    expect(screen.getByText("Down this period")).toBeTruthy();
    expect(screen.getByText("Last 6 months")).toBeTruthy();
    expect(container.querySelectorAll(".lucide-trending-down")).toHaveLength(2);
    expect(container.querySelector(".lucide-trending-up")).toBeNull();
  });

  test("draws the up icon for an up trend", () => {
    const { container } = render(
      <KpiCard label="Orders" value="10" change="+5%" trend="up" summary="Up" />,
    );
    expect(container.querySelectorAll(".lucide-trending-up")).toHaveLength(2);
    expect(screen.getByText("Trending up")).toBeTruthy();
  });

  test("draws no trend icon or text when trend is unset", () => {
    const { container } = render(
      <KpiCard label="Orders" value="10" change="-3%" summary="Steady" />,
    );
    expect(screen.getByText("-3%")).toBeTruthy();
    expect(screen.getByText("Steady")).toBeTruthy();
    expect(container.querySelector("svg")).toBeNull();
    expect(screen.queryByText(/Trending/)).toBeNull();
  });

  test.each([
    ["missing", {}],
    ["empty or false", { change: "", summary: false, description: "" }],
  ])("leaves out the badge and footer when content is %s", (_, extra) => {
    const { container } = render(
      <KpiCard label="Orders" value={0} trend="up" {...extra} />,
    );
    expect(screen.getByText("0")).toBeTruthy();
    expect(container.querySelector('[data-slot="card-action"]')).toBeNull();
    expect(container.querySelector('[data-slot="card-footer"]')).toBeNull();
    expect(container.querySelector("svg")).toBeNull();
  });

  test("takes no children (they would be dropped)", () => {
    // @ts-expect-error KpiCard renders its own content
    render(<KpiCard label="Orders" value="10">extra</KpiCard>);
    expect(screen.queryByText("extra")).toBeNull();
  });

  test("shows a change of 0", () => {
    const { container } = render(
      <KpiCard label="Orders" value="10" change={0} />,
    );
    expect(
      container.querySelector('[data-slot="badge"]')?.textContent,
    ).toBe("0");
  });
});
