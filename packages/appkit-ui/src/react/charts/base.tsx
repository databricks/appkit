// Type-only import: erased at compile time, does not pull the full echarts
// bundle in. The `ECharts` type is used for the stored ECharts instance ref.
import type { ECharts, EChartsOption } from "echarts";
// Import the ESM core build, not `echarts-for-react/lib/core` (CJS). The package
// has no `exports` map, so `/lib/core` resolves to the literal CommonJS file
// whose default export is `module.exports`; under ESM default-import interop a
// consumer's bundler hands back the whole `{ default, __esModule }` object rather
// than the component, so `<ReactEChartsCore/>` renders an object and React throws
// "Element type is invalid". `esm/core` is real ESM with a true `export default`.
import ReactEChartsCore from "echarts-for-react/esm/core";
import {
  BarChart,
  HeatmapChart,
  LineChart,
  PieChart,
  RadarChart,
  ScatterChart,
} from "echarts/charts";
import {
  DataZoomComponent,
  GridComponent,
  LegendComponent,
  MarkLineComponent,
  TitleComponent,
  TooltipComponent,
  VisualMapComponent,
} from "echarts/components";
import * as echarts from "echarts/core";
import { LegacyGridContainLabel } from "echarts/features";
import { CanvasRenderer } from "echarts/renderers";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { type ClickContext, resolveClickDatum } from "./click";
import { chartSizeStyle } from "./constants";
import {
  normalizeChartData,
  normalizeHeatmapData,
  NULL_X_LABEL,
  pivotRadarEntities,
  RADAR_METRIC_KEY,
  unknownKeysMessage,
} from "./normalize";
import {
  applySelectionEmphasis,
  buildCartesianOption,
  buildHeatmapOption,
  buildHorizontalBarOption,
  buildPieOption,
  buildRadarOption,
  type ChartOptionsInput,
  identifyChartComponents,
  mergeChartOptions,
  type OptionBuilderContext,
  PIE_MAX_SLICES,
} from "./options";
import {
  useChartUITokens,
  useResolvedColors,
  sampleRampForSeries,
  useThemeColors,
  withThemeFallback,
} from "./theme";
import type {
  ChartClickDatum,
  ChartColorPalette,
  ChartData,
  ChartDefaults,
  ChartReferenceLine,
  ChartSeriesConfig,
  ChartType,
  ChartValueFormatter,
  Orientation,
  XAxisType,
} from "./types";
import {
  formatCompactNumber,
  formatFullNumber,
  formatLabelNumber,
  formatLabel,
  mapToDatum,
} from "./utils";

// ============================================================================
// ECharts Registration (modular imports for tree-shaking)
// ============================================================================
// Only the chart types and components used by the option builders in
// `options.ts` are registered. Importing from `echarts/core` instead of the
// full `echarts` entry keeps unused chart types (graph, sankey, gauge, ...)
// out of consumer bundles.
//
// If you add a new chart type or use a new ECharts feature (e.g. toolbox,
// markArea), register it here. Consumers passing custom `options`
// that need extra features can register them in their own app via
// `import { use } from "echarts/core"`.
//
// Note: tooltip-driven axisPointer is bundled with `TooltipComponent`, so no
// explicit AxisPointerComponent registration is needed.
//
// This `use()` call must stay co-located in the same module as `BaseChart`:
// `package.json#sideEffects` declares JS modules side-effect free, so moving
// registration to a separate import-for-side-effect module would let bundlers
// drop it during tree-shaking.
echarts.use([
  // Series types used by the option builders
  LineChart, // line + area charts (area = line with areaStyle)
  BarChart, // bar + horizontal bar charts
  PieChart, // pie + donut charts
  ScatterChart,
  HeatmapChart,
  RadarChart,
  // Components referenced by built options
  TitleComponent, // `title`
  TooltipComponent, // `tooltip`
  LegendComponent, // `legend`
  GridComponent, // `grid` / `xAxis` / `yAxis`
  VisualMapComponent, // `visualMap` (heatmap color scale)
  MarkLineComponent, // `markLine` (referenceLines)
  DataZoomComponent, // `dataZoom` inside + slider (zoom)
  // Features
  LegacyGridContainLabel, // `grid.containLabel` (cartesian option builder)
  // Renderer (BaseChart always renders with `renderer: "canvas"`)
  CanvasRenderer,
]);

// ============================================================================
// Palette Selection
// ============================================================================

/**
 * Determines the appropriate color palette for a chart type.
 * - Heatmaps use sequential (low → high intensity)
 * - All other charts use categorical (distinct categories)
 */
function getDefaultPalette(chartType: ChartType): ChartColorPalette {
  switch (chartType) {
    case "heatmap":
      return "sequential";
    default:
      return "categorical";
  }
}

// ============================================================================
// Data Checks
// ============================================================================

/**
 * A scatter x axis is numeric (or time): text x values draw nothing. Returns
 * the message to show, or null when at least one x value is a number.
 */
