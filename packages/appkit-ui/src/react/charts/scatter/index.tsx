import { createChart } from "../create-chart";
import type { ScatterChartProps } from "../types";

/**
 * Scatter Chart component for correlation and distribution visualization.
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
