import type { Table } from "apache-arrow";

// ============================================================================
// Data Format Types
// ============================================================================

/**
 * Supported data formats for analytics queries.
 *
 * "json" and "arrow" are legacy aliases kept for backwards compatibility
 * with appkit-ui < 0.33.0 — safe to remove once no consumer is on a
 * pre-0.33.0 version. resolveFormat() normalizes them to their canonical
 * equivalents before any downstream code reads the value.
 */
export type DataFormat =
  | "json_array"
  | "arrow_stream"
  | "auto"
  /** @deprecated Use "json_array". Safe to remove once no consumer is on appkit-ui < 0.33.0. */
  | "json"
  /** @deprecated Use "arrow_stream". Safe to remove once no consumer is on appkit-ui < 0.33.0. */
  | "arrow";

/** Chart orientation */
export type Orientation = "vertical" | "horizontal";

/**
 * X axis type. `"time"` for dates, `"category"` for labels, `"value"` for a
 * numeric axis. Charts infer it from the `xKey` values; pass `xType` to override.
 */
export type XAxisType = "time" | "category" | "value";

/** Supported chart types */
export type ChartType =
  | "bar"
  | "line"
  | "area"
  | "pie"
  | "donut"
  | "scatter"
  | "radar"
  | "heatmap";

/** One measure value after normalization; `null` is a gap (v3 defaults). */
export type ChartValue = string | number | null;

/** Data that can be passed to unified charts */
export type ChartData = Table | Record<string, unknown>[];

/** One row of chart data (indexable, to type plain data modules). */
export type ChartRow = Record<string, unknown>;

/** Reshapes query rows before the chart reads them. With v3 defaults, Arrow results are passed as rows. */
export type ChartTransformer = (rows: ChartRow[]) => ChartRow[];

/** @deprecated Use ChartTransformer with v3 defaults for Arrow results. */
export type LegacyChartTransformer = <T>(data: T) => T;

/** A chart's `data`: an Arrow Table, or rows (interfaces and `as const` arrays too). */
export type ChartDataInput = Table | readonly object[];

/** Formats a measure value for chart axes, tooltips, and value labels. */
export type ChartValueFormatter = (
  value: string | number,
  field: string,
) => string;

// ============================================================================
// Base Props (shared by all charts)
// ============================================================================

/**
 * Default set a chart renders with. `"v3"` opts into the defaults that change
 * how existing charts look (null kept as a gap, 300 px height, bar orientation
 * from the data, first row on top, straight lines, compact number formats, ...).
 * Leave unset to keep the current behaviour.
 */
export type ChartDefaults = "v3";

/** Color palette types for different visualization needs */
export type ChartColorPalette = "categorical" | "sequential" | "diverging";

/** Resolved colors for the chart UI — axis text, titles, grid lines, and tooltip. */
export interface ChartUITokens {
  /** Axis tick labels (≈ `--muted-foreground`) */
  axisLabel: string;
  /** Axis names, legend, title, and visualMap text (≈ `--foreground`) */
  axisTitle: string;
  /** Axis, tick, and split (grid) lines (≈ `--border`) */
  grid: string;
  /** Tooltip popover background (≈ `--popover`) */
  tooltipBg: string;
}

/** Common visual and behavior props for all charts */
export interface ChartBaseProps {
  /** Chart title */
  title?: string;
  /**
   * Show the legend. Series charts draw it only when there are two or more
   * series; pie and donut always; on a heatmap it is the color scale.
   * @default true
   */
  showLegend?: boolean;
  /**
   * Color palette to use. Auto-selected based on chart type if not specified.
   * - "categorical": Distinct colors for different categories (bar, pie, line)
   * - "sequential": Gradient for magnitude/intensity (heatmap). On series and
   *   slices the colors are spread over the ramp, skipping the light steps
   *   next to the background
   * - "diverging": Two-tone for positive/negative values
   */
  colorPalette?: ChartColorPalette;
  /**
   * Custom colors for series (overrides colorPalette): any CSS color (hex,
   * `rgb()`, `hsl()`, `oklch()`, `color-mix()` …) or theme tokens such as
   * `var(--chart-cat-1)`, which are resolved against the root element before
   * drawing (and again on theme change). Without it, series colors are the CSS
   * variables `--chart-cat-1` to `--chart-cat-8` on `:root` (`--chart-seq-*`
   * and `--chart-div-*` for the sequential and diverging palettes). Colors
   * ECharts can't parse are converted to `rgba()` in the browser. An empty
   * array uses the theme palette; an invalid or unresolved entry takes the
   * theme color for its slot (a heatmap drops it), with a console warning.
   * Series past the end of a short array take the theme's colors.
   */
  colors?: string[];
  /**
   * Chart height in pixels. Without it the chart fills its parent, at least
   * 160 px (300 px with `defaults="v3"`). A className height such as
   * `h-[400px]` also works.
   */
  height?: number;
  /** Additional CSS classes */
  className?: string;

