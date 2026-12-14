import { color as zrColor } from "echarts/core";

import { FALLBACK_UI_TOKENS } from "./constants";
import type {
  ChartReferenceLine,
  ChartSeriesConfig,
  ChartType,
  ChartUITokens,
  ChartValue,
  ChartValueFormatter,
} from "./types";
import {
  createTimeSeriesData,
  escapeHtml,
  formatCompactNumber,
  formatExactNumber,
  formatLabel,
  formatLocalDate,
  formatTimeLabel,
  toChronologicalValue,
  truncateLabel,
} from "./utils";

// ============================================================================
// Option Builder Types
// ============================================================================

export interface OptionBuilderContext {
  xData: (string | number)[];
  /**
   * Zero-filled values.
   * @deprecated For gaps, use `yDataMapWithNulls`.
   */
  yDataMap: Record<string, (string | number)[]>;
  /** Gap-aware values. Takes precedence over `yDataMap` when provided. */
  yDataMapWithNulls?: Record<string, ChartValue[]>;
  yFields: string[];
  colors: string[];
  title?: string;
  showLegend: boolean;
  xField?: string;
  ui?: ChartUITokens;
  valueFormatter?: ChartValueFormatter;
  /** Formats value-axis ticks and color-scale labels. Falls back to `valueFormatter`. */
  axisValueFormatter?: ChartValueFormatter;
  /** Formats `showValues` labels. Falls back to `axisValueFormatter`. */
  valueLabelFormatter?: ChartValueFormatter;
  /** x holds timestamps drawn on a category axis (horizontal bars). */
  xIsTime?: boolean;
  /** x holds DATE values (no time of day). */
  xDateOnly?: boolean;
  /** Build with the `defaults="v3"` defaults. */
  v3?: boolean;
  /** Measured chart width in px, when known. Sizes axis labels. */
  chartWidth?: number;
  /** Measured chart height in px, when known. */
  chartHeight?: number;
  /** Target or reference lines at values of the value axis. */
  referenceLines?: ChartReferenceLine[];
  /** Add zoom (wheel/drag plus a slider) along the category or time axis. */
  zoom?: boolean;
  /** Label each bar (or scatter point) with its value. */
  showValues?: boolean;
  /** Per-`yKey` series type and value axis (combo charts). */
  seriesConfig?: Record<string, ChartSeriesConfig>;
}

export interface CartesianContext extends OptionBuilderContext {
  chartType: ChartType;
  isTimeSeries: boolean;
  /** Plot x on a numeric value axis (`xType="value"`). */
  isValueX?: boolean;
  stacked: boolean;
  smooth: boolean;
  /** Draw line/area across `null` values instead of leaving a gap. */
  connectNulls?: boolean;
  showSymbol: boolean;
  symbolSize: number;
  /**
   * Whether a click handler is attached. When true, line/area series set
   * `triggerLineEvent` so a click anywhere on the stroke fires (not just on a
   * symbol) — otherwise clicking a thin line is nearly impossible to land.
   */
  interactive?: boolean;
}

// ============================================================================
// Base Option Builder
// ============================================================================

function chartValues(ctx: OptionBuilderContext): Record<string, ChartValue[]> {
  return ctx.yDataMapWithNulls ?? ctx.yDataMap;
}

function buildBaseOption(ctx: OptionBuilderContext): Record<string, unknown> {
  const ui = ctx.ui ?? FALLBACK_UI_TOKENS;
  return {
    title: ctx.title
      ? {
          text: ctx.title,
          left: "center",
          textStyle: {
            color: ui.axisTitle,
            // A title wider than the card is cut with an ellipsis, not
            // centred and clipped on both sides.
            ...(ctx.chartWidth
              ? {
                  width: Math.max(40, ctx.chartWidth - TITLE_SIDE_MARGIN * 2),
                  overflow: "truncate",
                }
              : {}),
          },
        }
      : undefined,
    color: ctx.colors,
  };
}

function axisCommon(ui: ChartUITokens) {
  return {
    axisLabel: { color: ui.axisLabel },
    axisLine: { lineStyle: { color: ui.grid } },
    axisTick: { lineStyle: { color: ui.grid } },
    splitLine: { lineStyle: { color: ui.grid } },
    nameTextStyle: { color: ui.axisTitle },
  };
}

function mergeAxisLabel(
  ui: ChartUITokens,
  axisLabel: Record<string, unknown>,
): Record<string, unknown> {
  return {
    ...axisCommon(ui),
    axisLabel: { color: ui.axisLabel, ...axisLabel },
  };
}

/** Space kept free at each side of a title, in px. */
const TITLE_SIDE_MARGIN = 16;

/** Height a cartesian chart reserves above the plot for a title, in px. */
const TITLE_BAND = 44;

/** Share of the chart width the plot area of a vertical category axis gets. */
const PLOT_WIDTH_SHARE = 0.8;
/** Narrowest slot an upright category label gets before labels rotate. */
const MIN_UPRIGHT_LABEL_WIDTH = 48;
/** Pitch a 45 degree category label needs, in px. */
const ROTATED_LABEL_PITCH = 18;
/** Width a rotated category label is truncated to. */
const ROTATED_LABEL_WIDTH = 90;

/**
 * Axis label settings for a category axis along x. With a measured chart
 * width, every label is drawn and truncated (with an ellipsis) to the space it
 * has, rotating when the slots get too narrow. Without one (server render,
 * tests), labels are cut at a fixed character count as before.
 */
function categoryXAxisLabel(
  ctx: OptionBuilderContext,
  count: number,
  fallbackChars: number,
): Record<string, unknown> {
  if (!ctx.chartWidth || count === 0) {
    return {
      rotate: count > 10 ? 45 : 0,
      formatter: (v: string) => truncateLabel(String(v), fallbackChars),
    };
  }
  const slot = (ctx.chartWidth * PLOT_WIDTH_SHARE) / count;
  if (slot >= MIN_UPRIGHT_LABEL_WIDTH) {
    return { interval: 0, width: Math.floor(slot - 8), overflow: "truncate" };
  }
  return {
    // "auto" does not know the rotation: draw every nth label, n from the
    // pitch a 45 degree label needs.
    interval:
      slot >= ROTATED_LABEL_PITCH
        ? 0
        : Math.ceil(ROTATED_LABEL_PITCH / slot) - 1,
    // Rotated labels need about 17 px a slot: past that, thin them out.
    hideOverlap: true,
    rotate: 45,
    width: ROTATED_LABEL_WIDTH,
    overflow: "truncate",
  };
}

/** Approximate width of a formatted date label ("2026-01-05"), in px. */
const DATE_LABEL_WIDTH = 72;
/** The same with a time of day ("2026-01-05 13:00"). */
const DATE_TIME_LABEL_WIDTH = 110;

/**
 * Labels of bars over dates (a category axis of formatted dates). When the
 * slots are narrower than a date, every nth label is drawn, upright, instead
 * of 730 rotated labels forming a solid band. Dates that fit use the regular
 * category label settings.
 */
function dateBarXAxisLabel(
  ctx: OptionBuilderContext,
  count: number,
): Record<string, unknown> {
  const regular = categoryXAxisLabel(ctx, count, 10);
  if (!ctx.chartWidth || count === 0) return regular;
  const labelWidth = ctx.xDateOnly ? DATE_LABEL_WIDTH : DATE_TIME_LABEL_WIDTH;
  const slot = (ctx.chartWidth * PLOT_WIDTH_SHARE) / count;
  if (slot >= labelWidth / 2) return regular;
  return {
    interval: Math.ceil(labelWidth / slot) - 1,
    rotate: 0,
    hideOverlap: true,
  };
}

/** Pitch a 12 px row label needs, in px. */
const ROW_LABEL_PITCH = 16;

/**
 * Every nth row label of a horizontal bar chart when the rows are closer than
 * a label is tall (hideOverlap alone left them overprinted). Needs the
 * measured height; the plot is the height minus about 56 px of margins.
 */
function rowLabelInterval(ctx: OptionBuilderContext): Record<string, unknown> {
  if (!ctx.chartHeight || ctx.xData.length === 0) return {};
  const pitch = (ctx.chartHeight - 56) / ctx.xData.length;
  return pitch >= ROW_LABEL_PITCH
    ? {}
    : { interval: Math.ceil(ROW_LABEL_PITCH / Math.max(pitch, 1)) - 1 };
}

/** Height a horizontal bar chart spends outside its rows (axis, legend, padding), in px. */
const ROW_CHROME_HEIGHT = 56;

/**
 * Rows thinner than a label and its gap ({@link ROW_LABEL_PITCH}): stacked
 * labels inside the bars printed over each other and over the neighbouring
 * rows (hideOverlap did not catch them), so they are not drawn. With `zoom`
 * the reader can zoom in to make room, so the labels stay.
 */
function rowsTooThinForLabels(ctx: OptionBuilderContext): boolean {
  if (!ctx.chartHeight || ctx.xData.length === 0 || ctx.zoom) return false;
  const rowsHeight =
    ctx.chartHeight - ROW_CHROME_HEIGHT - (ctx.title ? TITLE_BAND : 0);
  return rowsHeight / ctx.xData.length < ROW_LABEL_PITCH;
}

/** Width a category label along y (horizontal bars, heatmap rows) gets. */
function categoryYLabelWidth(ctx: OptionBuilderContext): number {
  if (!ctx.chartWidth) return 100;
  return Math.round(Math.min(220, Math.max(60, ctx.chartWidth * 0.3)));
}

/**
 * Series legend: one scrolling row, so many series never wrap over the axis
 * labels (the old legend wrapped in a fixed 20% band).
 */
function seriesLegend(ui: ChartUITokens, ctx?: OptionBuilderContext) {
  const width = ctx?.chartWidth;
  return {
    type: "scroll",
    // Bounded width: the pager appears before the last item is cut, and one
    // long series name is truncated instead of taking a whole page.
    ...(width ? { width: Math.max(80, width - 48) } : {}),
    textStyle: {
      color: ui.axisTitle,
      ...(width
        ? {
            width: Math.max(60, Math.floor(width * 0.35)),
            overflow: "truncate",
          }
        : {}),
    },
    tooltip: { show: true },
  };
}

/** Height reserved under a cartesian plot for the one-row legend, in px. */
const LEGEND_BAND = 36;

function tooltipTokens(ui: ChartUITokens) {
  return {
    backgroundColor: ui.tooltipBg,
    borderColor: ui.grid,
    textStyle: { color: ui.axisTitle },
  };
}

/**
 * ECharts passes tuple-backed series (time-series, scatter, heatmap) to tooltip
 * value formatters as the whole tuple. The measure is always the final entry.
 */
function toMeasureValue(value: unknown): string | number {
  const scalar = Array.isArray(value) ? value[value.length - 1] : value;
  if (typeof scalar === "string" || typeof scalar === "number") return scalar;
  return scalar == null ? "" : String(scalar);
}

interface AxisTooltipItem {
  marker?: string;
  seriesName?: string;
  seriesIndex?: number;
  value?: unknown;
  axisValueLabel?: string;
}

/**
 * Axis tooltip for a stack: one line per series and a total. `topFirst` lists
 * the top band first, the order a vertical stack reads in (series 1 is the
 * bottom band). The total adds up the stacked fields only: a line or area
 * on the right axis (combo charts) is listed but not summed.
 */
