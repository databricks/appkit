import type { Table } from "apache-arrow";

import { scatterPointIndices } from "./options";
import type { ChartClickDatum, ChartData, ChartValue } from "./types";
import { isArrowTable } from "./types";

/** What a click needs to know about the chart it landed on. */
export interface ClickContext {
  chartType: string;
  data: ChartData;
  xField: string;
  yFields: string[];
  xData: (string | number)[];
  yDataMap?: Record<string, ChartValue[]>;
  /** Source row of each x position (absent for pivoted long rows). */
  rowIndex?: number[];
  /** Heatmap: source row of each cell. */
  cellRowIndex?: number[];
  /** Series label of each y field, in order. */
  seriesLabels: string[];
  /** Radar with `metrics`: the entity row behind each series. */
  seriesRows?: Record<string, unknown>[];
}

interface RadarGeometry {
  width: number;
  height: number;
  /** ECharts `radar.center`, `["50%", "50%"]` by default. */
  center?: [string | number, string | number];
  /** ECharts `radar.startAngle` in degrees. @default 90 */
  startAngle?: number;
  clockwise?: boolean;
}

function parsePosition(value: string | number, size: number): number {
  if (typeof value === "number") return value;
  const trimmed = value.trim();
  return trimmed.endsWith("%")
    ? (Number.parseFloat(trimmed) / 100) * size
    : Number.parseFloat(trimmed);
}

/**
 * Index of the radar spoke nearest a click at (`x`, `y`) in chart pixels,
 * with ECharts' spoke layout: spoke `i` sits at `startAngle + i * 360 / count`
 * degrees, counter-clockwise unless `clockwise`.
 */
export function nearestRadarIndicator(
  x: number,
  y: number,
  count: number,
  geometry: RadarGeometry,
): number {
  if (count <= 0) return -1;
  const [cxRaw, cyRaw] = geometry.center ?? ["50%", "50%"];
  const cx = parsePosition(cxRaw, geometry.width);
  const cy = parsePosition(cyRaw, geometry.height);
  const clickAngle = Math.atan2(cy - y, x - cx);
  const start = ((geometry.startAngle ?? 90) * Math.PI) / 180;
  const sign = geometry.clockwise ? -1 : 1;
  let best = 0;
  let bestDiff = Number.POSITIVE_INFINITY;
  for (let i = 0; i < count; i++) {
    const angle = start + (sign * i * Math.PI * 2) / count;
    const diff = Math.abs(
      Math.atan2(Math.sin(clickAngle - angle), Math.cos(clickAngle - angle)),
    );
    if (diff < bestDiff) {
      bestDiff = diff;
      best = i;
    }
  }
  return best;
}

function sourceRow(
  data: ChartData,
  index: number | undefined,
): Record<string, unknown> | undefined {
  if (index === undefined || index < 0) return undefined;
  if (isArrowTable(data)) {
    const row = (data as Table).get(index);
    return row ? (row.toJSON() as Record<string, unknown>) : undefined;
  }
  return (data as Record<string, unknown>[])[index];
}

/** The x value as it is in the source row, as a string. */
function originalName(value: unknown): string | undefined {
  if (value === null || value === undefined) return undefined;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "bigint") return value.toString();
  return String(value);
}

/** ECharts names unnamed series with a NUL-containing placeholder. */
function cleanSeriesName(name: string | undefined): string | undefined {
  return name === undefined || name.includes("\u0000") ? undefined : name;
}

/**
 * Completes a click datum with the source row and the original x value as
 * `name`. On a time axis ECharts reports an empty name (bars, symbols) or the
 * epoch milliseconds (line strokes); scatter data indices count only the
 * plotted points; pie and heatmap series are unnamed; and a radar click names
 * the polygon, not the metric.
 */
export function resolveClickDatum(
  datum: ChartClickDatum,
  ctx: ClickContext,
  geometry?: RadarGeometry,
  pointer?: { x: number; y: number },
): ChartClickDatum {
  const raw = (datum.raw ?? {}) as Record<string, unknown>;
  const rawData = raw.data as Record<string, unknown> | undefined;
  const result: ChartClickDatum = {
    ...datum,
    seriesName: cleanSeriesName(datum.seriesName),
  };
  let position: number | undefined;

  switch (ctx.chartType) {
    case "pie":
    case "donut": {
      const index = rawData?.sourceIndex;
      position = typeof index === "number" ? index : undefined;
      break;
    }
    case "heatmap": {
      const rowIdx = ctx.cellRowIndex?.[datum.dataIndex];
      result.row = sourceRow(ctx.data, rowIdx);
      if (datum.x !== undefined) result.name = String(datum.x);
      result.seriesName = cleanSeriesName(datum.seriesName) ?? undefined;
      return result;
    }
    case "radar": {
      const seriesLabel = ctx.seriesLabels[datum.dataIndex];
      result.seriesName = seriesLabel;
      if (pointer && geometry) {
        const spoke = nearestRadarIndicator(
          pointer.x,
          pointer.y,
          ctx.xData.length,
          geometry,
        );
        position = spoke;
        const field = ctx.yFields[datum.dataIndex];
        const value = field ? ctx.yDataMap?.[field]?.[spoke] : undefined;
        result.value = value ?? null;
      } else {
        return result;
      }
      break;
    }
    case "scatter": {
      const field = ctx.yFields[datum.seriesIndex];
      const yData = field ? ctx.yDataMap?.[field] : undefined;
      position = yData
        ? scatterPointIndices(ctx.xData, yData)[datum.dataIndex]
        : undefined;
      break;
    }
    default:
      position = datum.dataIndex >= 0 ? datum.dataIndex : undefined;
  }

  if (position === undefined) return result;
  const rowIdx = ctx.rowIndex?.[position];
  const row = sourceRow(ctx.data, rowIdx);
  if (row) result.row = row;
  const xValue = row
    ? originalName(row[ctx.xField])
    : originalName(ctx.xData[position]);
  if (
    xValue !== undefined &&
    ctx.chartType !== "pie" &&
    ctx.chartType !== "donut"
  ) {
    result.name = xValue;
  }
  if (ctx.chartType === "radar" && ctx.xData[position] !== undefined) {
    result.name = String(ctx.xData[position]);
    const entityRow = ctx.seriesRows?.[datum.dataIndex];
    if (entityRow) result.row = entityRow;
  }
  if (ctx.chartType === "scatter") result.dataIndex = rowIdx ?? position;
  return result;
}
