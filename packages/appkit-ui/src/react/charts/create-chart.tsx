import { BaseChart } from "./base";
import type {
  AreaChartSpecificProps,
  BarChartSpecificProps,
  ChartBaseProps,
  ChartData,
  ChartDefaults,
  ChartType,
  HeatmapChartSpecificProps,
  LineChartSpecificProps,
  PieChartSpecificProps,
  RadarChartSpecificProps,
  ScatterChartSpecificProps,
  UnifiedChartProps,
} from "./types";
import { formatLabel } from "./utils";
import { ChartWrapper } from "./wrapper";

/**
 * Lists every key of `T`. The argument fails to type-check when a key of `T`
 * is missing, so these lists can't drift from the prop interfaces.
 */
function allKeys<T>() {
  return <const K extends readonly (keyof T)[]>(
    keys: K & ([keyof T] extends [K[number]] ? unknown : never),
  ): readonly string[] => keys as readonly string[];
}

const SHARED_PROPS = [
  ...allKeys<ChartBaseProps>()([
    "title",
    "showLegend",
    "colorPalette",
    "colors",
    "height",
    "className",
    "xKey",
    "yKey",
    "seriesKey",
    "xType",
    "defaults",
    "ariaLabel",
    "testId",
    "options",
    "valueFormatter",
    "onDataClick",
    "selected",
  ]),
  // Query and data mode props.
  "queryKey",
  "parameters",
  "format",
  "transformer",
  "transformRows",
  "data",
  "loading",
  "error",
];

const PIE_PROPS = allKeys<PieChartSpecificProps>()([
  "innerRadius",
  "showLabels",
  "labelPosition",
  "centerLabel",
]);

/** Props each chart type reads, beyond the shared ones. */
const CHART_PROPS: Record<ChartType, readonly string[]> = {
  bar: allKeys<BarChartSpecificProps>()([
    "orientation",
    "stacked",
    "referenceLines",
    "zoom",
    "showValues",
    "series",
  ]),
  line: allKeys<LineChartSpecificProps>()([
    "orientation",
    "sparkline",
    "referenceLines",
    "zoom",
    "series",
    "symbolSize",
    "showSymbol",
    "smooth",
    "connectNulls",
  ]),
  area: allKeys<AreaChartSpecificProps>()([
    "orientation",
    "sparkline",
    "referenceLines",
    "zoom",
    "series",
    "symbolSize",
    "showSymbol",
    "smooth",
    "connectNulls",
    "stacked",
  ]),
  scatter: allKeys<ScatterChartSpecificProps>()([
    "symbolSize",
    "referenceLines",
    "showValues",
  ]),
  pie: PIE_PROPS,
  donut: PIE_PROPS,
  radar: allKeys<RadarChartSpecificProps>()(["showArea", "max", "metrics"]),
  heatmap: allKeys<HeatmapChartSpecificProps>()([
    "yAxisKey",
    "min",
    "max",
    "showLabels",
    "xOrder",
    "yOrder",
    "columnKey",
    "rowKey",
    "valueKey",
  ]),
};

const CHART_TYPE_NAMES: Record<ChartType, string> = {
  bar: "Bar chart",
  line: "Line chart",
  area: "Area chart",
  pie: "Pie chart",
  donut: "Donut chart",
  scatter: "Scatter chart",
  radar: "Radar chart",
  heatmap: "Heatmap",
};

/**
 * Accessible name for a chart without `ariaLabel`, from its type and fields:
 * "Bar chart of revenue, cost by month".
 */
function defaultAriaLabel(
  chartType: ChartType,
  title: unknown,
  xKey: unknown,
  yKey: unknown,
): string {
  const type = CHART_TYPE_NAMES[chartType];
  if (typeof title === "string" && title) return `${type}: ${title}`;
  const ys = (Array.isArray(yKey) ? yKey : yKey ? [yKey] : []).map((y) =>
    formatLabel(String(y)).toLowerCase(),
  );
  const x =
    typeof xKey === "string" && xKey ? formatLabel(xKey).toLowerCase() : "";
  if (ys.length && x) return `${type} of ${ys.join(", ")} by ${x}`;
  if (ys.length) return `${type} of ${ys.join(", ")}`;
  if (x) return `${type} by ${x}`;
  return type;
}