function stackedTooltip(
  ctx: OptionBuilderContext,
  topFirst: boolean,
  stackedFields: ReadonlySet<string>,
) {
  return (params: unknown) => {
    const items = (
      Array.isArray(params) ? params : [params]
    ) as AxisTooltipItem[];
    const ordered = topFirst ? [...items].reverse() : items;
    const format = (value: string | number, field: string | undefined) =>
      ctx.valueFormatter && field
        ? ctx.valueFormatter(value, field)
        : String(value);
    let total = 0;
    const lines = ordered.map((item) => {
      const value = toMeasureValue(item.value);
      const n = Number(value);
      const field = ctx.yFields[item.seriesIndex ?? 0];
      if (value !== "" && Number.isFinite(n) && stackedFields.has(field)) {
        total += n;
      }
      const text = value === "" ? "-" : format(value, field);
      // `marker` is the series swatch, HTML built by ECharts.
      return `${item.marker ?? ""}${escapeHtml(item.seriesName ?? "")}: ${escapeHtml(text)}`;
    });
    const head = escapeHtml(items[0]?.axisValueLabel ?? "");
    // 0.1 + 0.2 + 1.1 is 1.4000000000000001: drop the float noise before the
    // sum reaches a formatter that prints it as it is.
    const exactTotal = Number(total.toPrecision(12));
    const totalLine = `<b>Total: ${escapeHtml(format(exactTotal, ctx.yFields[0]))}</b>`;
    return [head, ...lines, totalLine].join("<br/>");
  };
}

function tooltipValueFormatter(formatter: ChartValueFormatter, field: string) {
  return (value: unknown) => formatter(toMeasureValue(value), field);
}

function valueAxisLabel(
  ctx: OptionBuilderContext,
  field: string | undefined = ctx.yFields[0],
) {
  const formatter = ctx.axisValueFormatter ?? ctx.valueFormatter;
  // A user valueFormatter prints full numbers ("$2,000,000"): ticks that
  // would touch are hidden rather than run together.
  return formatter && field
    ? {
        hideOverlap: true,
        formatter: (value: string | number) => formatter(value, field),
      }
    : { hideOverlap: true };
}

// ============================================================================
// Radar Chart Option
// ============================================================================

/** Steps a radar rim rounds up to, times a power of ten. */
const NICE_STEPS = [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10];
/** Radar metrics whose largest values differ by more than this get their own scale. */
const RADAR_MIXED_SCALE_RATIO = 10;

/** The smallest "nice" number (1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8 x 10^k) >= `value`. */
function niceCeil(value: number): number {
  if (!(value > 0)) return 1;
  const magnitude = 10 ** Math.floor(Math.log10(value));
  const step = NICE_STEPS.find((m) => m * magnitude >= value * (1 - 1e-9));
  return (step ?? 10) * magnitude;
}

/**
 * One rim value per radar spoke. Metrics on one scale share a rim (the
 * largest value rounded up to a nice number, so scores out of 100 get 100,
 * not 120). When the largest values of the metrics differ by more than 10x,
 * each spoke gets its own rim, so small-scale metrics don't collapse to the
 * centre.
 */
function radarAxisMaxima(ctx: OptionBuilderContext): number[] {
  const perAxis = ctx.xData.map((_, i) =>
    Math.max(
      0,
      ...ctx.yFields.map((f) => Number(chartValues(ctx)[f]?.[i]) || 0),
    ),
  );
  const positive = perAxis.filter((v) => v > 0);
  const mixed =
    positive.length > 1 &&
    Math.max(...positive) / Math.min(...positive) > RADAR_MIXED_SCALE_RATIO;
  if (mixed) return perAxis.map(niceCeil);
  const shared = niceCeil(Math.max(0, ...perAxis));
  return perAxis.map(() => shared);
}

/** Smallest radius (px) at which a radar draws its default five rings. */
const RADAR_FULL_RINGS_RADIUS = 110;

/** Approximate width of one character of a spoke name, in px. */
const RADAR_NAME_CHAR_WIDTH = 6.5;

/**
 * Spoke names and radius from the measured size: names get up to a quarter of
 * the width and are truncated (with an ellipsis) past it, and the radius is
 * what is left, so neither the names nor the polygon are cut off. Before the
 * chart is measured, ECharts' default radius is kept.
 */
function radarLayout(ctx: OptionBuilderContext): Record<string, unknown> {
  const ui = ctx.ui ?? FALLBACK_UI_TOKENS;
  const { chartWidth: width, chartHeight: height } = ctx;
  if (!width || !height) {
    return { axisName: { color: ui.axisTitle } };
  }
  const longest = Math.max(0, ...ctx.xData.map((x) => String(x).length));
  // Characters that fit: every name when the longest fits in a quarter of the
  // width. The cut used to take three more off for the ellipsis even then, so
  // 24 names "Metric 1".."Metric 24" all read "Metric...".
  const fitChars =
    longest * RADAR_NAME_CHAR_WIDTH <= width * 0.25
      ? longest
      : Math.floor((width * 0.25) / RADAR_NAME_CHAR_WIDTH);
  const nameWidth = Math.round(
    Math.min(longest * RADAR_NAME_CHAR_WIDTH, width * 0.25),
  );
  const legendBand = ctx.showLegend && ctx.yFields.length > 1 ? 36 : 0;
  const titleBand = ctx.title ? 32 : 0;
  const radius = Math.max(
    30,
    Math.min(
      width / 2 - nameWidth - 12,
      (height - legendBand - titleBand) / 2 - 22,
    ),
  );
  return {
    radius: Math.round(radius),
    // Fewer rings on a small radar, so the 10 px ring values do not overlap
    // (60/40/20 at 200 px); the top value also clears the top metric name.
    splitNumber: radius >= RADAR_FULL_RINGS_RADIUS ? 5 : radius >= 50 ? 4 : 2,
    nameGap: 20,
    center: [
      "50%",
      Math.round(titleBand + (height - legendBand - titleBand) / 2),
    ],
    axisName: {
      color: ui.axisTitle,
      width: nameWidth,
      overflow: "truncate",
      // The width and overflow above are not applied to radar axis names, so
      // the names still ran past the card edges: cut them here as well.
      formatter: (name: string) =>
        String(name).length <= fitChars
          ? String(name)
          : truncateLabel(String(name), Math.max(4, fitChars - 3)),
    },
  };
}

export function buildRadarOption(
  ctx: OptionBuilderContext,
  showArea = true,
  max?: number | readonly number[],
): Record<string, unknown> {
  const ui = ctx.ui ?? FALLBACK_UI_TOKENS;
  const formatter = ctx.valueFormatter;
  const dataMax = radarAxisMaxima(ctx);
  const axisMax = dataMax.map((value, i) => {
    const given = typeof max === "number" ? max : max?.[i];
    return given !== undefined && Number.isFinite(given) && given > 0
      ? given
      : value;
  });
  // Ring values: on the first spoke when all spokes share a scale, on every
  // spoke when they don't.
  const sharedScale = axisMax.every((value) => value === axisMax[0]);
  const ringFormatter = ctx.axisValueFormatter ?? formatter;
  const field = ctx.yFields[0];
  const ringLabel = {
    show: true,
    showMinLabel: false,
    color: ui.axisLabel,
    fontSize: 10,
    ...(ringFormatter && field
      ? { formatter: (value: number) => ringFormatter(value, field) }
      : {}),
  };

  return {
    ...buildBaseOption(ctx),
    tooltip: { ...tooltipTokens(ui), trigger: "item" },
    legend:
      ctx.showLegend && ctx.yFields.length > 1
        ? { top: "bottom", ...seriesLegend(ui, ctx) }
        : undefined,
    radar: {
      indicator: ctx.xData.map((name, i) => ({
        name: String(name),
        max: axisMax[i],
        ...(i === 0 || !sharedScale ? { axisLabel: ringLabel } : {}),
      })),
      shape: "polygon",
      ...radarLayout(ctx),
      axisLine: { lineStyle: { color: ui.grid } },
      splitLine: { lineStyle: { color: ui.grid } },
      // Ring bands from the theme's grid color; ECharts' default light grey
      // bands stayed light in the dark theme.
      splitArea: {
        areaStyle: { color: [ui.grid, "transparent"], opacity: 0.35 },
      },
    },
    series: [
      {
        type: "radar",
        data: ctx.yFields.map((key, idx) => ({
          name: formatLabel(key),
          value: chartValues(ctx)[key],
          tooltip: formatter
            ? {
                valueFormatter: (value: unknown) => {
                  const values = Array.isArray(value) ? value : [value];
                  return values
                    .map((item) => formatter(toMeasureValue(item), key))
                    .join(", ");
                },
              }
            : undefined,
          itemStyle: { color: ctx.colors[idx % ctx.colors.length] },
          areaStyle: showArea ? { opacity: 0.3 } : undefined,
        })),
      },
    ],
  };
}

// ============================================================================
// Pie/Donut Chart Option
// ============================================================================

/** With `defaults="v3"`: most slices a pie draws before the tail becomes "Other". */
export const PIE_MAX_SLICES = 5;

/** Outer radius of a pie, in percent of the chart's half-size. */
const PIE_OUTER_RADIUS = 70;
/** Largest hole, as a share of the outer radius. */
const MAX_HOLE_SHARE = 0.9;

/**
 * The donut hole radius in percent, clamped to 0 up to 90% of the outer
 * radius (it used to pass the outer radius from 70 up and overflow the card
 * at 100). A DonutChart without `innerRadius` gets 40; `innerRadius={0}`
 * means no hole.
 */
function pieHoleRadius(
  chartType: "pie" | "donut",
  innerRadius: number | undefined,
): number {
  const requested = innerRadius ?? (chartType === "donut" ? 40 : 0);
  if (!Number.isFinite(requested) || requested <= 0) return 0;
  return Math.min(requested, PIE_OUTER_RADIUS * MAX_HOLE_SHARE);
}

interface PieSlice {
  name: string;
  value: ChartValue;
  /** x position of the slice; absent for the "Other" slice. */
  sourceIndex?: number;
}

/** Vertical pitch an outside pie label needs, in px. */
const PIE_LABEL_PITCH = 18;
/** Height above and below the pie that labels can't use, in px. */
const PIE_LABEL_VERTICAL_PADDING = 40;

/** Share of the total below which a slice is not labelled. */
const PIE_MIN_LABEL_SHARE = 0.01;

/**
 * Names of the slices that get a label. Outside labels: the largest ones, as
 * many as fit down the chart's height in the left and right columns. With 60
 * slices every outside label was drawn and they piled into an unreadable
 * block (hideOverlap did not catch it); the rest are named by the legend and
 * tooltip. Inside labels sit on their own slice and are not capped. Slices
 * under 1% of the total get no label either: next to a large slice they read
 * "0%" and printed on top of each other.
 */
function labelledSlices(
  slices: PieSlice[],
  height: number,
  outside: boolean,
): Set<string> {
  const capacity = outside
    ? 2 *
      Math.max(
        1,
        Math.floor((height - PIE_LABEL_VERTICAL_PADDING) / PIE_LABEL_PITCH),
      )
    : Infinity;
  const total = slices.reduce((sum, s) => sum + sliceValue(s), 0);
  const visible = slices.filter(
    (s) => total === 0 || sliceValue(s) / total >= PIE_MIN_LABEL_SHARE,
  );
  if (visible.length <= capacity) return new Set(visible.map((s) => s.name));
  return new Set(
    [...visible]
      .sort((a, b) => sliceValue(b) - sliceValue(a))
      .slice(0, capacity)
      .map((s) => s.name),
  );
}

function sliceValue(slice: PieSlice): number {
  const n = Number(slice.value);
  return Number.isFinite(n) ? n : 0;
}

/**
 * v3 slices: largest first, and past {@link PIE_MAX_SLICES} the smallest are
 * summed into one "Other" slice (top 4 plus Other).
 */
function v3Slices(slices: PieSlice[]): PieSlice[] {
  const sorted = [...slices].sort((a, b) => sliceValue(b) - sliceValue(a));
  if (sorted.length <= PIE_MAX_SLICES) return sorted;
  const head = sorted.slice(0, PIE_MAX_SLICES - 1);
  const other = sorted
    .slice(PIE_MAX_SLICES - 1)
    .reduce((sum, slice) => sum + sliceValue(slice), 0);
  return [...head, { name: "Other", value: other }];
}