  /** X-axis field key. Auto-detected from schema if not provided. */
  xKey?: string;
  /** Y-axis field key(s). Auto-detected from schema if not provided. */
  yKey?: string | string[];
  /**
   * Column that names the series in long rows (one row per x, series and
   * value, as SQL returns them). With it, `yKey` is the single value column
   * and each distinct value of `seriesKey` becomes a series.
   */
  seriesKey?: string;
  /**
   * X axis type (cartesian charts). Inferred from the `xKey` values only, never
   * from column names: all dates gives `"time"`, otherwise `"category"`.
   * By default, numeric bar values and numeric-looking line, area and scatter
   * values sort ascending. Pass `"category"` to keep their text and row order.
   */
  xType?: XAxisType;

  /**
   * Opt into the v3 defaults. See {@link ChartDefaults}. Bug fixes apply with or
   * without it; only defaults that change the look of a correct chart are gated.
   */
  defaults?: ChartDefaults;

  /** Accessibility label for screen readers */
  ariaLabel?: string;
  /** Test ID for automated testing */
  testId?: string;

  /**
   * Additional ECharts options. Objects are shallow-merged by default; with
   * `defaults="v3"` they are deep-merged (`series`, axes and grid by index).
   * A function receives the built option and returns the option to render.
   */
  options?:
    | Record<string, unknown>
    | ((built: Record<string, unknown>) => Record<string, unknown>);

  /**
   * `(value: string | number, field: string) => string`. Formats measure values in the chart's built-in value
   * axes, tooltips, and value labels. `field` is the corresponding `yKey`, so one formatter can select a different
   * format for each series.
   *
   * For charts with multiple series on one value axis, axis ticks use the
   * first `yKey`; each tooltip uses its own series field.
   */
  valueFormatter?: ChartValueFormatter;

  /**
   * Pointer-only: charts render to <canvas>, so this does not fire for keyboard
   * users. Provide a keyboard-accessible equivalent (e.g. a table row action) for
   * the same action.
   */
  onDataClick?: (datum: ChartClickDatum) => void;

  /**
   * Controlled selection by category name. Matching data element(s) render at full
   * prominence while the rest are dimmed. Drive it from your own state to reflect a
   * cross-filter or selection. Categorical charts (bar, pie/donut) show emphasis;
   * other chart types ignore it.
   */
  selected?: string | string[];
}

// ============================================================================
// Interaction / Click Events
// ============================================================================

/**
 * A normalized description of a clicked chart element.
 *
 * In the common cross-filter case, {@link ChartClickDatum.name} carries the
 * dimension value of the clicked element.
 */
