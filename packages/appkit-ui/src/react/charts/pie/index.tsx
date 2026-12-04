import { createChart } from "../create-chart";
import type { DonutChartProps, PieChartProps } from "../types";

/**
 * Pie Chart component for proportional data visualization.
 *
 * **Use when:** 2 to 5 parts of one whole.
 *
 * **Not when:** 6 or more parts, or parts of similar size (horizontal BarChart); negative values (BarChart); change over time (AreaChart).
 *
 * **Rows:** one per part, sorted descending: a name column and a value column. Pass both keys.
 *
 * **Gotchas:** a negative value shows an error and an all-zero result the empty state. Zero and missing slices are left out.
 *
 * **Important:** This component uses Apache ECharts architecture. Configure it via props, not by passing child components.
 *
 * **Data:** pass `queryKey` (and `parameters`) when the chart owns its query. Pass `data={rows}` when several
 * elements share one result (a KPI, a chart and a table fed by one `useAnalyticsQuery`), or for stub rows while
 * the UI is built first; add `loading` and `error` so the chart shows those states in its box.
 */
export const PieChart = createChart<PieChartProps>("pie", "PieChart");

/**
 * Donut Chart component (Pie chart with inner radius).
 *
 * **Use when:** 2 to 5 parts of one whole, with the total in the hole (`centerLabel`).
 *
 * **Not when:** 6 or more parts, or parts of similar size (horizontal BarChart); negative values (BarChart).
 *
 * **Rows:** one per part, sorted descending: a name column and a value column. Pass both keys.
 *
 * **Gotchas:** `innerRadius` is clamped to 63; `innerRadius={0}` draws a pie.
 *
 * **Important:** This component uses Apache ECharts architecture. Configure it via props, not by passing child components.
 *
 * **Data:** pass `queryKey` (and `parameters`) when the chart owns its query. Pass `data={rows}` when several
 * elements share one result (a KPI, a chart and a table fed by one `useAnalyticsQuery`), or for stub rows while
 * the UI is built first; add `loading` and `error` so the chart shows those states in its box.
 */
export const DonutChart = createChart<DonutChartProps>("donut", "DonutChart");