function scatterXError(normalized: {
  xData: (string | number)[];
  xField: string;
}): string | null {
  const values = normalized.xData.filter((x) => x !== "" && x !== NULL_X_LABEL);
  if (values.length === 0) return null;
  const numeric = values.some(
    (x) =>
      typeof x === "number" || (x.trim() !== "" && Number.isFinite(Number(x))),
  );
  if (numeric) return null;
  return `xKey "${normalized.xField}" holds text (such as ${JSON.stringify(values[0])}). A scatter chart needs numbers or dates on x; use a BarChart for categories.`;
}

/** Size and radar layout of a chart instance, for radar click hit-testing. */
function radarGeometry(instance: ECharts) {
  try {
    const option = instance.getOption() as {
      radar?: {
        center?: [string | number, string | number];
        startAngle?: number;
        clockwise?: boolean;
      }[];
    };
    const radar = option.radar?.[0];
    return {
      width: instance.getWidth(),
      height: instance.getHeight(),
      center: radar?.center,
      startAngle: radar?.startAngle,
      clockwise: radar?.clockwise,
    };
  } catch {
    return undefined;
  }
}

/**
 * A pie can't show a negative part of a whole: it used to drop the slice from
 * the ring, keep it in the legend and compute shares over the positive values.
 */
function pieValueError(normalized: {
  yFields: string[];
  yDataMap?: Record<string, (string | number | null)[]>;
}): string | null {
  const field = normalized.yFields[0];
  const values = field ? (normalized.yDataMap?.[field] ?? []) : [];
  const negative = values.find((v) => v !== null && Number(v) < 0);
  if (negative === undefined) return null;
  return `yKey "${field}" has negative values (such as ${negative}). A pie shows parts of a whole; use a BarChart for values that can be negative.`;
}

/**
 * Slices a pie draws: the renderer keeps finite values above 0, so zero, null,
 * missing, negative and non-finite values have none.
 */
function countPieSlices(normalized: {
  yFields: string[];
  yDataMap?: Record<string, (string | number | null)[]>;
}): number {
  const field = normalized.yFields[0];
  const values = field ? (normalized.yDataMap?.[field] ?? []) : [];
  let count = 0;
  for (const v of values) {
    if (v !== null && Number.isFinite(Number(v)) && Number(v) > 0) count++;
  }
  return count;
}

/**
 * A radar is drawn from the centre out: negative values give a negative rim
 * and a meaningless shape.
 */
function radarValueError(normalized: {
  yFields: string[];
  yDataMap?: Record<string, (string | number | null)[]>;
}): string | null {
  for (const field of normalized.yFields) {
    const negative = normalized.yDataMap?.[field]?.find(
      (v) => v !== null && Number(v) < 0,
    );
    if (negative !== undefined) {
      return `yKey "${field}" has negative values (such as ${negative}). A radar plots values from the centre out; shift or normalise the metrics to 0 or more, or use a BarChart.`;
    }
  }
  return null;
}

/** True when no series has a value above 0 (a radar of zeros is a dot). */
function allZero(normalized: {
  yFields: string[];
  yDataMap?: Record<string, (string | number | null)[]>;
}): boolean {
  return !normalized.yFields.some((field) =>
    normalized.yDataMap?.[field]?.some((v) => v !== null && Number(v) > 0),
  );
}

/**
 * Heatmap color scale bounds. A diverging palette is centred on 0 (the data
 * range widened to be symmetric) unless `min` or `max` is given, so the
 * middle color always means zero.
 */
function heatmapScale(
  dataMin: number,
  dataMax: number,
  min: number | undefined,
  max: number | undefined,
  palette: ChartColorPalette,
): { min: number; max: number } {
  if (
    palette === "diverging" &&
    min === undefined &&
    max === undefined &&
    dataMin < 0 &&
    dataMax > 0
  ) {
    const extent = Math.max(Math.abs(dataMin), Math.abs(dataMax));
    return { min: -extent, max: extent };
  }
  const lo = min ?? dataMin;
  const hi = max ?? dataMax;
  // A zero-width range (all values equal, or min equal to max) gives a
  // degenerate scale; widen it by 1 each way so cells take the middle color.
  if (lo === hi) return { min: lo - 1, max: hi + 1 };
  return { min: lo, max: hi };
}

/**
 * Strips a line or area option down to a sparkline: no axes, legend, title or
 * grid margins, and a y range fitted to the data so small changes show.
 */
function toSparkline(opt: Record<string, unknown>): Record<string, unknown> {
  const hidden = (axis: unknown, extra: Record<string, unknown> = {}) => ({
    ...(axis as Record<string, unknown>),
    show: false,
    name: "",
    ...extra,
  });
  const { legend: _legend, title: _title, dataZoom: _zoom, ...rest } = opt;
  // The y axis fits the data (scale), so its zero line is hidden mid-tile: an
  // area that crossed zero filled a detached band between the line and 0.
  // Unstacked areas fill down to the bottom of the tile instead.
  const series = Array.isArray(opt.series)
    ? opt.series.map((s: Record<string, unknown>) =>
        s.areaStyle && !s.stack
          ? { ...s, areaStyle: { ...(s.areaStyle as object), origin: "start" } }
          : s,
      )
    : opt.series;
  return {
    ...rest,
    series,
    grid: { left: 2, right: 2, top: 4, bottom: 4, containLabel: false },
    xAxis: hidden(opt.xAxis),
    yAxis: Array.isArray(opt.yAxis)
      ? opt.yAxis.map((axis) => hidden(axis, { scale: true }))
      : hidden(opt.yAxis, { scale: true }),
  };
}

