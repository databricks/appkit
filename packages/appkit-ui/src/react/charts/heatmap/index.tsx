import { createChart } from "../create-chart";
import type { HeatmapChartProps } from "../types";

/**
 * Heatmap Chart component for matrix-style data visualization.
 *
 * **Use when:** finding where a measure is high or low across two dimensions (weekday by hour, cohort by period).
 *
 * **Not when:** under 3 by 3 cells (grouped BarChart); over 30 columns (aggregate in SQL).
 *
 * **Rows:** one per cell; name the roles with `columnKey`, `rowKey` and `valueKey`.
 *
 * **Gotchas:** repeated cells are summed with a warning; weekdays, months, numbers and dates are put in order (`xOrder`/`yOrder` override). Use `colorPalette="diverging"` for values around 0.
 *
 * **Important:** This component uses Apache ECharts architecture. Configure it via props, not by passing child components.
 *
 * **Data:** pass `queryKey` (and `parameters`) when the chart owns its query. Pass `data={rows}` when several
 * elements share one result (a KPI, a chart and a table fed by one `useAnalyticsQuery`), or for stub rows while
 * the UI is built first; add `loading` and `error` so the chart shows those states in its box.
 *
 * Data should be in "long format" with three fields:
 * - columnKey (or xKey): X-axis category (columns)
 * - rowKey (or yAxisKey): Y-axis category (rows)
 * - valueKey (or yKey): The numeric value for each cell
 */
export const HeatmapChart = createChart<HeatmapChartProps>(
  "heatmap",
  "HeatmapChart",
);