export interface ChartClickDatum {
  /**
   * The dimension value of the clicked element, as it is in the data: the
   * category, the original date string on a time axis, the slice name, the
   * heatmap column, or the radar metric nearest the click.
   */
  name: string;
  /**
   * The datum's scalar value:
   * - bar / pie — the datum itself.
   * - time-series / scatter — the y-component of the `[x, y]` point (see
   *   {@link ChartClickDatum.x} / {@link ChartClickDatum.y}).
   * - heatmap — the cell value (the third entry of ECharts'
   *   `[xIndex, yIndex, value]` triple), *not* an axis index.
   * - radar — `null`; the item holds one value per indicator, so there is no
   *   single scalar to report. Read the vector from {@link ChartClickDatum.raw}.
   *
   * `null` whenever there is no scalar value to surface.
   */
  value: number | string | null;
  x?: number | string;
  y?: number | string;
  /** Series label (the `yKey`, formatted). Radar: the clicked polygon's series. */
  seriesName?: string;
  /**
   * The source row behind the clicked element (Arrow rows as plain objects).
   * Absent for synthetic marks such as a pie's "Other" slice, and for long
   * rows pivoted with `seriesKey`.
   */
  row?: Record<string, unknown>;
  dataIndex: number;
  seriesIndex: number;
  // Untouched ECharts event params.
  raw: unknown;
}

// ============================================================================
// Query-based Props (chart fetches data)
// ============================================================================

/** Props for query-based data fetching */
export interface QueryProps extends ChartBaseProps {
  /** Analytics query key registered with analytics plugin */
  queryKey: string;
  /** Query parameters passed to the analytics endpoint */
  parameters?: Record<string, unknown>;
  /**
   * Data format to use
   * - "json_array": Use JSON format (smaller payloads, simpler)
   * - "arrow_stream": Use Arrow format (faster for large datasets)
   * - "auto": Automatically select based on expected data size
   * @default "auto"
   */
  format?: DataFormat;
  /**
   * Transform the raw result before rendering. With v3 defaults, Arrow results
   * arrive as rows (DECIMAL scaled, DATE as YYYY-MM-DD, TIMESTAMP as an ISO string);
   * otherwise, they arrive as an Arrow Table. LegacyChartTransformer is deprecated.
   */
  transformer?: ChartTransformer | LegacyChartTransformer;
  // Discriminator: cannot use direct data with query
  data?: never;
}

// ============================================================================
// Data-based Props (chart receives data externally)
// ============================================================================

/** Props for direct data injection */
export interface DataProps extends ChartBaseProps {
  /** Arrow Table or an array of row objects (interfaces and `as const` arrays too). */
  data: ChartDataInput;
  /**
   * Show the loading state instead of the chart, in the chart's box. Use it
   * while the rows are being fetched (`data={rows ?? []} loading={!rows}`).
   */
  loading?: boolean;
  /** Show this error instead of the chart, in the chart's box. */
  error?: string | Error | null;

  // Discriminator: cannot use query props with direct data
  queryKey?: never;
  parameters?: never;
  format?: never;
  transformer?: never;
}

// ============================================================================
// Union Types for Each Chart
// ============================================================================

/** Base union type - either query-based or data-based */
export type UnifiedChartProps = QueryProps | DataProps;

// ============================================================================
// Chart-Specific Props
// ============================================================================

/** A horizontal (or, on a horizontal bar chart, vertical) target or reference line. */
export interface ChartReferenceLine {
  /** Value on the value axis where the line is drawn. */
  value: number;
  /** Label at the end of the line. Defaults to the formatted value. */
  label?: string;
}

/** Props of charts with a value axis (bar, line, area, scatter). */
interface ReferenceLineProps {
  /**
   * Target or reference lines across the plot, at values of the value axis
   * (`[{ value: 100, label: "Target" }]`).
   */
  referenceLines?: ChartReferenceLine[];
}

/** How one `yKey` is drawn in a combo chart. */
export interface ChartSeriesConfig {
  /** Draw this series as bars, a line or an area. Defaults to the chart type. */
  type?: "bar" | "line" | "area";
  /** Value axis: `"right"` adds a second y axis. @default "left" */
  axis?: "left" | "right";
}

/** Props of charts that can mix series types and value axes (bar, line, area). */
interface ComboProps {
  /**
   * Per-`yKey` series type and value axis, for combo charts and a second y
   * axis: `series={{ margin_pct: { type: "line", axis: "right" } }}` on a
   * BarChart draws `margin_pct` as a line against its own axis.
   */
  series?: Record<string, ChartSeriesConfig>;
}

/** Props of charts with a category or time axis (bar, line, area). */
interface ZoomProps {
  /**
   * Zoom along the category or time axis: mouse wheel and drag in the plot,
   * plus a slider. Use it for long series. @default false
   */
  zoom?: boolean;
}