/** Below this width (px) the pie legend moves under the pie. */
const PIE_SIDE_LEGEND_MIN_WIDTH = 360;
/** Share of the chart width a side legend may take. */
const PIE_SIDE_LEGEND_SHARE = 0.3;

/**
 * Where the pie legend goes and how wide its names may be. A side legend gets
 * at most 30% of the width (names are truncated to fit); on a narrow or tall
 * chart, and in v3, the legend goes underneath. The pie keeps its original
 * centre (v3: 50%/44% with a legend, 50%/50% without; otherwise 60%/50%), the
 * fixed point the chart-click tests aim at. Before the chart is measured,
 * names are truncated at 120 px.
 */
function pieBaseLayout(ctx: OptionBuilderContext): {
  center: [string, string];
  legendAtBottom: boolean;
  legendTextWidth: number;
} {
  const width = ctx.chartWidth;
  const height = ctx.chartHeight;
  if (!ctx.showLegend) {
    return {
      center: ctx.v3 ? ["50%", "50%"] : ["60%", "50%"],
      legendAtBottom: false,
      legendTextWidth: 0,
    };
  }
  const narrow =
    width !== undefined &&
    (width < PIE_SIDE_LEGEND_MIN_WIDTH ||
      (height !== undefined && width < height * 1.2));
  if (ctx.v3 || narrow) {
    return {
      center: ctx.v3 ? ["50%", "44%"] : ["60%", "50%"],
      legendAtBottom: true,
      legendTextWidth: width ? Math.max(60, Math.floor(width * 0.4)) : 160,
    };
  }
  if (width === undefined) {
    return {
      center: ["60%", "50%"],
      legendAtBottom: false,
      legendTextWidth: 120,
    };
  }
  const legendWidth = Math.floor(width * PIE_SIDE_LEGEND_SHARE);
  return {
    center: ["60%", "50%"],
    legendAtBottom: false,
    // Swatch and gap take about 30 px.
    legendTextWidth: Math.max(40, legendWidth - 30),
  };
}

/** Approximate width of a legend character, in px. */
const LEGEND_CHAR_WIDTH = 7;
/** Fewest characters of a name a pie legend keeps. */
const MIN_LEGEND_NAME_CHARS = 6;

/** Height a title takes above a pie, and a bottom legend takes below it, in px. */
const PIE_TITLE_BAND = 40;
const PIE_LEGEND_BAND = 32;

interface PieLayout {
  center: [string | number, string | number];
  legendAtBottom: boolean;
  legendTextWidth: number;
  /** Factor (up to 1) the radii are scaled by to leave room for a title. */
  radiusScale: number;
}

/**
 * {@link pieBaseLayout} with a title: the pie is centred in the height left
 * under the title (and above a bottom legend) and shrinks when that is less
 * than the pie needs, so the title never sits on the pie or the ring.
 */
function pieLayout(ctx: OptionBuilderContext): PieLayout {
  const base = pieBaseLayout(ctx);
  const { chartWidth: width, chartHeight: height } = ctx;
  if (!ctx.title || !width || !height) return { ...base, radiusScale: 1 };
  const bottom = ctx.showLegend && base.legendAtBottom ? PIE_LEGEND_BAND : 0;
  const available = height - PIE_TITLE_BAND - bottom;
  const half = Math.min(width, height) / 2;
  const wanted = (PIE_OUTER_RADIUS / 100) * half;
  const radiusScale = Math.min(1, Math.max(0.3, (available / 2 - 6) / wanted));
  return {
    ...base,
    center: [base.center[0], Math.round(PIE_TITLE_BAND + available / 2)],
    radiusScale,
  };
}

/** Largest and smallest font size of the donut hole text, in px. */
const CENTER_FONT_MAX = 24;
const CENTER_FONT_MIN = 11;
/** Average glyph width as a share of the font size. */
const GLYPH_WIDTH = 0.6;

/** Line height of the smallest hole text, in px. */
const CENTER_LINE_HEIGHT = 14;

/**
 * Breaks `text` at spaces into lines of at most `box` px at the smallest font
 * size, as many lines as fit in `box` px; the last line ends in "..." when
 * text is left over.
 */
function wrapCenterText(text: string, box: number): string {
  const perLine = Math.max(
    4,
    Math.floor(box / (CENTER_FONT_MIN * GLYPH_WIDTH)),
  );
  const maxLines = Math.max(1, Math.floor(box / CENTER_LINE_HEIGHT));
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const next = line ? `${line} ${word}` : word;
    if (next.length <= perLine || !line) {
      line = next;
    } else {
      lines.push(line);
      line = word;
    }
  }
  if (line) lines.push(line);
  // Each line is cut once: a word longer than a line, or the last line when
  // text is left over, ends in a single "...".
  const shown = lines.slice(0, maxLines);
  return shown
    .map((l, i) => {
      const leftOver = i === shown.length - 1 && lines.length > maxLines;
      return leftOver || l.length > perLine
        ? `${l.slice(0, perLine - 3)}...`
        : l;
    })
    .join("\n");
}

/**
 * Fits the donut hole text: the font shrinks with the hole and the text
 * length, and a total that still doesn't fit is compacted ("9.7M"). Before the
 * chart is measured, totals of 7 or more characters are compacted.
 */
function centerFit(
  content: { total: number; full: string } | { text: string } | undefined,
  hole: number,
  ctx: OptionBuilderContext,
): { text: string; fontSize: number } | undefined {
  if (!content) return undefined;
  const side =
    ctx.chartWidth && ctx.chartHeight
      ? Math.min(ctx.chartWidth, ctx.chartHeight)
      : undefined;
  // ECharts radius percentages are of half the smaller side.
  const holeWidth = side ? (hole / 100) * side * 0.85 : undefined;
  const fontFor = (text: string) =>
    holeWidth
      ? Math.min(
          CENTER_FONT_MAX,
          Math.floor(holeWidth / (Math.max(1, text.length) * GLYPH_WIDTH)),
        )
      : 20;
  if ("text" in content) {
    // Text that does not fit even at the smallest font is wrapped inside the
    // square that fits the hole and cut with an ellipsis past it, instead of
    // running over the ring.
    const fits = !holeWidth || fontFor(content.text) >= CENTER_FONT_MIN;
    return {
      text:
        fits || !side
          ? content.text
          : wrapCenterText(content.text, Math.floor((hole / 100) * side * 0.7)),
      fontSize: Math.max(CENTER_FONT_MIN, fontFor(content.text)),
    };
  }
  let text = content.full;
  const tooLong = holeWidth
    ? fontFor(text) < CENTER_FONT_MIN
    : text.length >= 7;
  if (tooLong) text = formatCompactNumber(content.total);
  return { text, fontSize: Math.max(CENTER_FONT_MIN, fontFor(text)) };
}

/** Pie or donut extras beyond the shared props. */
interface PieOptionExtras {
  /** Text in the donut hole; `true` shows the formatted total. */
  centerLabel?: string | boolean;
}

export function buildPieOption(
  ctx: OptionBuilderContext,
  chartType: "pie" | "donut",
  innerRadius: number | undefined,
  showLabels: boolean,
  labelPosition: string,
  extras: PieOptionExtras = {},
): Record<string, unknown> {
  const ui = ctx.ui ?? FALLBACK_UI_TOKENS;
  const valueField = ctx.yFields[0];
  // `sourceIndex` maps a clicked slice back to its x position.
  const rawSlices: PieSlice[] = ctx.xData.map((name, i) => ({
    name: String(name),
    value: chartValues(ctx)[valueField]?.[i] ?? 0,
    sourceIndex: i,
  }));
  // Zero and missing values have no share: drawing them (as a 3-degree sliver
  // labelled "0%") misstates the data.
  const drawn = rawSlices.filter((slice) => sliceValue(slice) > 0);
  const pieData = ctx.v3 ? v3Slices(drawn) : drawn;

  const layout = pieLayout(ctx);
  // Outside labels (v3) get room: a smaller pie, and labels that align to the
  // card edges and use all the space there.
  const outsideLabels = ctx.v3 && showLabels && labelPosition === "outside";
  const radiusScale = layout.radiusScale * (outsideLabels ? 0.85 : 1);
  const hole = pieHoleRadius(chartType, innerRadius);
  const isDonut = hole > 0;
  const formatter = ctx.valueFormatter;
  const shortFormatter = ctx.axisValueFormatter ?? formatter;
  const total = pieData.reduce((sum, slice) => sum + sliceValue(slice), 0);
  const formatValue = (value: number) =>
    shortFormatter && valueField
      ? shortFormatter(value, valueField)
      : String(value);

  // v3: the legend carries name, value and share; slice labels are off.
  const values = new Map(pieData.map((slice) => [slice.name, slice]));
  const v3LegendFormatter = (name: string) => {
    const slice = values.get(name);
    if (!slice || total === 0) return name;
    const share = Math.round((sliceValue(slice) / total) * 1000) / 10;
    const stats = `  ${formatValue(sliceValue(slice))}  ${share}%`;
    // Truncate the name, not the whole string: the value and share are the
    // reason the legend exists. About 7 px a character, "..." included.
    const chars = Math.floor(layout.legendTextWidth / LEGEND_CHAR_WIDTH);
    const budget = Math.max(MIN_LEGEND_NAME_CHARS, chars - stats.length - 3);
    return `${truncateLabel(name, budget)}${stats}`;
  };

  const labelled = labelledSlices(
    pieData,
    ctx.chartHeight ?? 300,
    labelPosition === "outside",
  );

  const centerLabel =
    extras.centerLabel ?? (ctx.v3 && chartType === "donut" ? true : undefined);
  const center = centerFit(
    isDonut && centerLabel
      ? centerLabel === true
        ? { total, full: formatValue(total) }
        : { text: centerLabel }
      : undefined,
    hole * radiusScale,
    ctx,
  );
  const centerText = center?.text;

  const base = buildBaseOption(ctx);

  return {
    ...base,
    ...(centerText !== undefined
      ? {
          title: [
            ...(base.title ? [base.title] : []),
            {
              text: centerText,
              left: layout.center[0],
              top: layout.center[1],
              textAlign: "center",
              textVerticalAlign: "middle",
              textStyle: {
                color: ui.axisTitle,
                fontSize: center?.fontSize,
                fontWeight: 600,
                // Wrapped lines need a line height of their own, or they
                // print over each other.
                ...(centerText.includes("\n")
                  ? { lineHeight: CENTER_LINE_HEIGHT }
                  : {}),
              },
            },
          ],
        }
      : {}),
    tooltip: {
      ...tooltipTokens(ui),
      trigger: "item",
      formatter:
        formatter && valueField
          ? (params: {
              name: string;
              value: string | number;
              percent: number;
            }) =>
              `${escapeHtml(String(params.name))}: ${escapeHtml(
                formatter(params.value, valueField),
              )} (${params.percent}%)`
          : "{b}: {c} ({d}%)",
    },
    legend: ctx.showLegend
      ? {
          type: "scroll",
          ...(layout.legendAtBottom
            ? { orient: "horizontal", left: "center", bottom: 0 }
            : { orient: "vertical", left: 0, top: "middle" }),
          ...(ctx.v3 ? { formatter: v3LegendFormatter } : {}),
          textStyle: {
            color: ui.axisTitle,
            width: layout.legendTextWidth,
            overflow: "truncate",
          },
          tooltip: { show: true },
          // Hiding a slice used to rescale the rest to a full circle with no
          // sign that a part was missing.
          selectedMode: false,
        }
      : undefined,
    series: [
      {
        type: "pie",
        ...(valueField ? { name: formatLabel(valueField) } : {}),
        radius: isDonut
          ? [`${hole * radiusScale}%`, `${PIE_OUTER_RADIUS * radiusScale}%`]
          : `${PIE_OUTER_RADIUS * radiusScale}%`,
        center: layout.center,
        data:
          showLabels && labelPosition !== "center"
            ? pieData.map((slice) =>
                labelled.has(slice.name)
                  ? slice
                  : {
                      ...slice,
                      label: { show: false },
                      labelLine: { show: false },
                    },
              )
            : pieData,
        ...(outsideLabels ? { labelLayout: { hideOverlap: true } } : {}),
        // Inside labels in the slice color vanished on their own slice; they
        // are white with a dark outline. "center" used to draw only the first
        // slice's label in the middle; it now shows the hovered slice. On a
        // pie it sits over the slices, so it is drawn like an inside label;
        // in a donut's hole it takes the text color.
        label: {
          show: showLabels && labelPosition !== "center",
          position: labelPosition,
          formatter: "{b}: {d}%",
          ...(outsideLabels
            ? { alignTo: "edge", edgeDistance: 8, minMargin: 4 }
            : {}),
          ...(labelPosition === "center" && isDonut
            ? { color: ui.axisTitle, textBorderWidth: 0 }
            : labelPosition === "inside" || labelPosition === "center"
              ? {
                  color: "#fff",
                  textBorderColor: "rgba(0, 0, 0, 0.45)",
                  textBorderWidth: 2,
                }
              : { color: "inherit", textBorderWidth: 0 }),
        },
        emphasis: {
          ...(showLabels && labelPosition === "center"
            ? { label: { show: true, fontWeight: 600 } }
            : {}),
          itemStyle: {
            shadowBlur: 10,
            shadowOffsetX: 0,
            shadowColor: "rgba(0, 0, 0, 0.5)",
          },
        },
      },
    ],
  };
}

