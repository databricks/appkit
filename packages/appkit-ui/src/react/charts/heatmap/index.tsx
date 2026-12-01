import { createChart } from "../create-chart";
import type { HeatmapChartProps } from "../types";

/**
 * Heatmap Chart component for matrix-style data visualization.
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