/** Props of charts that can label each mark with its value (bar, scatter). */
interface ShowValuesProps {
  /** Print each bar's (or point's) value next to it. @default false */
  showValues?: boolean;
}

/** Props specific to bar charts */
export interface BarChartSpecificProps
  extends ReferenceLineProps, ZoomProps, ShowValuesProps, ComboProps {
  /**
   * Bar orientation. When unset, dates are vertical and category labels are
   * horizontal. With `defaults="v3"`: dates, numbers (such as years) and up
   * to 7 labels of at most 10 characters are vertical; anything else is
   * horizontal.
   */
  orientation?: Orientation;
  /** Stack the series, on vertical and horizontal bars. @default false */
  stacked?: boolean;
}

/** Props specific to line charts */
export interface LineChartSpecificProps
  extends ReferenceLineProps, ZoomProps, ComboProps {
  /**
   * Chart orientation. Horizontal orientation renders bars.
   * @deprecated Use BarChart for horizontal bars.
   * @default "vertical"
   */
  orientation?: Orientation;
  /**
   * A KPI-tile sparkline: no axes, legend or margins, the y range fitted to
   * the data, a gap at missing values, and a dot when there is one point.
   * Height defaults to 48 px.
   */
  sparkline?: boolean;
  /** Size of the data point symbols @default 8 */
  symbolSize?: number;
  /** Show data point symbols @default false */
  showSymbol?: boolean;
  /** Smooth line curves. @default true (false with `defaults="v3"`) */
  smooth?: boolean;
  /**
   * Draw the line across missing values instead of leaving a gap. Only applies
   * with `defaults="v3"`, where missing values stay missing. @default false
   */
  connectNulls?: boolean;
}

/** Props specific to area charts */
export interface AreaChartSpecificProps
  extends ReferenceLineProps, ZoomProps, ComboProps {
  /**
   * Chart orientation. Horizontal orientation renders bars.
   * @deprecated Use BarChart for horizontal bars.
   * @default "vertical"
   */
  orientation?: Orientation;
  /**
   * A KPI-tile sparkline: no axes, legend or margins, the y range fitted to
   * the data, a gap at missing values, and a dot when there is one point.
   * Height defaults to 48 px.
   */
  sparkline?: boolean;
  /** Size of the data point symbols @default 8 */
  symbolSize?: number;
  /** Show data point symbols @default false */
  showSymbol?: boolean;
  /** Smooth line curves. @default true (false with `defaults="v3"`) */
  smooth?: boolean;
  /**
   * Draw the line across missing values instead of leaving a gap. Only applies
   * with `defaults="v3"`, where missing values stay missing. @default false
   */
  connectNulls?: boolean;
  /** Stack areas @default false */
  stacked?: boolean;
}

/** Props specific to scatter charts */
export interface ScatterChartSpecificProps
  extends ReferenceLineProps, ShowValuesProps {
  /** Symbol size @default 8 */
  symbolSize?: number;
}

/** Props specific to pie/donut charts */
export interface PieChartSpecificProps {
  /**
   * Hole radius in percent of the chart, clamped to 0 to 63 (90% of the
   * outer radius). `0` draws a plain pie, also on DonutChart.
   * @default 0 (40 on DonutChart)
   */
  innerRadius?: number;
  /** Show labels on slices. @default true (false with `defaults="v3"`, where the legend shows name, value and share) */
  showLabels?: boolean;
  /** Label position @default "outside" */
  labelPosition?: "outside" | "inside" | "center";
  /**
   * Text in the donut hole, sized to fit it. `true` shows the formatted total
   * (compacted, e.g. "9.7M", when the full number doesn't fit). Ignored on a
   * pie without a hole. @default true on a v3 DonutChart
   */
  centerLabel?: string | boolean;
}