// ============================================================================
// Horizontal Bar Chart Option
// ============================================================================

export function buildHorizontalBarOption(
  ctx: OptionBuilderContext,
  stacked: boolean,
): Record<string, unknown> {
  const ui = ctx.ui ?? FALLBACK_UI_TOKENS;
  const hasMultipleSeries = ctx.yFields.length > 1;
  // `series` config: the "right" value axis is drawn along the top.
  const topFields = ctx.yFields.filter(
    (f) => ctx.seriesConfig?.[f]?.axis === "right",
  );
  const bottomFields = ctx.yFields.filter((f) => !topFields.includes(f));
  const bottomAxis = {
    type: "value",
    ...valueSplitNumber(ctx),
    ...mergeAxisLabel(ui, valueAxisLabel(ctx, bottomFields[0])),
    ...referenceAxisRange(ctx, true),
  };

  return {
    ...buildBaseOption(ctx),
    tooltip: {
      ...tooltipTokens(ui),
      trigger: "axis",
      axisPointer: { type: "shadow" },
      ...(stacked && hasMultipleSeries
        ? { formatter: stackedTooltip(ctx, false, new Set(ctx.yFields)) }
        : {}),
    },
    legend:
      ctx.showLegend && hasMultipleSeries
        ? { top: "bottom", ...seriesLegend(ui, ctx) }
        : undefined,
    ...(ctx.zoom ? { dataZoom: zoomComponents("y") } : {}),
    // Pixel margins, with the label space reserved by containLabel: the old
    // fixed 20% left and 5% bottom clipped long labels and the value ticks.
    grid: {
      left: 8,
      right:
        Math.max(24, stacked ? 0 : valueLabelWidth(ctx)) +
        (ctx.zoom ? ZOOM_SLIDER_SIZE + 8 : 0),
      top: (ctx.title ? TITLE_BAND : 12) + (topFields.length ? 12 : 0),
      bottom: ctx.showLegend && hasMultipleSeries ? 40 : 8,
      containLabel: true,
    },
    xAxis: topFields.length
      ? [
          bottomAxis,
          {
            type: "value",
            position: "top",
            ...mergeAxisLabel(ui, valueAxisLabel(ctx, topFields[0])),
            splitLine: { show: false },
          },
        ]
      : bottomAxis,
    yAxis: {
      type: "category",
      data: ctx.xData,
      // v3: the first row is the top bar, so `ORDER BY value DESC` reads
      // largest first.
      ...(ctx.v3 ? { inverse: true } : {}),
      ...mergeAxisLabel(ui, {
        width: categoryYLabelWidth(ctx),
        overflow: "truncate",
        // About 30 rows in 360 px leave 11 px a 12 px label: drop the ones
        // that would overlap.
        hideOverlap: true,
        ...rowLabelInterval(ctx),
        // With a measured width ECharts truncates to `width`; otherwise cut
        // at a character count.
        ...(ctx.xIsTime
          ? {
              formatter: (value: string) =>
                formatTimeLabel(Number(value), ctx.xDateOnly === true),
            }
          : ctx.chartWidth
            ? {}
            : { formatter: (value: string) => truncateLabel(String(value)) }),
      }),
      // Dates on a category axis: format the tooltip header the same way.
      ...(ctx.xIsTime
        ? {
            axisPointer: {
              label: {
                formatter: (params: { value: string | number }) =>
                  formatTimeLabel(Number(params.value), ctx.xDateOnly === true),
              },
            },
          }
        : {}),
    },
    series: withReferenceLines(
      roundBarEnds(
        ctx.yFields.map((key, idx) => {
          // Combo series (`series` prop) were ignored here: a line or area
          // series was drawn as a second bar on the first value axis.
          const config = ctx.seriesConfig?.[key];
          const own = config?.type ?? "bar";
          const ownLineLike = own === "line" || own === "area";
          return {
            name: formatLabel(key),
            type: own === "area" ? "line" : own,
            ...(config?.axis === "right" ? { xAxisIndex: 1 } : {}),
            data:
              ownLineLike || stacked
                ? chartValues(ctx)[key]
                : withSignedLabels(ctx, chartValues(ctx)[key], "left"),
            stack:
              stacked && !ownLineLike
                ? ctx.seriesConfig
                  ? `bar-${config?.axis ?? "left"}`
                  : "total"
                : undefined,
            ...(own === "area" ? { areaStyle: { opacity: 0.3 } } : {}),
            label:
              ownLineLike || (stacked && rowsTooThinForLabels(ctx))
                ? undefined
                : valueLabel(ctx, key, stacked ? "inside" : "right"),
            ...valueLabelLayout(ctx, !ownLineLike),
            itemStyle: ownLineLike ? undefined : { borderRadius: [0, 4, 4, 0] },
            color: ctx.colors[idx % ctx.colors.length],
            tooltip: ctx.valueFormatter
              ? {
                  valueFormatter: tooltipValueFormatter(
                    ctx.valueFormatter,
                    key,
                  ),
                }
              : undefined,
          };
        }),
        true,
      ),
      ctx,
      "xAxis",
    ),
  };
}

// ============================================================================
// Heatmap Chart Option
// ============================================================================

export interface HeatmapContext extends OptionBuilderContext {
  /** Y-axis categories (rows) */
  yAxisData: (string | number)[];
  /** Heatmap data as [xIndex, yIndex, value] tuples */
  heatmapData: [number, number, number][];
  /** Min value for color scale */
  min: number;
  /** Max value for color scale */
  max: number;
  /** Show value labels on cells unless `autoShowLabels` is enabled. */
  showLabels: boolean;
  /** Choose whether labels fit the cells automatically, overriding `showLabels`. */
  autoShowLabels?: boolean;
}

/** Width of the heatmap color scale bar, in px. */
const SCALE_BAR_WIDTH = 14;
/** Approximate width of one character of a scale label, in px. */
const SCALE_CHAR_WIDTH = 7;
/** ECharts' default length of a continuous color scale bar, in px. */
const SCALE_BAR_MAX_HEIGHT = 140;
/** Space an end label takes above or below the scale bar, in px. */
const SCALE_END_LABEL_SPACE = 24;

/**
 * Length of the color scale bar: ECharts' 140 px, shorter when the chart is
 * too short for the bar and its end labels (they were clipped in a 140 px
 * card, and the bar ran the whole height).
 */
function scaleBarHeight(ctx: HeatmapContext): number | undefined {
  if (!ctx.chartHeight) return undefined;
  const top = ctx.title ? 40 : 12;
  const room = ctx.chartHeight - top - 8 - 2 * SCALE_END_LABEL_SPACE;
  return Math.max(20, Math.min(SCALE_BAR_MAX_HEIGHT, room));
}

/**
 * Cell labels on a translucent ramp: ECharts picks white or black from the
 * fill without its alpha, so labels on pale see-through cells were near white
 * on near white. They use the theme's text color with a halo instead.
 */
function translucentRampLabel(
  colors: string[],
  ui: ChartUITokens,
): Record<string, unknown> {
  const translucent = colors.some((color) => {
    const rgba = zrColor.parse(color);
    return rgba !== undefined && rgba[3] < 1;
  });
  return translucent
    ? {
        color: ui.axisTitle,
        textBorderColor: ui.tooltipBg,
        textBorderWidth: 2,
      }
    : {};
}

/** Most cells a heatmap labels by default. */
const HEATMAP_MAX_LABELLED_CELLS = 100;
/** Narrowest cell that gets a label, in px. */
const HEATMAP_MIN_LABEL_CELL_WIDTH = 32;

/**
 * Default for heatmap cell labels: on for up to 100 cells, when each cell is
 * at least 32 px wide (measured), or there are at most 12 columns (before the
 * chart is measured). Labels used to be on always and printed over each other
 * past about ten columns.
 */
function heatmapLabelsFit(ctx: HeatmapContext): boolean {
  const columns = ctx.xData.length;
  if (columns * ctx.yAxisData.length > HEATMAP_MAX_LABELLED_CELLS) return false;
  if (ctx.chartWidth) {
    // The plot gets about 70% of the width (grid left and right 15%).
    return (ctx.chartWidth * 0.7) / columns >= HEATMAP_MIN_LABEL_CELL_WIDTH;
  }
  return columns <= 12;
}

