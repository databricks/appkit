import { createChart } from "../create-chart";
import type { RadarChartProps } from "../types";

/**
 * Radar Chart component for multi-dimensional data comparison.
 *
 * **Use when:** asked to show how one or two entities score on 4 to 8 metrics on one scale.
 *
 * **Not when:** metrics in different units (DataTable); more than 3 entities (grouped BarChart).
 *
 * **Rows:** one per entity as SQL returns them, with `metrics` naming the spokes; or one row per metric with a `yKey` per entity.
 *
 * **Gotchas:** pass `max` when the scale is known (`max={100}` for scores). Negative values show an error.
 *
 * **Important:** This component uses Apache ECharts architecture. Configure it via props, not by passing child components.
 *
 * **Data:** pass `queryKey` (and `parameters`) when the chart owns its query. Pass `data={rows}` when several
 * elements share one result (a KPI, a chart and a table fed by one `useAnalyticsQuery`), or for stub rows while
 * the UI is built first; add `loading` and `error` so the chart shows those states in its box.
 */
export const RadarChart = createChart<RadarChartProps>("radar", "RadarChart");