/** Colors in the categorical palette before they repeat. */
const MAX_DISTINCT_COLORS = 8;

/** A `datazoom` event: the range, or the batch of ranges when several zooms move together. */
interface ZoomEvent {
  start?: number;
  end?: number;
  batch?: { start?: number; end?: number }[];
}

/** The zoom range and legend selection the reader set on the chart. */
interface ReaderState {
  zoom?: { start: number; end: number };
  legend?: Record<string, boolean>;
}

/**
 * Carries the reader's zoom range and legend selection into a rebuilt option.
 * Those components are replaced on update (so a removed series or legend entry
 * leaves the chart), which would otherwise reset what the reader did.
 */
function keepReaderState(
  option: EChartsOption,
  state: ReaderState,
): EChartsOption {
  const { zoom, legend } = state;
  const out = { ...option };
  if (zoom && Array.isArray(option.dataZoom)) {
    out.dataZoom = option.dataZoom.map((z) => ({ ...z, ...zoom }));
  } else if (zoom && option.dataZoom) {
    out.dataZoom = { ...option.dataZoom, ...zoom };
  }
  if (legend && option.legend && !Array.isArray(option.legend)) {
    out.legend = { ...option.legend, selected: legend };
  }
  return out;
}

// ============================================================================
// Bar Orientation
// ============================================================================

/** With `defaults="v3"`: most labels a vertical bar chart takes. */
const VERTICAL_BAR_MAX_LABELS = 7;
/** With `defaults="v3"`: longest label a vertical bar chart takes. */
const VERTICAL_BAR_MAX_LABEL_LENGTH = 10;

/**
 * The v3 rule for a BarChart without `orientation`: numbers (such as years)
 * and up to 7 short labels are vertical; anything else is horizontal. Time
 * axes are vertical before this is asked.
 */
function fitsVerticalBars(xData: (string | number)[]): boolean {
  if (xData.every((x) => typeof x === "number")) return true;
  return (
    xData.length <= VERTICAL_BAR_MAX_LABELS &&
    xData.every((x) => String(x).length <= VERTICAL_BAR_MAX_LABEL_LENGTH)
  );
}

// ============================================================================
// Component Props
// ============================================================================