export function buildHeatmapOption(
  ctx: HeatmapContext,
): Record<string, unknown> {
  const ui = ctx.ui ?? FALLBACK_UI_TOKENS;
  const valueField = ctx.yFields[0];
  const formatter = ctx.valueFormatter;
  const axisFormatter = ctx.axisValueFormatter ?? formatter;
  const barHeight = scaleBarHeight(ctx);
  const formatHeatmapValue = (value: number) =>
    formatter && valueField ? formatter(value, valueField) : String(value);
  const formatScaleValue = (value: number) =>
    axisFormatter && valueField
      ? axisFormatter(value, valueField)
      : String(value);
  // The color scale bar plus its widest end label.
  const scaleLabel = Math.max(
    formatScaleValue(ctx.min).length,
    formatScaleValue(ctx.max).length,
  );
  const scaleWidth = SCALE_BAR_WIDTH + 8 + scaleLabel * SCALE_CHAR_WIDTH;
  return {
    ...buildBaseOption(ctx),
    tooltip: {
      ...tooltipTokens(ui),
      trigger: "item",
      formatter: (params: { data: [number, number, number] }) => {
        const [xIdx, yIdx, value] = params.data;
        // Function formatter output is injected as raw HTML into the
        // tooltip DOM, so data-derived labels must be escaped.
        const xLabel = escapeHtml(String(ctx.xData[xIdx] ?? xIdx));
        const yLabel = escapeHtml(String(ctx.yAxisData[yIdx] ?? yIdx));
        return `${xLabel}, ${yLabel}: ${escapeHtml(formatHeatmapValue(value))}`;
      },
    },
    grid: {
      // Pixel margins with the label space reserved by containLabel; the
      // right margin holds the color scale and its widest label.
      left: 8,
      right: ctx.showLegend ? scaleWidth + 16 : 16,
      top: ctx.title ? 40 : 12,
      bottom: 8,
      containLabel: true,
    },
    xAxis: {
      type: "category",
      data: ctx.xData,
      splitArea: { show: true },
      ...mergeAxisLabel(ui, categoryXAxisLabel(ctx, ctx.xData.length, 10)),
    },
    yAxis: {
      type: "category",
      data: ctx.yAxisData,
      splitArea: { show: true },
      ...mergeAxisLabel(
        ui,
        ctx.chartWidth
          ? { width: categoryYLabelWidth(ctx), overflow: "truncate" }
          : { formatter: (v: string) => truncateLabel(String(v), 12) },
      ),
    },
    visualMap: {
      min: ctx.min,
      max: ctx.max,
      // Drag handles filtered cells out of the chart; off by default.
      calculable: false,
      // showLegend hides the scale; the colors still apply.
      show: ctx.showLegend,
      orient: "vertical",
      right: 4,
      top: "center",
      itemWidth: SCALE_BAR_WIDTH,
      ...(barHeight ? { itemHeight: barHeight } : {}),
      textStyle: { color: ui.axisTitle },
      // `calculable: false` also removed the handle labels, so the scale had
      // no numbers: print the largest and smallest value at its ends.
      text: [formatScaleValue(ctx.max), formatScaleValue(ctx.min)],
      // The formatter only feeds the hover indicator's label, which printed
      // the hovered value beside the scale, on top of the end label. The
      // tooltip already shows it; the indicator marker stays.
      formatter: () => "",
      inRange: {
        // A visualMap gradient needs at least two stops; with a single-color
        // palette, ramp from a light grey to that color instead of passing a
        // one-entry array (which ECharts renders as a flat, unreadable scale).
        color: ctx.colors.length >= 2 ? ctx.colors : ["#f0f0f0", ctx.colors[0]],
      },
    },
    series: [
      {
        type: "heatmap",
        ...(valueField ? { name: formatLabel(valueField) } : {}),
        data: ctx.heatmapData,
        label: {
          show: ctx.autoShowLabels ? heatmapLabelsFit(ctx) : ctx.showLabels,
          formatter: (params: { data: [number, number, number] }) =>
            formatHeatmapValue(params.data[2]),
          ...translucentRampLabel(ctx.colors, ui),
        },
        emphasis: {
          itemStyle: {
            shadowBlur: 10,
            shadowColor: "rgba(0, 0, 0, 0.5)",
          },
        },
      },
    ],
  };
}

// ============================================================================
// Cartesian Chart Option (line, bar, area, scatter)
// ============================================================================

/** A finite number from a number or numeric string, else `null`. */
function toFiniteNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/**
 * Scatter points: a point is dropped when either value is missing or not a
 * number, so null, empty and text values are all handled the same way.
 */
/** Scatter tooltip: the series name, then both fields with their values. */
function scatterTooltip(ctx: OptionBuilderContext, xIsTime = false) {
  const xField = ctx.xField ?? "x";
  const format = (value: unknown, field: string) => {
    if (xIsTime && field === xField && typeof value === "number") {
      return formatTimeLabel(value, ctx.xDateOnly === true);
    }
    const v =
      typeof value === "number" || typeof value === "string" ? value : "";
    return ctx.valueFormatter ? ctx.valueFormatter(v, field) : String(v);
  };
  return (params: {
    seriesName?: string;
    value?: unknown;
    seriesIndex?: number;
  }) => {
    const [x, y] = Array.isArray(params.value) ? params.value : [];
    const yField = ctx.yFields[params.seriesIndex ?? 0] ?? "y";
    const rows = [
      `${escapeHtml(formatLabel(xField))}: ${escapeHtml(format(x, xField))}`,
      `${escapeHtml(formatLabel(yField))}: ${escapeHtml(format(y, yField))}`,
    ];
    const head =
      ctx.yFields.length > 1 && params.seriesName
        ? `${escapeHtml(params.seriesName)}<br/>`
        : "";
    return head + rows.join("<br/>");
  };
}

/** Room under a scatter plot's x ticks for the axis name, in px. */
const SCATTER_X_NAME_BAND = 40;
/** Gap between a category x axis and its name below upright labels, in px. */
const X_NAME_GAP = 28;
/** The same below 45 degree labels. */
const X_NAME_GAP_ROTATED = 80;

/** Largest |x| from which scatter x ticks are compacted. */
const SCATTER_COMPACT_X_MIN = 10000;

/** Smallest scatter point drawn, in px. */
const MIN_SCATTER_SYMBOL = 2;

/** Point opacity for a scatter with `count` points. */
function scatterOpacity(count: number): number {
  if (count <= 50) return 0.8;
  if (count <= 500) return 0.6;
  if (count <= 5000) return 0.35;
  return 0.2;
}

/** Positions in `xData` that become scatter points (both values numbers). */
export function scatterPointIndices(
  xData: (string | number)[],
  yData: readonly ChartValue[],
): number[] {
  const indices: number[] = [];
  for (let i = 0; i < xData.length; i++) {
    if (toFiniteNumber(xData[i]) !== null && toFiniteNumber(yData[i]) !== null)
      indices.push(i);
  }
  return indices;
}

