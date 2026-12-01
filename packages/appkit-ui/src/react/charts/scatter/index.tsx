import { createChart } from "../create-chart";
import type { ScatterChartProps } from "../types";

/**
 * Scatter Chart component for correlation and distribution visualization.
 *
 * **Use when:** checking whether two measures are related, one point per entity.
 *
 * **Not when:** under 10 points (DataTable); over 2,000 points (aggregate in SQL first).
 *
 * **Rows:** one per entity: two numeric measures and a label column. Pass both `xKey` and `yKey`.
 *
 * **Gotchas:** a text x shows an error; DATE values on x give a time axis. A point with a missing x or y is left out.
 *
 * **Important:** This component uses Apache ECharts architecture. Configure it via props, not by passing child components.
 *
 * **Data:** pass `queryKey` (and `parameters`) when the chart owns its query. Pass `data={rows}` when several
 * elements share one result (a KPI, a chart and a table fed by one `useAnalyticsQuery`), or for stub rows while
 * the UI is built first; add `loading` and `error` so the chart shows those states in its box.
 */
export const ScatterChart = createChart<ScatterChartProps>(
  "scatter",
  "ScatterChart",
);