export interface BaseChartProps {
  /** Chart data (Arrow Table or JSON array) - format is auto-detected */
  data: ChartData;
  /** Chart type */
  chartType: ChartType;
  /** X-axis field key (auto-detected from schema if not provided) */
  xKey?: string;
  /** Y-axis field key(s) (auto-detected from schema if not provided) */
  yKey?: string | string[];
  /** X axis type override. Inferred from the `xKey` values when unset. */
  xType?: XAxisType;
  /** Column naming the series in long rows. See {@link ChartBaseProps.seriesKey}. */
  seriesKey?: string;
  /** Chart orientation. For bars, see `BarChartSpecificProps`. */
  orientation?: Orientation;
  /**
   * Chart height in pixels. Without it the chart fills its parent, at least
   * 160 px (300 px with `defaults="v3"`). A className height such as
   * `h-[400px]` also works.
   */
  height?: number;
  /** Chart title */
  title?: string;
  /** Show legend @default true */
  showLegend?: boolean;
  /**
   * Color palette to use. Auto-selected based on chart type if not specified.
   * - "categorical": Distinct colors for different categories (bar, pie, line)
   * - "sequential": Gradient for magnitude (heatmap)
   * - "diverging": Two-tone for positive/negative (correlation)
   */
  colorPalette?: ChartColorPalette;
  /** Custom colors (overrides colorPalette) */
  colors?: string[];
  /** Show data point symbols (line/area charts) @default false */
  showSymbol?: boolean;
  /** Smooth line curves (line/area charts). @default true (false with `defaults="v3"`) */
  smooth?: boolean;
  /** Connect line/area across missing values (v3 only) @default false */
  connectNulls?: boolean;
  /** Stack series @default false */
  stacked?: boolean;
  /** Symbol size for scatter charts @default 8 */
  symbolSize?: number;
  /** Show area fill for radar charts @default true */
  showArea?: boolean;
  /** Inner radius for pie/donut, in percent (0 up to 63, 90% of the outer radius). @default 0 (40 on DonutChart) */
  innerRadius?: number;
  /** Show labels on pie/donut slices @default true */
  showLabels?: boolean;
  /** Label position for pie/donut @default "outside" */
  labelPosition?: "outside" | "inside" | "center";
  /** Donut hole text, sized to fit; `true` shows the total (pie/donut). */
  centerLabel?: string | boolean;
  /** Y-axis field key for heatmap (the row dimension) */
  yAxisKey?: string;
  /** Min value for heatmap color scale */
  min?: number;
  /** Max value for heatmap color scale */
  /** Max value for the heatmap color scale; radar rim (one or per metric). */
  max?: number | readonly number[];
  /**
   * Additional ECharts options to merge.
   *
   * Only the built-in feature set is registered by this package, so options
   * referencing extra ECharts features (`toolbox`, `brush`,
   * `markArea`, `graphic`, `dataset`, top-level `axisPointer`, ...) require
   * registering them in your app via `import { use } from "echarts/core"`.
   * This only works when your `echarts` resolves to the same module
   * instance/version as this package's (the registry is a singleton;
   * duplicate echarts copies won't share registrations).
   *
   * An object is deep-merged into the built option (`series`, `xAxis`,
   * `yAxis` and `grid` entry by entry). A function receives the built option
   * and returns the option to render.
   */
  options?: ChartOptionsInput;
  /** Formats measure values. See {@link ChartBaseProps.valueFormatter}. */
  valueFormatter?: ChartValueFormatter;
  /** Additional CSS classes */
  className?: string;
  /**
   * Fired when a data element (bar, slice, point) is clicked. Fire-and-forget:
   * the return value is ignored (async handlers are fine — the chart never awaits).
   * The handler receives a normalized {@link ChartClickDatum}.
   *
   * Pointer-only: charts render to <canvas>, so this does not fire for keyboard
   * users. Provide a keyboard-accessible equivalent (e.g. a table row action) for
   * the same action.
   */
  onDataClick?: (datum: ChartClickDatum) => void;
  /** Controlled selection by category name. See {@link ChartBaseProps.selected}. */
  selected?: string | string[];
  /** Opt into the v3 defaults. See {@link ChartDefaults}. */
  defaults?: ChartDefaults;
  /** Target or reference lines (bar, line, area, scatter). */
  referenceLines?: ChartReferenceLine[];
  /** Zoom along the category or time axis (bar, line, area). */
  zoom?: boolean;
  /** Label each bar or scatter point with its value. */
  showValues?: boolean;
  /** Per-`yKey` series type and value axis (bar, line, area). */
  series?: Record<string, ChartSeriesConfig>;
  /** Heatmap aliases for xKey (columns), yAxisKey (rows) and yKey (values). */
  columnKey?: string;
  rowKey?: string;
  valueKey?: string;
  /** Heatmap column and row order overrides. */
  xOrder?: readonly (string | number)[];
  yOrder?: readonly (string | number)[];
  /** Line/area: draw as a sparkline (no axes, legend or margins). */
  sparkline?: boolean;
  /** Radar: metric columns of one-row-per-entity data. */
  metrics?: readonly string[];
}

// ============================================================================
// Base Chart Component
// ============================================================================

/**
 * Base chart component that handles both Arrow and JSON data.
 * Renders using ECharts for consistent output across both formats.
 */
