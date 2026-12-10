import { createChart } from "../create-chart";
import type { LineChartProps } from "../types";

/**
 * Line Chart component for time-series and trend visualization.
 *
 * **Use when:** a measure changes over time.
 *
 * **Not when:** under 4 periods (vertical BarChart); over 5 series (top 4 plus "Other" in SQL).
 *
 * **Rows:** one per period, a DATE or TIMESTAMP column and a measure; several series as one column each or long rows plus `seriesKey`.
 *
 * **Gotchas:** the x axis is a time axis only when every `xKey` value is a date. Missing values draw as 0 unless `defaults="v3"`, which leaves a gap. Lines are smoothed unless `smooth={false}` or `defaults="v3"`. For a KPI tile use `sparkline`.
 *
 * **Important:** This component uses Apache ECharts architecture. Configure it via props, not by passing child components.
 *
 * **Data:** pass `queryKey` (and `parameters`) when the chart owns its query. Pass `data={rows}` when several
 * elements share one result (a KPI, a chart and a table fed by one `useAnalyticsQuery`), or for stub rows while
 * the UI is built first; add `loading` and `error` so the chart shows those states in its box.
 */
export const LineChart = createChart<LineChartProps>("line", "LineChart");