const warnedUnknownProps = new Set<string>();

/**
 * In development, warns once per chart type and prop set about props this chart type ignores
 * (e.g. `min` on a radar), which TypeScript only catches without casts.
 */
function warnUnknownProps(
  chartType: ChartType,
  displayName: string,
  props: object,
) {
  if (!import.meta.env?.DEV) return;
  const known = new Set([...SHARED_PROPS, ...CHART_PROPS[chartType]]);
  const unknown = Object.entries(props)
    .filter(([key, value]) => !known.has(key) && value !== undefined)
    .map(([key]) => key);
  const message = unknown.length
    ? `${displayName} ignores ${unknown.join(",")}`
    : "";
  if (message && !warnedUnknownProps.has(message)) {
    warnedUnknownProps.add(message);
    console.warn(
      `[appkit-ui] ${displayName} ignores ${unknown.map((k) => `\`${k}\``).join(", ")}.`,
    );
  }
}

/**
 * Factory function to create chart components.
 * Eliminates boilerplate by generating components with the same pattern.
 *
 * @param chartType - The ECharts chart type
 * @param displayName - Component display name for React DevTools
 * @returns A typed chart component
 *
 * @example
 * ```tsx
 * export const BarChart = createChart<BarChartProps>("bar", "BarChart");
 * export const LineChart = createChart<LineChartProps>("line", "LineChart");
 * ```
 */
export function createChart<TProps extends UnifiedChartProps>(
  chartType: ChartType,
  displayName: string,
) {
  const Component = (props: TProps) => {
    warnUnknownProps(chartType, displayName, props);
    const {
      // Query props
      queryKey,
      parameters,
      format,
      transformer,
      transformRows,
      // Data props
      data,
      loading,
      error,
      // Common props
      height: heightProp,
      className,
      ariaLabel,
      testId,
      defaults,
      // All remaining props pass through to BaseChart
      ...chartProps
    } = props as TProps & {
      queryKey?: string;
      parameters?: Record<string, unknown>;
      format?: string;
      transformer?: unknown;
      transformRows?: unknown;
      data?: unknown;
      loading?: boolean;
      error?: string | Error | null;
      height?: number;
      className?: string;
      ariaLabel?: string;
      testId?: string;
      defaults?: ChartDefaults;
    };

    // A sparkline is a 48 px strip unless told otherwise.
    const height =
      heightProp ??
      ((chartProps as { sparkline?: boolean }).sparkline ? 48 : undefined);

    const label =
      ariaLabel ??
      defaultAriaLabel(
        chartType,
        chartProps.title,
        chartProps.xKey,
        chartProps.yKey,
      );

    const wrapperProps =
      data !== undefined
        ? // ChartDataInput also admits interface-typed and readonly rows; at
          // runtime they're the same plain objects the chart reads.
          {
            data: data as ChartData,
            loading,
            error,
            height,
            className,
            ariaLabel: label,
            testId,
            defaults,
          }
        : {
            queryKey: queryKey as string,
            parameters,
            format,
            transformer,
            transformRows,
            height,
            className,
            ariaLabel: label,
            testId: testId ?? `${chartType}-chart-${queryKey}`,
            defaults,
          };

    return (
      <ChartWrapper {...wrapperProps}>
        {(chartData) => (
          <BaseChart
            data={chartData}
            chartType={chartType}
            height={height}
            className={className}
            defaults={defaults}
            {...chartProps}
          />
        )}
      </ChartWrapper>
    );
  };

  Component.displayName = displayName;
  return Component;
}