export function BaseChart({
  data: dataProp,
  chartType,
  xKey: xKeyProp,
  yKey: yKeyProp,
  xType,
  seriesKey,
  orientation,
  height,
  title,
  showLegend = true,
  colorPalette,
  colors: customColors,
  showSymbol = false,
  smooth: smoothProp,
  connectNulls = false,
  stacked = false,
  symbolSize = 8,
  showArea = true,
  innerRadius,
  showLabels: showLabelsProp,
  labelPosition = "outside",
  centerLabel,
  yAxisKey: yAxisKeyProp,
  columnKey,
  rowKey,
  valueKey,
  min,
  max,
  options: customOptions,
  valueFormatter,
  className,
  onDataClick,
  selected,
  defaults,
  referenceLines,
  zoom = false,
  showValues = false,
  series: seriesConfig,
  metrics,
  sparkline: sparklineProp = false,
  xOrder,
  yOrder,
}: BaseChartProps) {
  // Radar with `metrics`: rows are entities; pivot to one row per metric.
  const radarPivot = useMemo(
    () =>
      chartType === "radar" && metrics?.length
        ? pivotRadarEntities(dataProp, xKeyProp, metrics)
        : null,
    [chartType, dataProp, xKeyProp, metrics],
  );
  const data = radarPivot?.rows ?? dataProp;
  // Heatmap aliases: columnKey, rowKey and valueKey name the three roles.
  const xKey = radarPivot ? RADAR_METRIC_KEY : (columnKey ?? xKeyProp);
  const yKey = radarPivot ? radarPivot.entities : (valueKey ?? yKeyProp);
  const yAxisKey = rowKey ?? yAxisKeyProp;
  const v3 = defaults === "v3";
  const sparkline =
    sparklineProp && (chartType === "line" || chartType === "area");
  // v3 pies and donuts carry name, value and share in the legend instead of
  // slice labels, which overlap and get cut.
  const showLabels =
    showLabelsProp ?? !(v3 && (chartType === "pie" || chartType === "donut"));
  // v3: straight lines. Smoothing invents values between points (a one-day
  // spike draws as a bell weeks wide).
  const smooth = smoothProp ?? !v3;
  const sizeStyle = chartSizeStyle(height, { className, defaults });
  // Determine the appropriate color palette based on chart type
  // A heatmap's scale is a ramp; a categorical palette made it a rainbow
  // with no order, so heatmaps use the sequential palette instead.
  const heatmapCategorical =
    chartType === "heatmap" && colorPalette === "categorical";
  const resolvedPalette = heatmapCategorical
    ? "sequential"
    : (colorPalette ?? getDefaultPalette(chartType));
  const themeColors = useThemeColors(resolvedPalette);
  // Theme tokens such as var(--chart-cat-1) are resolved before ECharts.
  const resolvedCustomColors = useResolvedColors(customColors);
  const paletteColors = useMemo(
    () =>
      withThemeFallback(
        resolvedCustomColors,
        themeColors,
        chartType === "heatmap",
      ),
    [resolvedCustomColors, themeColors, chartType],
  );

  // Radar polygons keep their color by name: a series' color used to follow
  // its index, so removing the first series recolored the rest.
  const seriesColorSlots = useRef(new Map<string, number>());
  const stableSeriesColors = (fields: string[]): string[] => {
    const slots = seriesColorSlots.current;
    const used = new Set(
      fields.map((f) => slots.get(f)).filter((v) => v !== undefined),
    );
    for (const field of fields) {
      if (slots.has(field)) continue;
      let slot = 0;
      while (used.has(slot)) slot++;
      slots.set(field, slot);
      used.add(slot);
    }
    return fields.map((f) => colors[(slots.get(f) ?? 0) % colors.length]);
  };

  const ui = useChartUITokens();

  // Handler presence enables line interaction and gates events. Tracking the
  // boolean keeps inline handler identities from rebuilding chart options.
  const interactive = !!onDataClick;

  // Keep the latest handler in a ref so `onEvents` can call the current
  // `onDataClick` without listing it as a dependency (see `onEvents` below).
  const onDataClickRef = useRef(onDataClick);
  onDataClickRef.current = onDataClick;

  // Store ECharts instance directly to avoid stale ref issues on unmount
  const echartsInstanceRef = useRef<ECharts | null>(null);

  // The reader's zoom range and legend selection, re-applied to each rebuilt option (see keepReaderState).
  const readerStateRef = useRef<ReaderState>({});

  // The chart's width, rounded to 10 px, so axis labels can be truncated to
  // the space they have. Unknown until mounted (and where ResizeObserver is
  // missing), in which case labels are cut at a character count.
  const [chartWidth, setChartWidth] = useState<number>();
  const [chartHeight, setChartHeight] = useState<number>();
  const resizeObserverRef = useRef<ResizeObserver | null>(null);

  // Callback ref pattern: captures the ECharts instance when ReactECharts mounts
  // This ensures we always have a stable reference to the actual instance
  const chartRefCallback = useCallback((node: ReactEChartsCore | null) => {
    // Dispose previous instance if component is being replaced
    if (
      echartsInstanceRef.current &&
      !echartsInstanceRef.current.isDisposed()
    ) {
      echartsInstanceRef.current.dispose();
    }

    resizeObserverRef.current?.disconnect();
    resizeObserverRef.current = null;

    // Store the new instance
    if (node) {
      echartsInstanceRef.current = node.getEchartsInstance();
      if (node.ele && typeof ResizeObserver !== "undefined") {
        const observer = new ResizeObserver((entries) => {
          const width = entries[0]?.contentRect.width ?? 0;
          const boxHeight = entries[0]?.contentRect.height ?? 0;
          if (width > 0) setChartWidth(Math.round(width / 10) * 10);
          if (boxHeight > 0) setChartHeight(Math.round(boxHeight / 10) * 10);
        });
        observer.observe(node.ele);
        resizeObserverRef.current = observer;
      }
    } else {
      // Component unmounting - dispose the stored instance
      if (
        echartsInstanceRef.current &&
        !echartsInstanceRef.current.isDisposed()
      ) {
        echartsInstanceRef.current.dispose();
      }
      echartsInstanceRef.current = null;
    }
  }, []);

  // A key that is not in the rows would draw a flat zero series; report it.
  const keyError = useMemo(
    () =>
      radarPivot
        ? unknownKeysMessage(dataProp, { xKey: xKeyProp, metrics })
        : unknownKeysMessage(data, {
            [columnKey ? "columnKey" : "xKey"]: xKey,
            [valueKey ? "valueKey" : "yKey"]: yKey,
            [rowKey ? "rowKey" : "yAxisKey"]: yAxisKey,
            seriesKey,
          }),
    [
      radarPivot,
      dataProp,
      xKeyProp,
      metrics,
      data,
      xKey,
      yKey,
      yAxisKey,
      seriesKey,
      columnKey,
      rowKey,
      valueKey,
    ],
  );

  // Memoize data normalization
  const normalized = useMemo(() => {
    if (chartType === "heatmap") {
      return normalizeHeatmapData(data, xKey, yAxisKey, yKey, {
        xOrder,
        yOrder,
      });
    }
    const result = normalizeChartData(data, xKey, yKey, orientation, {
      chartType,
      // Pie slices and radar spokes are names: never turn them into
      // timestamps or numbers.
      xType:
        xType ??
        (chartType === "pie" || chartType === "donut" || chartType === "radar"
          ? "category"
          : undefined),
      // Scatter drops points with a missing value instead of plotting 0.
      // Sparklines leave a gap at a missing day instead of a cliff to 0.
      keepNulls: v3 || sparkline || chartType === "scatter",
      seriesKey,
    });
    return {
      ...result,
      legacyYDataMap: result.yDataMap,
      yDataMap: result.yDataMapWithNulls ?? result.yDataMap,
    };
  }, [
    data,
    xKey,
    yKey,
    yAxisKey,
    orientation,
    chartType,
    xType,
    v3,
    seriesKey,
    xOrder,
    yOrder,
    sparkline,
  ]);

  // Data a chart can't draw is reported instead of drawing an empty plot.
  const isPieChart = chartType === "pie" || chartType === "donut";
  const isRadarChart = chartType === "radar";
  const chartError = useMemo(
    () =>
      keyError ??
      (chartType === "scatter"
        ? scatterXError(normalized)
        : isPieChart && "yDataMap" in normalized
          ? pieValueError(normalized)
          : isRadarChart && "yDataMap" in normalized
            ? radarValueError(normalized)
            : "valueIsText" in normalized && normalized.valueIsText
              ? `The value column "${normalized.yFields[0]}" holds text, so no cell can be drawn. A heatmap needs a column (xKey or columnKey), a row (yAxisKey or rowKey) and a numeric value (yKey or valueKey); "${String(normalized.yFields[0])}" looks like the row, so pass it as yAxisKey.`
              : null),
    [keyError, chartType, isPieChart, isRadarChart, normalized],
  );
  // Slices that are drawn: zero, null and missing values have none.
  const pieSliceCount = useMemo(
    () =>
      !isPieChart
        ? 0
        : "yDataMap" in normalized
          ? countPieSlices(normalized)
          : normalized.xData.length,
    [isPieChart, normalized],
  );
  // All-zero pies used to draw a full ring of equal "0%" slices, and an
  // all-zero radar a dot.
  const pieEmpty =
    (isPieChart || isRadarChart) &&
    "yDataMap" in normalized &&
    (isPieChart ? pieSliceCount === 0 : allZero(normalized));
  useEffect(() => {
    if (chartError) {
      console.error(`[appkit-ui] ${chartType} chart: ${chartError}`);
    }
  }, [chartError, chartType]);

  // The palette has 8 colors: past 8 series or slices, colors repeat.
  const colorCount =
    chartType === "pie" || chartType === "donut"
      ? v3
        ? 0
        : pieSliceCount
      : chartType === "heatmap"
        ? 0
        : normalized.yFields.length;
  // colorPalette="sequential" on series or slices: spread them over the ramp.
  const sampleRamp =
    resolvedPalette === "sequential" &&
    chartType !== "heatmap" &&
    !resolvedCustomColors?.some((color) => color !== undefined);
  const rampCount =
    colorCount ||
    (chartType === "pie" || chartType === "donut"
      ? Math.min(pieSliceCount, PIE_MAX_SLICES)
      : normalized.xData.length);
  const colors = useMemo(
    () =>
      sampleRamp
        ? sampleRampForSeries(paletteColors, rampCount)
        : paletteColors,
    [sampleRamp, paletteColors, rampCount],
  );

  useEffect(() => {
    if (colorCount > MAX_DISTINCT_COLORS) {
      console.warn(
        `[appkit-ui] ${chartType} chart: ${colorCount} ${chartType === "pie" || chartType === "donut" ? "slices" : "series"} share ${MAX_DISTINCT_COLORS} colors, so colors repeat. Show the top ${MAX_DISTINCT_COLORS - 1} and group the rest as "Other" (pies do this with defaults="v3").`,
      );
    }
  }, [colorCount, chartType]);

  // ECharts stacks positive and negative values separately, so a stack with
  // both signs draws bands that cross; say so.
  const mixedSignStack = useMemo(() => {
    if (!stacked || chartType !== "area" || !("yDataMap" in normalized)) {
      return false;
    }
    let positive = false;
    let negative = false;
    for (const field of normalized.yFields) {
      for (const v of normalized.yDataMap[field] ?? []) {
        const n = Number(v);
        if (v === null || !Number.isFinite(n)) continue;
        if (n > 0) positive = true;
        if (n < 0) negative = true;
      }
    }
    return positive && negative;
  }, [stacked, chartType, normalized]);
  useEffect(() => {
    if (mixedSignStack) {
      console.warn(
        "[appkit-ui] area chart: the stack mixes positive and negative values, so its bands cross. Stack values of one sign, or use a line or bar chart.",
      );
    }
  }, [mixedSignStack]);

  useEffect(() => {
    if (chartType === "scatter" && symbolSize < 2) {
      console.warn(
        `[appkit-ui] scatter chart: symbolSize ${symbolSize} is too small to see; points are drawn at 2 px.`,
      );
    }
  }, [chartType, symbolSize]);

  useEffect(() => {
    if (heatmapCategorical) {
      console.warn(
        '[appkit-ui] heatmap: colorPalette="categorical" has no order, so it can\'t show low to high; the sequential palette is used. Use "diverging" for values around a midpoint.',
      );
    }
  }, [heatmapCategorical]);

  // A pie shows one measure, and repeated slice names share a legend entry.
  const pieWarning = useMemo(() => {
    if (chartType !== "pie" && chartType !== "donut") return null;
    if (normalized.yFields.length > 1) {
      return `only the first yKey ("${normalized.yFields[0]}") is drawn; ${normalized.yFields
        .slice(1)
        .map((f) => `"${f}"`)
        .join(", ")} ignored.`;
    }
    const seen = new Set<string>();
    for (const x of normalized.xData) {
      const name = String(x);
      if (seen.has(name)) {
        return `slice name ${JSON.stringify(name)} appears more than once; the slices share one legend entry. Aggregate by name in SQL.`;
      }
      seen.add(name);
    }
    return null;
  }, [chartType, normalized]);
  useEffect(() => {
    if (pieWarning)
      console.warn(`[appkit-ui] ${chartType} chart: ${pieWarning}`);
  }, [pieWarning, chartType]);

  // Long rows without a seriesKey draw a sawtooth; say how to fix it.
  const repeatedX = useMemo(() => {
    if (seriesKey || !["bar", "line", "area"].includes(chartType)) return null;
    const seen = new Set<string | number>();
    for (const x of normalized.xData) {
      if (seen.has(x)) return x;
      seen.add(x);
    }
    return null;
  }, [normalized, seriesKey, chartType]);
  useEffect(() => {
    if (repeatedX !== null) {
      console.warn(
        `[appkit-ui] ${chartType} chart: x value ${JSON.stringify(repeatedX)} appears more than once. For long rows (x, series, value), pass seriesKey to draw one series per value.`,
      );
    }
  }, [repeatedX, chartType]);

  // Memoize option building
  const option = useMemo(() => {
    const {
      xData,
      yFields,
      xField,
      chartType: detectedChartType,
      xAxisType,
      xDateOnly,
    } = normalized;
    const isValueX = xAxisType === "value";

    if (xData.length === 0) return null;

    // Determine chart mode first (needed to handle yDataMap)
    const isHeatmap = chartType === "heatmap";

    // Heatmaps use heatmapData instead of yDataMap
    // For other charts, yDataMap is required
    const yDataMap =
      "legacyYDataMap" in normalized ? normalized.legacyYDataMap : {};
    const yDataMapWithNulls =
      "yDataMapWithNulls" in normalized
        ? normalized.yDataMapWithNulls
        : undefined;

    const baseCtx: OptionBuilderContext = {
      xData,
      yDataMap,
      yDataMapWithNulls,
      yFields,
      colors: chartType === "radar" ? stableSeriesColors(yFields) : colors,
      title,
      showLegend,
      xField,
      ui,
      // v3 without a formatter: compact ticks, full values in tooltips.
      valueFormatter: valueFormatter ?? (v3 ? formatFullNumber : undefined),
      axisValueFormatter:
        valueFormatter ?? (v3 ? formatCompactNumber : undefined),
      valueLabelFormatter:
        valueFormatter ?? (v3 ? formatLabelNumber : undefined),
      xIsTime: detectedChartType === "timeseries",
      xDateOnly,
      v3,
      chartWidth,
      chartHeight,
      referenceLines,
      zoom,
      showValues,
      seriesConfig,
    };
    const isPie = chartType === "pie" || chartType === "donut";
    const isRadar = chartType === "radar";
    const isHorizontal =
      !isPie &&
      !isRadar &&
      !isHeatmap &&
      (orientation === "horizontal" ||
        (!orientation &&
          chartType === "bar" &&
          detectedChartType === "categorical" &&
          !isValueX &&
          (!v3 || !fitsVerticalBars(xData))));
    const isTimeSeries =
      detectedChartType === "timeseries" &&
      !isHorizontal &&
      !isRadar &&
      !isHeatmap;

    // Build option based on chart type
    let opt: Record<string, unknown>;

    if (isHeatmap && "yAxisData" in normalized && "heatmapData" in normalized) {
      const heatmapNorm = normalized as {
        yAxisData: (string | number)[];
        heatmapData: [number, number, number][];
        min: number;
        max: number;
      } & typeof normalized;
      opt = buildHeatmapOption({
        ...baseCtx,
        yAxisData: heatmapNorm.yAxisData,
        heatmapData: heatmapNorm.heatmapData,
        ...heatmapScale(
          heatmapNorm.min,
          heatmapNorm.max,
          min,
          typeof max === "number" ? max : undefined,
          resolvedPalette,
        ),
        // Unset: labels when they fit the cells.
        showLabels: showLabelsProp ?? false,
        autoShowLabels: showLabelsProp === undefined,
      });
    } else if (isRadar) {
      opt = buildRadarOption(baseCtx, showArea, max);
    } else if (isPie) {
      opt = buildPieOption(
        baseCtx,
        chartType as "pie" | "donut",
        innerRadius,
        showLabels,
        labelPosition,
        { centerLabel },
      );
    } else if (isHorizontal) {
      opt = buildHorizontalBarOption(baseCtx, stacked);
    } else {
      opt = buildCartesianOption({
        ...baseCtx,
        chartType,
        isTimeSeries,
        isValueX: isValueX && !isHorizontal,
        stacked,
        smooth,
        connectNulls,
        showSymbol,
        symbolSize,
        interactive,
      });
    }

    // Apply selection after custom options; empty selection is a no-op.
    if (sparkline) opt = toSparkline(opt);
    const merged = mergeChartOptions(
      identifyChartComponents(opt),
      customOptions,
      v3,
    );
    return applySelectionEmphasis(merged, selected);
  }, [
    normalized,
    colors,
    ui,
    title,
    showLegend,
    chartType,
    orientation,
    innerRadius,
    showLabels,
    labelPosition,
    centerLabel,
    stacked,
    smooth,
    connectNulls,
    showSymbol,
    symbolSize,
    showArea,
    min,
    max,
    customOptions,
    valueFormatter,
    selected,
    interactive,
    v3,
    chartWidth,
    chartHeight,
    referenceLines,
    zoom,
    showValues,
    seriesConfig,
    sparkline,
  ]);

  // Heatmap data uses axis indexes; preserve labels for click results instead
  // of exposing those raw positions.
  const axisLabels = useMemo(
    () => ({
      xLabels: normalized.xData,
      yLabels:
        "yAxisData" in normalized
          ? (normalized.yAxisData as (string | number)[])
          : undefined,
    }),
    [normalized],
  );

  // `onEvents` must not re-subscribe when the data changes (e.g. each SSE tick).
  const axisLabelsRef = useRef(axisLabels);
  axisLabelsRef.current = axisLabels;

  // What a click resolves against: the source rows and x positions.
  const clickContext = useMemo<ClickContext>(
    () => ({
      chartType,
      data,
      xField: normalized.xField,
      yFields: normalized.yFields,
      xData: normalized.xData,
      yDataMap: "yDataMap" in normalized ? normalized.yDataMap : undefined,
      rowIndex: normalized.rowIndex,
      cellRowIndex:
        "cellRowIndex" in normalized ? normalized.cellRowIndex : undefined,
      seriesLabels: radarPivot
        ? radarPivot.entities
        : normalized.yFields.map((f) => formatLabel(f)),
      seriesRows: radarPivot?.entityRows,
    }),
    [chartType, data, normalized, radarPivot],
  );
  const clickContextRef = useRef(clickContext);
  clickContextRef.current = clickContext;

  // Memoize by handler presence because echarts-for-react re-subscribes whenever
  // `onEvents` changes, while callers commonly pass a new inline callback on
  // every render. This also avoids churn during frequently changing data such
  // as SSE ticks.
  const onEvents = useMemo(
    () => ({
      // Refs, not state: remembering the reader's zoom and legend must not re-render the chart.
      datazoom: (params: unknown) => {
        const { batch, ...range } = params as ZoomEvent;
        const { start, end } = batch?.[0] ?? range;
        if (start !== undefined && end !== undefined) {
          readerStateRef.current.zoom = { start, end };
        }
      },
      legendselectchanged: (params: unknown) => {
        readerStateRef.current.legend = (
          params as { selected: Record<string, boolean> }
        ).selected;
      },
      ...(interactive
        ? {
            click: (params: unknown, instance: ECharts) => {
              const datum = mapToDatum(params, axisLabelsRef.current, instance);
              const event = (params as { event?: Record<string, unknown> })
                ?.event;
              const pointer =
                typeof event?.offsetX === "number" &&
                typeof event?.offsetY === "number"
                  ? { x: event.offsetX, y: event.offsetY }
                  : undefined;
              const result = onDataClickRef.current?.(
                resolveClickDatum(
                  datum,
                  clickContextRef.current,
                  radarGeometry(instance),
                  pointer,
                ),
              ) as void | Promise<void>;
              if (
                result &&
                typeof (result as Promise<void>).then === "function"
              ) {
                (result as Promise<void>).catch(() => {});
              }
            },
          }
        : {}),
    }),
    [interactive],
  );

  if (chartError) {
    return (
      <div
        role="alert"
        className="flex items-center justify-center p-4 text-center text-sm text-destructive"
        style={sizeStyle}
      >
        {chartError}
      </div>
    );
  }

  if (!option || pieEmpty) {
    return (
      <div
        className="flex items-center justify-center text-muted-foreground"
        style={sizeStyle}
      >
        No data
      </div>
    );
  }

  return (
    <ReactEChartsCore
      ref={chartRefCallback}
      echarts={echarts}
      style={sizeStyle}
      className={className}
      opts={{ renderer: "canvas" }}
      option={keepReaderState(option, readerStateRef.current)}
      // Replace these on every update: merged in place, a removed series, legend
      // entry, axis or zoom slider would stay on the chart.
      replaceMerge={["series", "xAxis", "yAxis", "legend", "dataZoom"]}
      lazyUpdate={true}
      onEvents={onEvents}
    />
  );
}