function scatterPoints(
  xData: (string | number)[],
  yData: ChartValue[],
): [number, number][] {
  return scatterPointIndices(xData, yData).map((i) => [
    toFiniteNumber(xData[i]) as number,
    toFiniteNumber(yData[i]) as number,
  ]);
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Up to about two months of data, ticks fall on days. */
const SHORT_TIME_SPAN_MS = 62 * DAY_MS;

/**
 * Tick labels of a time axis. ECharts' defaults print a bare day number
 * ("2", "3") and, on Jan 1, the year, so ten days of data read
 * "2026 2 3 4 …" with no month. Days now read "Jan 2"; on a span of up to
 * about two months, month ticks do too ("Feb 1"), while
 * longer spans keep "Feb" and "2026". Times of day read "14:00", and "14:00:05"
 * when the second is not zero, so ticks seconds apart stay distinct. On a short
 * span, January 1 keeps its year ("Jan 1, 2026").
 */
function timeAxisLabelFormatter(
  xData: (string | number)[],
): (value: number) => string {
  // A loop, not Math.max(...times): spreading 100k+ points overflows the stack.
  let min = Infinity;
  let max = -Infinity;
  for (const x of xData) {
    const t = Number(x);
    if (!Number.isFinite(t)) continue;
    if (t < min) min = t;
    if (t > max) max = t;
  }
  const short = max >= min && max - min <= SHORT_TIME_SPAN_MS;
  return (value: number) => {
    const d = new Date(value);
    const month = d.toLocaleString("en-US", { month: "short" });
    const monthDay = `${month} ${d.getDate()}`;
    if (d.getHours() || d.getMinutes() || d.getSeconds()) {
      const pad = (n: number) => String(n).padStart(2, "0");
      const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
      return d.getSeconds() ? `${time}:${pad(d.getSeconds())}` : time;
    }
    const newYear = d.getDate() === 1 && d.getMonth() === 0;
    if (newYear)
      return short
        ? `${monthDay}, ${d.getFullYear()}`
        : String(d.getFullYear());
    if (d.getDate() !== 1 || short) return monthDay;
    return month;
  };
}
const HOUR_MS = 60 * 60 * 1000;
/** Widest a bar gets when the chart has a single category. */
const SINGLE_BAR_MAX_WIDTH = 80;

/** Number of present (non-null) values in a series. */
function countValues(values: readonly ChartValue[] | undefined): number {
  return values ? values.filter((v) => v !== null && v !== "").length : 0;
}

/** Time axis bounds around a single x value, padded by the data grain. */
function singleDateRange(
  timestamp: number,
  dateOnly: boolean,
): { min: number; max: number } {
  const pad = dateOnly ? DAY_MS : HOUR_MS;
  return { min: timestamp - pad, max: timestamp + pad };
}

/**
 * Series `label` that prints each mark's value, formatted like the value axis.
 * Stacked bars put it inside the segment, and a zero or missing segment has
 * no label: its "0" was drawn on the category labels and above the stack.
 */
function valueLabel(
  ctx: OptionBuilderContext,
  field: string,
  position: "top" | "right" | "inside",
): Record<string, unknown> | undefined {
  if (!ctx.showValues) return undefined;
  const ui = ctx.ui ?? FALLBACK_UI_TOKENS;
  const format = valueLabelFormat(ctx);
  return {
    show: true,
    position,
    color: position === "inside" ? undefined : ui.axisLabel,
    formatter: (params: { value: unknown }) => {
      const value = toMeasureValue(params.value);
      if (position === "inside" && (value === "" || Number(value) === 0)) {
        return "";
      }
      return value !== "" ? format(value, field) : String(value);
    },
  };
}

/**
 * Series `labelLayout` for value labels: a label that would overlap another
 * is hidden, so dense, grouped and stacked bars stay readable.
 */
function valueLabelLayout(
  ctx: OptionBuilderContext,
  shown: boolean,
): Record<string, unknown> {
  return ctx.showValues && shown ? { labelLayout: { hideOverlap: true } } : {};
}

/**
 * Bar data where a negative value's label sits at its far end (`below`), not
 * on the zero line where it lands on the neighbouring bar's label. Stacked
 * labels sit inside their segment and need no change.
 */
function withSignedLabels(
  ctx: OptionBuilderContext,
  data: ChartValue[],
  below: "bottom" | "left",
): ChartValue[] {
  if (!ctx.showValues) return data;
  return data.map((value) =>
    toFiniteNumber(value) !== null && (toFiniteNumber(value) as number) < 0
      ? ({ value, label: { position: below } } as unknown as ChartValue)
      : value,
  );
}

/**
 * Fewer ticks on a narrow horizontal value axis, from the width of the widest
 * formatted value, so full-number labels ("$2,000,000") are not left with one
 * tick by hideOverlap. Wide enough charts keep ECharts' default.
 */
function valueSplitNumber(ctx: OptionBuilderContext): Record<string, unknown> {
  if (!ctx.chartWidth) return {};
  const format = ctx.axisValueFormatter ?? ctx.valueFormatter;
  let widest = 0;
  for (const field of ctx.yFields) {
    for (const value of chartValues(ctx)[field] ?? []) {
      if (value === null || value === "") continue;
      const text = format ? format(value, field) : String(value);
      widest = Math.max(widest, text.length);
    }
  }
  const plot = ctx.chartWidth - categoryYLabelWidth(ctx) - 32;
  const fit = Math.floor(plot / (widest * VALUE_LABEL_CHAR_WIDTH + 16));
  return fit < 5 ? { splitNumber: Math.max(2, fit) } : {};
}

/** Approximate width of one character of a value label, in px. */
const VALUE_LABEL_CHAR_WIDTH = 7;

/**
 * Formatter of `showValues` labels. Without one, numbers are grouped but not
 * rounded: labels read "4,200,000,000,000" and "0.00000012", and 1.2345 stays
 * 1.2345.
 */
function valueLabelFormat(
  ctx: OptionBuilderContext,
): NonNullable<OptionBuilderContext["valueFormatter"]> {
  return (
    ctx.valueLabelFormatter ??
    ctx.axisValueFormatter ??
    ctx.valueFormatter ??
    formatExactNumber
  );
}

/**
 * Width the widest value label of the unstacked bars needs, so the label of
 * the longest horizontal bar does not run off the canvas (`containLabel` does
 * not count series labels).
 */
function valueLabelWidth(ctx: OptionBuilderContext): number {
  if (!ctx.showValues) return 0;
  const format = valueLabelFormat(ctx);
  let chars = 0;
  for (const field of ctx.yFields) {
    for (const value of chartValues(ctx)[field] ?? []) {
      if (value === null || value === "") continue;
      const text = format(value, field);
      chars = Math.max(chars, text.length);
    }
  }
  return chars * VALUE_LABEL_CHAR_WIDTH + 8;
}

/** Height (or width, on horizontal bars) of the zoom slider, in px. */
const ZOOM_SLIDER_SIZE = 18;

/**
 * Zoom components for the category or time axis: wheel and drag inside the
 * plot, plus a slider along the bottom (or the right edge of horizontal bars).
 */
function zoomComponents(axis: "x" | "y"): Record<string, unknown>[] {
  const axisIndex = axis === "x" ? { xAxisIndex: 0 } : { yAxisIndex: 0 };
  const slider =
    axis === "x"
      ? { bottom: 4, height: ZOOM_SLIDER_SIZE }
      : { right: 4, width: ZOOM_SLIDER_SIZE, orient: "vertical" };
  return [
    { type: "inside", ...axisIndex },
    { type: "slider", ...axisIndex, ...slider },
  ];
}

/**
 * With `defaults="v3"`, where a reference line's label sits. Every label used
 * to sit above its line, so lines close together printed their labels on top
 * of each other. The highest line keeps its label above it, the lowest goes
 * below, and the lines between alternate the two.
 */
function referenceLabelPosition(
  lines: ChartReferenceLine[],
  line: ChartReferenceLine,
): "insideEndTop" | "insideEndBottom" {
  if (lines.length < 2) return "insideEndTop";
  const rank = [...lines].sort((a, b) => b.value - a.value).indexOf(line);
  return rank === lines.length - 1 || rank % 2 === 1
    ? "insideEndBottom"
    : "insideEndTop";
}

/**
 * Reference lines as an ECharts `markLine` on the first series, at values of
 * the value axis (`yAxis`, or `xAxis` on horizontal bars).
 */
function referenceMarkLine(
  ctx: OptionBuilderContext,
  valueAxis: "xAxis" | "yAxis",
): Record<string, unknown> | undefined {
  const lines = ctx.referenceLines?.filter((l) => Number.isFinite(l.value));
  if (!lines?.length) return undefined;
  const ui = ctx.ui ?? FALLBACK_UI_TOKENS;
  const field = ctx.yFields[0] ?? "";
  // The axis format, so an unlabelled line reads like the ticks ("30M"), not
  // like the full-value tooltip ("30,000,000").
  const format = ctx.axisValueFormatter ?? ctx.valueFormatter;
  return {
    silent: true,
    symbol: "none",
    lineStyle: { color: ui.axisTitle, type: "dashed", width: 1 },
    label: { color: ui.axisTitle, position: "insideEndTop" },
    data: lines.map((line) => ({
      [valueAxis]: line.value,
      label: {
        ...(ctx.v3 ? { position: referenceLabelPosition(lines, line) } : {}),
        formatter:
          line.label ??
          (format ? format(line.value, field) : String(line.value)),
      },
    })),
  };
}

/** Share of the value range left between a reference line and the plot edge. */
const REFERENCE_LINE_HEADROOM = 0.08;

/** The largest "nice" number (see NICE_STEPS) <= `value`, for a positive value. */
function niceFloor(value: number): number {
  if (!(value > 0)) return 0;
  const magnitude = 10 ** Math.floor(Math.log10(value));
  const step = [...NICE_STEPS]
    .reverse()
    .find((m) => m * magnitude <= value * (1 + 1e-9));
  return (step ?? 1) * magnitude;
}

/** A value-axis max rounded up to a nice number, so the axis ends on a round tick. */
function niceMax(value: number): number {
  return value > 0 ? niceCeil(value) : value < 0 ? -niceFloor(-value) : 0;
}

/** A value-axis min rounded down to a nice number, so a line near the edge stays inside. */
function niceMin(value: number): number {
  return value > 0 ? niceFloor(value) : value < 0 ? -niceCeil(-value) : 0;
}

/**
 * Value-axis `min`/`max` that keep every reference line inside the plot. A
 * function returning `undefined` leaves the bound to ECharts, so the axis only
 * changes when a line lies outside what the data (and zero, unless the axis
 * fits the data) would span.
 */
function referenceAxisRange(
  ctx: OptionBuilderContext,
  includeZero: boolean,
): Record<string, unknown> {
  const values = (ctx.referenceLines ?? [])
    .map((l) => l.value)
    .filter(Number.isFinite);
  if (!values.length) return {};
  const hi = Math.max(...values);
  const lo = Math.min(...values);
  const bounds = ({ min, max }: { min: number; max: number }) => ({
    lower: includeZero ? Math.min(min, 0) : min,
    upper: includeZero ? Math.max(max, 0) : max,
  });
  const pad = (a: number, b: number) =>
    Math.abs(b - a) * REFERENCE_LINE_HEADROOM || 1;
  return {
    max: (extent: { min: number; max: number }) => {
      const { lower, upper } = bounds(extent);
      return hi > upper ? niceMax(hi + pad(lower, hi)) : undefined;
    },
    min: (extent: { min: number; max: number }) => {
      const { lower, upper } = bounds(extent);
      return lo < lower ? niceMin(lo - pad(lo, upper)) : undefined;
    },
  };
}

/** Corner radius of a bar's rounded end, in px. */
const BAR_RADIUS = 4;

/** The numeric value of a bar data item (a number or `{ value }`), or null. */
function barItemValue(item: unknown): number | null {
  const raw =
    item !== null && typeof item === "object" && "value" in item
      ? (item as { value: unknown }).value
      : item;
  return toFiniteNumber(raw);
}

/**
 * Rounds only the free end of each bar. Corner radius used to be set per
 * series, which rounded every segment of a stack (notches at each joint) and
 * rounded negative bars at the zero line, with a square far end. Now:
 *
 * - unstacked bars keep the series radius at the end away from zero; a
 *   negative value gets its own radius at its far end;
 * - in a stack, only the outermost segment of the positive side and of the
 *   negative side is rounded; the series radius is 0. Zero and missing
 *   values are never outermost, so a gap in the middle does not matter.
 *
 * Per-item radii are plain `itemStyle` on the data item, so selection
 * emphasis keeps them, and {@link mergeChartOptions} drops them when the
 * caller sets a series radius.
 */
function roundBarEnds(
  series: Record<string, unknown>[],
  horizontal: boolean,
): Record<string, unknown>[] {
  const r = BAR_RADIUS;
  const positive = horizontal ? [0, r, r, 0] : [r, r, 0, 0];
  const negative = horizontal ? [r, 0, 0, r] : [0, 0, r, r];
  const square = [0, 0, 0, 0];
  // The last series with a positive (and with a negative) value, per stack and
  // category.
  const outermost = new Map<string, unknown>();
  for (const s of series) {
    if (s.type !== "bar" || !s.stack || !Array.isArray(s.data)) continue;
    s.data.forEach((item, i) => {
      const n = barItemValue(item);
      if (n) outermost.set(`${s.stack}|${i}|${n > 0 ? "+" : "-"}`, s);
    });
  }
  return series.map((s) => {
    if (s.type !== "bar" || !Array.isArray(s.data)) return s;
    const stacked = Boolean(s.stack);
    const data = s.data.map((item, i) => {
      const n = barItemValue(item);
      if (!n) return item;
      const isOuter =
        outermost.get(`${s.stack}|${i}|${n > 0 ? "+" : "-"}`) === s;
      const radius = stacked
        ? isOuter
          ? n > 0
            ? positive
            : negative
          : undefined
        : n < 0
          ? negative
          : undefined;
      if (!radius) return item;
      const own: Record<string, unknown> =
        item !== null && typeof item === "object"
          ? (item as Record<string, unknown>)
          : { value: item };
      return {
        ...own,
        itemStyle: {
          ...(own.itemStyle as Record<string, unknown> | undefined),
          borderRadius: radius,
        },
      };
    });
    return {
      ...s,
      data,
      itemStyle: {
        ...(s.itemStyle as Record<string, unknown> | undefined),
        borderRadius: stacked ? square : positive,
      },
    };
  });
}

/** Adds the reference lines to the first series of `series`. */
function withReferenceLines(
  series: Record<string, unknown>[],
  ctx: OptionBuilderContext,
  valueAxis: "xAxis" | "yAxis",
): Record<string, unknown>[] {
  const markLine = referenceMarkLine(ctx, valueAxis);
  if (!markLine || series.length === 0) return series;
  return [{ ...series[0], markLine }, ...series.slice(1)];
}

/**
 * Axis name settings. Today: the field name at the end of the axis. With
 * `defaults="v3"` the card title carries the axis meaning, so names are left
 * off, except on scatter charts (two measures), where they are centred below
 * and beside the axis.
 */
function axisName(
  ctx: OptionBuilderContext,
  isScatter: boolean,
  axis: "x" | "y",
  field: string | undefined,
): Record<string, unknown> {
  if (!field) return {};
  if (!ctx.v3) return { name: formatLabel(field) };
  if (!isScatter) return {};
  return {
    name: formatLabel(field),
    nameLocation: "middle",
    nameGap: axis === "x" ? 28 : scatterYNameGap(ctx, field),
    // A long name is cut to the plot height, not run past it.
    ...(axis === "y" && ctx.chartHeight
      ? {
          nameTruncate: {
            maxWidth: Math.max(60, Math.round(ctx.chartHeight * 0.6)),
            ellipsis: "...",
          },
        }
      : {}),
  };
}

/** Width of a tick label of a value axis, in px (chars times 7, plus margin). */
const TICK_CHAR_WIDTH = 7;
/** Left margin of a scatter plot that carries a y axis name, in px. */
const SCATTER_Y_NAME_MARGIN = 28;

/**
 * Gap between the y axis and its name: the widest tick label plus a margin,
 * so the name clears the ticks ("Churn" used to land on "40").
 */
function scatterYNameGap(ctx: OptionBuilderContext, field: string): number {
  const format = ctx.axisValueFormatter ?? ctx.valueFormatter;
  const values = (chartValues(ctx)[field] ?? [])
    .map((v) => toFiniteNumber(v))
    .filter((v): v is number => v !== null);
  const widest = Math.max(
    1,
    ...values.map((v) =>
      format
        ? format(v, field).length
        : String(Math.round(v * 100) / 100).length,
    ),
  );
  return widest * TICK_CHAR_WIDTH + 16;
}

export function buildCartesianOption(
  ctx: CartesianContext,
): Record<string, unknown> {
  const ui = ctx.ui ?? FALLBACK_UI_TOKENS;
  const {
    chartType,
    isTimeSeries,
    stacked,
    smooth,
    showSymbol,
    symbolSize,
    interactive,
  } = ctx;
  const isValueX = ctx.isValueX === true;
  const hasMultipleSeries = ctx.yFields.length > 1;
  const isScatter = chartType === "scatter";
  // A single-measure scatter names its y axis.
  const yNamed = ctx.yFields.length === 1;
  // Fields drawn against a second value axis on the right.
  const rightFields = isScatter
    ? []
    : ctx.yFields.filter((f) => ctx.seriesConfig?.[f]?.axis === "right");
  const leftFields = ctx.yFields.filter((f) => !rightFields.includes(f));
  // A right value axis puts its lowest tick where the x axis name sits
  // ("0Q"): the name goes centred below the axis instead.
  const xNameBelowForRightAxis =
    rightFields.length > 0 && !ctx.v3 && !!ctx.xField;
  // A scatter over dates plots them on a time axis, not as epoch numbers.
  const isTimeScatter = isScatter && isTimeSeries;
  // Bars over dates use a category axis of formatted dates: on a time axis
  // the first and last bars stick out of the plot, the first tick labels
  // collide ("2026" over "2") and the last label is dropped.
  const isTimeBar = chartType === "bar" && isTimeSeries;
  const isTimeAxis = isTimeSeries && !isTimeBar && !isScatter;
  // Zoom runs along the category or time axis; scatter has none.
  const zoom = ctx.zoom === true && !isScatter;
  const dateLabel = (value: string | number) =>
    formatTimeLabel(Number(value), ctx.xDateOnly === true);
  const leftAxis = {
    type: "value",
    // Scatter axes fit the data instead of starting at 0.
    ...(isScatter ? { scale: true } : {}),
    ...axisName(
      ctx,
      isScatter,
      "y",
      ctx.yFields.length === 1 ? ctx.yFields[0] : undefined,
    ),
    ...mergeAxisLabel(ui, valueAxisLabel(ctx, leftFields[0])),
    ...referenceAxisRange(ctx, !isScatter),
  };

  return {
    ...buildBaseOption(ctx),
    tooltip: {
      ...tooltipTokens(ui),
      trigger: isScatter ? "item" : "axis",
      // Scatter: both measures, named, not just y.
      ...(isScatter ? { formatter: scatterTooltip(ctx, isTimeScatter) } : {}),
      // Stacked bars and areas: every series and the total, top band first.
      ...(stacked &&
      hasMultipleSeries &&
      (chartType === "bar" || chartType === "area")
        ? {
            formatter: stackedTooltip(
              ctx,
              true,
              new Set(
                ctx.yFields.filter((f) => {
                  const own = ctx.seriesConfig?.[f]?.type ?? chartType;
                  return own === "bar" || own === "area";
                }),
              ),
            ),
          }
        : {}),
    },
    legend:
      ctx.showLegend && hasMultipleSeries
        ? zoom
          ? { bottom: ZOOM_SLIDER_SIZE + 12, ...seriesLegend(ui, ctx) }
          : { top: "bottom", ...seriesLegend(ui, ctx) }
        : undefined,
    ...(zoom ? { dataZoom: zoomComponents("x") } : {}),
    grid: {
      left: ctx.v3 && isScatter && yNamed ? SCATTER_Y_NAME_MARGIN : "10%",
      right: "10%",
      // A title needs a fixed number of pixels, not a share of the height
      // (15% of 220 px left it on the top tick).
      top: ctx.title
        ? ctx.chartHeight
          ? Math.max(TITLE_BAND, Math.round(ctx.chartHeight * 0.15))
          : "15%"
        : "10%",
      // With zoom, room for the slider (and the legend above it).
      bottom: zoom
        ? (ctx.showLegend && hasMultipleSeries
            ? ZOOM_SLIDER_SIZE + 52
            : ZOOM_SLIDER_SIZE + 20) +
          (xNameBelowForRightAxis ? SCATTER_X_NAME_BAND : 0)
        : (ctx.v3 && isScatter && ctx.xField) || xNameBelowForRightAxis
          ? // The x axis name sits between the ticks and the legend row.
            (ctx.showLegend && hasMultipleSeries ? LEGEND_BAND : 0) +
            SCATTER_X_NAME_BAND
          : ctx.showLegend && hasMultipleSeries
            ? LEGEND_BAND
            : "15%",
      containLabel: true,
    },
    xAxis: {
      type: isTimeScatter
        ? "time"
        : isScatter || isValueX
          ? "value"
          : isTimeAxis
            ? "time"
            : "category",
      ...(isScatter && !isTimeScatter ? { scale: true } : {}),
      data: isScatter || isValueX || isTimeAxis ? undefined : ctx.xData,
      // Date-only data: the tooltip header shows the day, not midnight.
      // (Omit the key otherwise: an explicit `undefined` breaks ECharts.)
      // DATE values: no ticks between days. A single date gets a day of
      // padding each side (an hour for timestamps) instead of spanning two
      // days of hourly ticks.
      ...(isTimeAxis && ctx.xDateOnly ? { minInterval: DAY_MS } : {}),
      ...(isTimeAxis && ctx.xData.length === 1
        ? singleDateRange(Number(ctx.xData[0]), ctx.xDateOnly === true)
        : {}),
      ...(isTimeAxis && ctx.xDateOnly
        ? {
            axisPointer: {
              label: {
                formatter: (params: { value: number }) =>
                  formatLocalDate(params.value),
              },
            },
          }
        : {}),
      ...(isTimeBar
        ? {
            axisPointer: {
              label: {
                formatter: (params: { value: string | number }) =>
                  dateLabel(params.value),
              },
            },
          }
        : {}),
      ...axisName(ctx, isScatter, "x", ctx.xField),
      ...(xNameBelowForRightAxis
        ? {
            nameLocation: "middle",
            // Below the labels: 45 degree labels are about 72 px tall.
            nameGap:
              !isTimeAxis &&
              !isTimeScatter &&
              !isScatter &&
              !isValueX &&
              (isTimeBar
                ? dateBarXAxisLabel(ctx, ctx.xData.length)
                : categoryXAxisLabel(ctx, ctx.xData.length, 10)
              ).rotate === 45
                ? X_NAME_GAP_ROTATED
                : X_NAME_GAP,
          }
        : {}),
      ...mergeAxisLabel(
        ui,
        isTimeAxis || isTimeScatter
          ? // Bold month or year labels printed over the day labels next to
            // them; ECharts drops the label that would overlap.
            {
              show: true,
              hideOverlap: true,
              formatter: timeAxisLabelFormatter(ctx.xData),
            }
          : isScatter || isValueX
            ? {
                show: true,
                hideOverlap: true,
                ...(isScatter && !isTimeScatter ? scatterXTickFormat() : {}),
              }
            : isTimeBar
              ? {
                  ...dateBarXAxisLabel(ctx, ctx.xData.length),
                  formatter: dateLabel,
                }
              : categoryXAxisLabel(ctx, ctx.xData.length, 10),
      ),
    },
    yAxis: rightFields.length
      ? [
          leftAxis,
          {
            type: "value",
            position: "right",
            // One set of grid lines: the left axis draws them.
            ...mergeAxisLabel(ui, valueAxisLabel(ctx, rightFields[0])),
            splitLine: { show: false },
          },
        ]
      : leftAxis,
    series: withReferenceLines(
      roundBarEnds(cartesianSeries(), false),
      ctx,
      "yAxis",
    ),
  };

  /**
   * Ticks of a scatter x axis, compact like the y axis ("2M", not
   * "2,000,000"). Only once the values reach 10,000, so years and small
   * numbers keep their digits.
   */
  function scatterXTickFormat(): Record<string, unknown> {
    const largest = Math.max(
      0,
      ...ctx.xData.map((x) => Math.abs(toFiniteNumber(x) ?? 0)),
    );
    return largest >= SCATTER_COMPACT_X_MIN && ctx.axisValueFormatter
      ? valueAxisLabel(ctx, ctx.xField)
      : {};
  }

  function cartesianSeries(): Record<string, unknown>[] {
    return ctx.yFields.map((key, idx) => {
      const config = isScatter ? undefined : ctx.seriesConfig?.[key];
      // A series may be drawn as another type than the chart (combo charts).
      const own = config?.type ?? chartType;
      const ownLineLike = own === "line" || own === "area";
      return {
        name: formatLabel(key),
        type: own === "area" ? "line" : own,
        ...(config?.axis === "right" ? { yAxisIndex: 1 } : {}),
        data: isScatter
          ? scatterPoints(ctx.xData, chartValues(ctx)[key])
          : isValueX
            ? ctx.xData.map((x, i) => [x, chartValues(ctx)[key][i]])
            : isTimeAxis
              ? createTimeSeriesData(ctx.xData, chartValues(ctx)[key])
              : own === "bar" && !stacked
                ? withSignedLabels(ctx, chartValues(ctx)[key], "bottom")
                : chartValues(ctx)[key],
        smooth: ownLineLike ? smooth : undefined,
        connectNulls: ownLineLike && ctx.connectNulls ? true : undefined,
        // A series with one point has no line to draw: show its symbol.
        showSymbol: ownLineLike
          ? showSymbol || countValues(chartValues(ctx)[key]) <= 1
          : undefined,
        // A single bar would fill most of the plot.
        ...(own === "bar" && ctx.xData.length === 1
          ? { barMaxWidth: SINGLE_BAR_MAX_WIDTH }
          : {}),
        symbol: isScatter ? "circle" : undefined,

        // Symbol size applies to line/area as well as scatter, so an interactive
        // line can present a clickable point, not just a hairline.
        // A scatter point under 2 px is invisible (0 drew nothing).
        symbolSize: isScatter
          ? Math.max(MIN_SCATTER_SYMBOL, symbolSize)
          : ownLineLike
            ? symbolSize
            : undefined,
        // Fire click events along the whole line stroke, not only on symbols,
        // when the chart is interactive. No effect on non-line series.
        triggerLineEvent: ownLineLike && interactive ? true : undefined,
        // Unstacked overlapping fills blend into a third color; keep them
        // faint so the lines carry the series.
        areaStyle:
          own === "area"
            ? { opacity: stacked || !hasMultipleSeries ? 0.3 : 0.12 }
            : undefined,
        label:
          own === "bar" || isScatter
            ? valueLabel(ctx, key, own === "bar" && stacked ? "inside" : "top")
            : undefined,
        ...valueLabelLayout(ctx, own === "bar" || isScatter),
        // Series stack with others of the same type on the same axis.
        stack:
          stacked && (own === "area" || own === "bar")
            ? ctx.seriesConfig
              ? `${own}-${config?.axis ?? "left"}`
              : "total"
            : undefined,
        itemStyle:
          own === "bar"
            ? { borderRadius: [4, 4, 0, 0] }
            : isScatter
              ? // Overlapping points stay visible: opacity falls with the count.
                { opacity: scatterOpacity(ctx.xData.length) }
              : undefined,
        color: ctx.colors[idx % ctx.colors.length],
        tooltip: ctx.valueFormatter
          ? {
              valueFormatter: tooltipValueFormatter(ctx.valueFormatter, key),
            }
          : undefined,
      };
    });
  }
}

// ============================================================================
// Custom Options Merge
// ============================================================================

/** Adds stable identities so replaceMerge can update existing ECharts components. */
export function identifyChartComponents(
  option: Record<string, unknown>,
): Record<string, unknown> {
  const identified = { ...option };
  for (const key of ["series", "xAxis", "yAxis"]) {
    const component = option[key];
    const identify = (item: unknown, index: number) => {
      if (!isPlainObject(item)) return item;
      const name =
        key === "series" && typeof item.name === "string" ? item.name : "";
      return { ...item, id: item.id ?? `appkit-${key}-${index}-${name}` };
    };
    if (Array.isArray(component)) identified[key] = component.map(identify);
    else if (component !== undefined) identified[key] = identify(component, 0);
  }
  return identified;
}

/** Custom ECharts options: an object or a function of the built option. */
export type ChartOptionsInput =
  | Record<string, unknown>
  | ((built: Record<string, unknown>) => Record<string, unknown>);

/** Option keys whose arrays hold one component per entry, merged by index. */
const INDEXED_KEYS = new Set([
  "series",
  "xAxis",
  "yAxis",
  "grid",
  "dataZoom",
  "visualMap",
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function deepMerge(
  base: Record<string, unknown>,
  patch: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    const prev = base[key];
    if (INDEXED_KEYS.has(key)) {
      out[key] = mergeIndexed(prev, value);
    } else if (isPlainObject(prev) && isPlainObject(value)) {
      out[key] = deepMerge(prev, value);
    } else {
      out[key] = value;
    }
  }
  return out;
}

/**
 * Merges a component list (`series`, axes, grids) entry by entry, so a patch
 * for the first series or axis keeps the built data, type and styling.
 */
function mergeIndexed(prev: unknown, value: unknown): unknown {
  const prevList = Array.isArray(prev)
    ? prev
    : prev === undefined
      ? []
      : [prev];
  if (isPlainObject(value)) {
    if (Array.isArray(prev)) {
      return prev.map((item) =>
        isPlainObject(item) ? deepMerge(item, value) : value,
      );
    }
    return isPlainObject(prev) ? deepMerge(prev, value) : value;
  }
  if (!Array.isArray(value)) return value;
  // An explicit empty list replaces the built one (no entries to merge into).
  if (value.length === 0) return [];
  const length = Math.max(prevList.length, value.length);
  const merged: unknown[] = [];
  for (let i = 0; i < length; i++) {
    const a = prevList[i];
    const b = value[i];
    if (b === undefined) merged.push(a);
    else if (isPlainObject(a) && isPlainObject(b)) merged.push(deepMerge(a, b));
    else merged.push(b);
  }
  // A single built axis stays an object when one patch entry targets it.
  return !Array.isArray(prev) && merged.length === 1 ? merged[0] : merged;
}

/**
 * Applies custom `options` to a built ECharts option. Objects are shallow-merged
 * by default and deep-merged in v3 (series and axes by index); a function
 * receives the built option and returns the next one.
 */
export function mergeChartOptions(
  built: Record<string, unknown>,
  custom: ChartOptionsInput | undefined,
  v3 = false,
): Record<string, unknown> {
  if (!custom) return built;
  if (typeof custom === "function") return squareClippedBars(custom(built));
  if (!v3) return { ...built, ...custom };
  return squareClippedBars(
    dropOverriddenItemRadius(deepMerge(built, custom), custom),
  );
}

/** The first value axis of an option's `xAxis` or `yAxis`, if it has a type of value. */
function valueAxisOf(axis: unknown): Record<string, unknown> | undefined {
  const list = Array.isArray(axis) ? axis : [axis];
  return list.find((a) => isPlainObject(a) && a.type === "value") as
    | Record<string, unknown>
    | undefined;
}

/**
 * A bar cut off by a fixed axis `max` (or `min`) used to keep its rounded end
 * at the clip edge, so 64, 76 and 88 under max 60 all looked like complete bars
 * of 60. The end of a bar (or a stack segment) past a fixed bound is made
 * square, which reads as "continues".
 */
function squareClippedBars(
  option: Record<string, unknown>,
): Record<string, unknown> {
  if (!Array.isArray(option.series)) return option;
  const horizontal = isPlainObject(option.yAxis)
    ? option.yAxis.type === "category"
    : false;
  const axis = valueAxisOf(horizontal ? option.xAxis : option.yAxis);
  const max = toFiniteNumber(axis?.max);
  const min = toFiniteNumber(axis?.min);
  if (max === null && min === null) return option;
  // Running end of the positive and the negative side per stack and category.
  const ends = new Map<string, number>();
  let changed = false;
  const series = option.series.map((s) => {
    if (!isPlainObject(s) || s.type !== "bar" || !Array.isArray(s.data))
      return s;
    const data = s.data.map((item, i) => {
      const n = barItemValue(item);
      if (!n) return item;
      const key = s.stack ? `${s.stack}|${i}|${n > 0 ? "+" : "-"}` : null;
      const end = (key ? (ends.get(key) ?? 0) : 0) + n;
      if (key) ends.set(key, end);
      const clipped =
        (max !== null && end > max && n > 0) ||
        (min !== null && end < min && n < 0);
      if (!clipped) return item;
      changed = true;
      const own: Record<string, unknown> = isPlainObject(item)
        ? item
        : { value: item };
      return {
        ...own,
        itemStyle: {
          ...(own.itemStyle as Record<string, unknown> | undefined),
          borderRadius: [0, 0, 0, 0],
        },
      };
    });
    return { ...s, data };
  });
  return changed ? { ...option, series } : option;
}

/**
 * A caller's `series[i].itemStyle.borderRadius` wins over the radii the bar
 * builders set on single data items (data-item style beats series style in
 * ECharts), so those item radii are removed from the series it targets.
 */
function dropOverriddenItemRadius(
  merged: Record<string, unknown>,
  custom: Record<string, unknown>,
): Record<string, unknown> {
  const patch = custom.series;
  if (!Array.isArray(merged.series) || patch === undefined) return merged;
  const patches = Array.isArray(patch) ? patch : [patch];
  const sets = (p: unknown) =>
    isPlainObject(p) &&
    isPlainObject(p.itemStyle) &&
    p.itemStyle.borderRadius !== undefined;
  const series = merged.series.map((s, i) => {
    const own = Array.isArray(patch) ? patches[i] : patch;
    if (!sets(own) || !isPlainObject(s) || !Array.isArray(s.data)) return s;
    return {
      ...s,
      data: s.data.map((item) => {
        if (!isPlainObject(item) || !isPlainObject(item.itemStyle)) return item;
        const { borderRadius: _drop, ...rest } = item.itemStyle;
        return { ...item, itemStyle: rest };
      }),
    };
  });
  return { ...merged, series };
}

// ============================================================================
// Selection Emphasis (declarative cross-filter highlighting)
// ============================================================================

// Selection opacity stays local because it is not a theme token.
const DIMMED_OPACITY = 0.3;

/** Opacity applied to selected (emphasized) data elements. */
const SELECTED_OPACITY = 1;

/** Options controlling {@link applySelectionEmphasis}. */
interface SelectionEmphasisOptions {
  /** Opacity for dimmed (non-selected) elements. @default 0.3 */
  dimmedOpacity?: number;
  /** Opacity for emphasized (selected) elements. @default 1 */
  selectedOpacity?: number;
}

/**
 * Returns selected category names, or `null` when empty.
 */
function toSelectionSet(
  selected: string | string[] | undefined,
): Set<string> | null {
  if (selected == null) return null;
  const names = Array.isArray(selected) ? selected : [selected];
  const set = new Set(
    names.map((name) => String(name)).filter((name) => name !== ""),
  );
  return set.size > 0 ? set : null;
}

/**
 * Finds category-axis labels used to map bar positions to names.
 * Built-in chart options expose at most one category axis.
 * Horizontal and vertical bars put that category on different axes.
 */
function categoryNamesFromAxes(
  option: Record<string, unknown>,
): (string | number)[] | null {
  for (const axisKey of ["xAxis", "yAxis"] as const) {
    const axis = option[axisKey];
    if (axis !== null && typeof axis === "object" && !Array.isArray(axis)) {
      const a = axis as Record<string, unknown>;
      if (a.type === "category" && Array.isArray(a.data)) {
        return a.data as (string | number)[];
      }
    }
  }
  return null;
}

/**
 * Returns a copy of a single data item with its `itemStyle.opacity` set.
 * Object data items (e.g. pie `{ name, value }`) are spread and their existing
 * `itemStyle` preserved; primitive data items (e.g. raw bar values) are wrapped
 * into `{ value, itemStyle }`.
 * per-datum `itemStyle` merges over the series-level `itemStyle` in ECharts, so
 * styling such as bar `borderRadius` is retained.
 */
function withDatumOpacity(datum: unknown, opacity: number): unknown {
  if (datum !== null && typeof datum === "object" && !Array.isArray(datum)) {
    const d = datum as Record<string, unknown>;
    const prev =
      d.itemStyle !== null &&
      typeof d.itemStyle === "object" &&
      !Array.isArray(d.itemStyle)
        ? (d.itemStyle as Record<string, unknown>)
        : {};
    return { ...d, itemStyle: { ...prev, opacity } };
  }
  return { value: datum as number | string, itemStyle: { opacity } };
}

/**
 * Applies opacity to pie/bar categories.
 */
function emphasizeSeries(
  series: unknown,
  selected: Set<string>,
  dimmedOpacity: number,
  selectedOpacity: number,
  categoryNames: (string | number)[] | null,
): unknown {
  if (series === null || typeof series !== "object" || Array.isArray(series)) {
    return series;
  }
  const s = series as Record<string, unknown>;
  if (!Array.isArray(s.data)) return series;

  let nameAt: (datum: unknown, index: number) => string | undefined;
  if (s.type === "pie") {
    nameAt = (datum) =>
      datum !== null && typeof datum === "object" && "name" in datum
        ? String((datum as Record<string, unknown>).name)
        : undefined;
  } else if (s.type === "bar") {
    // Bar data items are raw values; the category name lives on the category axis.
    if (!categoryNames) return series;
    nameAt = (_datum, index) =>
      categoryNames[index] !== undefined
        ? String(categoryNames[index])
        : undefined;
  } else {
    return series;
  }

  const data = (s.data as unknown[]).map((datum, index) => {
    const name = nameAt(datum, index);
    if (name === undefined) return datum;
    const opacity = selected.has(name) ? selectedOpacity : dimmedOpacity;
    const dimmed = withDatumOpacity(datum, opacity);
    // A pie label takes its slice's opacity, which left the dimmed slices'
    // labels as grey smudges: they stay opaque, only the slice dims.
    if (s.type !== "pie" || opacity === 1 || !isPlainObject(dimmed)) {
      return dimmed;
    }
    const d = dimmed;
    const label = isPlainObject(d.label) ? d.label : {};
    const labelLine = isPlainObject(d.labelLine) ? d.labelLine : {};
    const lineStyle = isPlainObject(labelLine.lineStyle)
      ? labelLine.lineStyle
      : {};
    return {
      ...d,
      label: { ...label, opacity: 1 },
      labelLine: { ...labelLine, lineStyle: { ...lineStyle, opacity: 1 } },
    };
  });

  return { ...s, data };
}

/** Whether any pie slice or bar category of the option is in `selected`. */
function selectionMatches(
  series: unknown[],
  selected: Set<string>,
  categoryNames: (string | number)[] | null,
): boolean {
  if (categoryNames?.some((name) => selected.has(String(name)))) {
    return series.some(
      (s) => isPlainObject(s) && s.type === "bar" && Array.isArray(s.data),
    );
  }
  return series.some(
    (s) =>
      isPlainObject(s) &&
      s.type === "pie" &&
      Array.isArray(s.data) &&
      s.data.some(
        (d) => isPlainObject(d) && "name" in d && selected.has(String(d.name)),
      ),
  );
}

/**
 * Adds the timestamp form of date selections ("2026-01-01"), so `selected`
 * matches bars whose category axis holds dates.
 */
function withDateForms(selected: Set<string>): Set<string> {
  const out = new Set(selected);
  for (const name of selected) {
    const timestamp = toChronologicalValue(name);
    if (timestamp !== null) {
      out.add(String(timestamp));
    }
  }
  return out;
}

/**
 * Pure, declarative selection-emphasis transform for a built ECharts `option`.
 *
 * Given one or more selected category names, returns a new `option` in which the
 * matching data element(s) render at full prominence while the rest are dimmed
 * via `itemStyle.opacity`. It is a **no-op** (returns the input unchanged) when
 * `selected` is `undefined` or empty.
 *
 * @typeParam T - The option object type (typically `Record<string, unknown>`).
 * @param option - The ECharts option produced by one of the `build*Option` helpers.
 * @param selected - The selected category name(s); `undefined`/empty means no emphasis.
 * @param opts - Optional opacity overrides. See {@link SelectionEmphasisOptions}.
 * @returns A new option with emphasis applied, or the original `option` when there is no selection.
 */
export function applySelectionEmphasis<T>(
  option: T,
  selected: string | string[] | undefined,
  opts: SelectionEmphasisOptions = {},
): T {
  const selectedSet = toSelectionSet(selected);
  if (!selectedSet) return option;

  if (option === null || typeof option !== "object" || Array.isArray(option)) {
    return option;
  }
  const opt = option as Record<string, unknown>;
  if (!Array.isArray(opt.series)) return option;

  const dimmedOpacity = opts.dimmedOpacity ?? DIMMED_OPACITY;
  const selectedOpacity = opts.selectedOpacity ?? SELECTED_OPACITY;
  const categoryNames = categoryNamesFromAxes(opt);
  const names = withDateForms(selectedSet);

  // A selection that matches nothing (e.g. after a filter removed the row)
  // leaves the chart as is instead of dimming every mark.
  if (!selectionMatches(opt.series as unknown[], names, categoryNames)) {
    return option;
  }

  const series = (opt.series as unknown[]).map((s) =>
    emphasizeSeries(s, names, dimmedOpacity, selectedOpacity, categoryNames),
  );

  return { ...opt, series } as T;
}