/** Props specific to radar charts */
export interface RadarChartSpecificProps {
  /** Show area fill @default true */
  showArea?: boolean;
  /**
   * The rim value: one number for every metric (e.g. `100` for scores), or
   * one per metric in row order. Unset: the data's largest value rounded up.
   */
  max?: number | readonly number[];
  /**
   * Metric columns, for data with one row per entity (the shape a SQL query
   * returns: `name, speed, power, range`). Each listed column becomes a
   * spoke and each row a polygon named by `xKey` (or the first text column).
   * Without it, rows are metrics and `yKey` columns are the series.
   */
  metrics?: readonly string[];
}

/** Props specific to heatmap charts */
export interface HeatmapChartSpecificProps {
  /**
   * Field key for the Y-axis categories.
   * For heatmaps, data should have: xKey (column), yAxisKey (row), and yKey (value).
   */
  yAxisKey?: string;
  /** Min value for color scale (auto-detected if not provided) */
  min?: number;
  /** Max value for color scale (auto-detected if not provided) */
  max?: number;
  /**
   * Show value labels on cells. Unset: on for up to 100 cells when each cell
   * is wide enough for a label.
   */
  showLabels?: boolean;
  /**
   * Column order: these values first, in this order. Unset: weekdays and
   * months in calendar order, numbers ascending, dates chronologically,
   * other text in row order.
   */
  xOrder?: readonly (string | number)[];
  /** Row order, as {@link HeatmapChartSpecificProps.xOrder}. */
  yOrder?: readonly (string | number)[];
  /** The column dimension; same as `xKey`. */
  columnKey?: string;
  /** The row dimension; same as `yAxisKey`. */
  rowKey?: string;
  /** The numeric cell value; same as `yKey`. */
  valueKey?: string;
}

// ============================================================================
// Complete Chart Props (union + specific)
// ============================================================================

export type BarChartProps = (QueryProps | DataProps) & BarChartSpecificProps;
export type LineChartProps = (QueryProps | DataProps) & LineChartSpecificProps;
export type AreaChartProps = (QueryProps | DataProps) & AreaChartSpecificProps;
export type ScatterChartProps = (QueryProps | DataProps) &
  ScatterChartSpecificProps;
export type PieChartProps = (QueryProps | DataProps) & PieChartSpecificProps;
export type DonutChartProps = (QueryProps | DataProps) & PieChartSpecificProps;
export type RadarChartProps = (QueryProps | DataProps) &
  RadarChartSpecificProps;
export type HeatmapChartProps = (QueryProps | DataProps) &
  HeatmapChartSpecificProps;

// ============================================================================
// Internal Types
// ============================================================================

/** Base normalized data shared by all chart types */
export interface NormalizedChartDataBase {
  xData: (string | number)[];
  xField: string;
  yFields: string[];
  chartType: "timeseries" | "categorical";
  /** Resolved x axis type, from `xType` or the `xKey` values. */
  xAxisType?: XAxisType;
  /** True when x holds DATE values (no time of day). */
  xDateOnly?: boolean;
  /**
   * For each `xData` position, the index of the source row it came from
   * (normalization sorts time and numeric axes). Absent for pivoted long rows.
   */
  rowIndex?: number[];
}

/** Normalized chart data for rendering (standard charts) */
export interface NormalizedChartData extends NormalizedChartDataBase {
  /**
   * Measure values with missing values replaced by zero.
   * @deprecated For gap-aware data, use `yDataMapWithNulls` when present.
   */
  yDataMap: Record<string, (string | number)[]>;
  /** Measure values with gaps preserved when normalization uses `keepNulls`. */
  yDataMapWithNulls?: Record<string, ChartValue[]>;
}

/** Type guard to check if data is an Arrow Table */
export function isArrowTable(data: ChartData): data is Table {
  return (
    data !== null &&
    typeof data === "object" &&
    "schema" in data &&
    "numRows" in data &&
    typeof (data as Table).getChild === "function"
  );
}

/** Type guard to check if props are query-based */
export function isQueryProps(props: UnifiedChartProps): props is QueryProps {
  return (
    "queryKey" in props &&
    typeof props.queryKey === "string" &&
    props.queryKey.length > 0
  );
}

/** Type guard to check if props are data-based */
export function isDataProps(props: UnifiedChartProps): props is DataProps {
  return "data" in props && props.data != null;
}
