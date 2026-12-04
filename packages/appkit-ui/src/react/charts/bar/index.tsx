import { createChart } from "../create-chart";
import type { BarChartProps } from "../types";

/**
 * Bar Chart component for categorical comparisons.
 *
 * **Use when:** comparing one measure across 3 to 15 categories, or across up to 12 periods.
 *
 * **Not when:** more than 15 categories (DataTable); more than 12 periods (LineChart); 2 to 5 parts of one whole (DonutChart); one category (a KPI tile).
 *
 * **Rows:** one per category, already sorted in SQL; a category column (text) and a measure column (number). Several series: one measure column each, or long rows plus `seriesKey`.
 *
 * **Gotchas:** text categories keep their row order; numeric x values sort ascending. Use `xType="category"` to keep numeric categories in row order. Pass `orientation` if the automatic rule picks the wrong one. Cast DECIMAL to DOUBLE in SQL, or pass the strings: both parse.
 *
 * **Important:** This component uses Apache ECharts architecture. Configure it via props, not by passing child components.
 *
 * **Data:** pass `queryKey` (and `parameters`) when the chart owns its query. Pass `data={rows}` when several
 * elements share one result (a KPI, a chart and a table fed by one `useAnalyticsQuery`), or for stub rows while
 * the UI is built first; add `loading` and `error` so the chart shows those states in its box.
 */
export const BarChart = createChart<BarChartProps>("bar", "BarChart");
