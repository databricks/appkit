import { createChart } from "../create-chart";
import type { AreaChartProps } from "../types";

/**
 * Area Chart component for trend visualization with filled areas.
 *
 * **Use when:** the split of a total changes over time (stacked), or for a running total.
 *
 * **Not when:** up to 12 periods (stacked BarChart); over 5 parts (top 4 plus "Other" in SQL); values of mixed sign.
 *
 * **Rows:** one per period and part: long rows plus `seriesKey`, or one column per part.
 *
 * **Gotchas:** pass `stacked` for composition; unstacked areas overlap. A stack of mixed-sign values logs a warning.
 *
 * **Important:** This component uses Apache ECharts architecture. Configure it via props, not by passing child components.
 *
 * **Data:** pass `queryKey` (and `parameters`) when the chart owns its query. Pass `data={rows}` when several
 * elements share one result (a KPI, a chart and a table fed by one `useAnalyticsQuery`), or for stub rows while
 * the UI is built first; add `loading` and `error` so the chart shows those states in its box.
 */
export const AreaChart = createChart<AreaChartProps>("area", "AreaChart");
