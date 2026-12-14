import type { ChartClickDatum, ChartValue } from "./types";

// ============================================================================
// Chart Utility Functions
// ============================================================================

/**
 * Converts a value to a chart-compatible type.
 * Handles BigInt conversion (Arrow can return BigInt64Array values).
 * Handles Date objects by converting to timestamps.
 */
export function toChartValue(value: unknown): string | number {
  if (value === null || value === undefined) {
    return 0;
  }
  return toChartValueOrNull(value) ?? 0;
}

/** Like {@link toChartValue}, but keeps `null` and `undefined` as `null`. */
function toChartValueOrNull(value: unknown): ChartValue {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === "bigint") {
    return Number(value);
  }
  if (value instanceof Date) {
    return value.getTime();
  }
  if (typeof value === "string" || typeof value === "number") {
    return value;
  }
  return String(value);
}

/**
 * Converts an array of values to chart-compatible types.
 */
export function toChartArray(data: unknown[], keepNulls: boolean): ChartValue[];
export function toChartArray(data: unknown[]): (string | number)[];
export function toChartArray(data: unknown[], keepNulls = false): ChartValue[] {
  if (data.length === 0) return [];
  return data.map(keepNulls ? toChartValueOrNull : toChartValue);
}

export { formatLabel } from "@/js";

/**
 * Escapes HTML special characters to prevent XSS.
 * Required for ECharts function formatters: unlike string-template
 * formatters, their return values are injected as raw HTML into the
 * tooltip DOM.
 *
 * Only for HTML tooltip contexts; do NOT use on canvas-rendered
 * axis/series label formatters — canvas text is not HTML and would
 * display literal entities (e.g. "&amp;").
 */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Truncates a label to a maximum length with ellipsis.
 */
export function truncateLabel(value: string, maxLength = 15): string {
  return value.length > maxLength ? `${value.slice(0, maxLength)}...` : value;
}

/**
 * Creates time-series data pairs for ECharts.
 */
export function createTimeSeriesData(
  xData: (string | number)[],
  yData: (string | number)[],
): [string | number, string | number][];
export function createTimeSeriesData<T extends ChartValue>(
  xData: (string | number)[],
  yData: T[],
): [string | number, T][];
// TypeScript's Parameters/ReturnType use the last overload.
export function createTimeSeriesData(
  xData: (string | number)[],
  yData: (string | number)[],
): [string | number, string | number][];
export function createTimeSeriesData(
  xData: (string | number)[],
  yData: ChartValue[],
): [string | number, ChartValue][] {
  const len = xData.length;
  const result: [string | number, ChartValue][] = new Array(len);
  for (let i = 0; i < len; i++) {
    result[i] = [xData[i], yData[i]];
  }
  return result;
}

/**
 * Sorts numeric x-data in ascending order, reordering y-data to match.
 * Also coerces numeric string x-values to numbers.
 */
export function sortNumericAscending(
  xData: (string | number)[],
  yDataMap: Record<string, ChartValue[]>,
  yFields: string[],
): {
  xData: (string | number)[];
  yDataMap: Record<string, ChartValue[]>;
} {
  if (xData.length <= 1) {
    return { xData, yDataMap };
  }

  const indices = xData.map((_, i) => i);
  indices.sort((a, b) => Number(xData[a]) - Number(xData[b]));

  const sortedXData = indices.map((i) => Number(xData[i]));
  const sortedYDataMap: Record<string, ChartValue[]> = {};
  for (const key of yFields) {
    const original = yDataMap[key];
    sortedYDataMap[key] = indices.map((i) => original[i]);
  }

  return { xData: sortedXData, yDataMap: sortedYDataMap };
}

/**
 * Axis category labels for the chart being clicked, so index-addressed data
 * (heatmap) can be resolved back to the labels the user actually sees.
 */
interface DatumAxisContext {
  xLabels?: (string | number)[];
  yLabels?: (string | number)[];
}

interface ChartEventInstance {
  getOption(): unknown;
  convertToPixel(
    finder: { seriesIndex: number },
    value: (string | number)[],
  ): unknown;
}

interface ResolvedLinePoint {
  name: string;
  value: [string | number, string | number];
  dataIndex: number;
}

function resolveLineStrokePoint(
  params: Record<string, unknown>,
  axes: DatumAxisContext,
  instance?: ChartEventInstance,
): ResolvedLinePoint | null {
  if (
    params.seriesType !== "line" ||
    params.value !== undefined ||
    !instance ||
    typeof params.seriesIndex !== "number"
  ) {
    return null;
  }

  const event =
    params.event !== null && typeof params.event === "object"
      ? (params.event as Record<string, unknown>)
      : null;
  const clickX = event?.offsetX;
  if (typeof clickX !== "number") return null;

  try {
    const option = instance.getOption();
    if (option === null || typeof option !== "object") return null;

    const series = (option as Record<string, unknown>).series;
    if (!Array.isArray(series)) return null;

    const seriesOption = series[params.seriesIndex];
    if (
      seriesOption === null ||
      typeof seriesOption !== "object" ||
      Array.isArray(seriesOption)
    ) {
      return null;
    }

    const data = (seriesOption as Record<string, unknown>).data;
    if (!Array.isArray(data)) return null;

    let nearest: ResolvedLinePoint | null = null;
    let nearestDistance = Number.POSITIVE_INFINITY;

    for (let dataIndex = 0; dataIndex < data.length; dataIndex++) {
      const item = data[dataIndex];
      const itemRecord =
        item !== null && typeof item === "object" && !Array.isArray(item)
          ? (item as Record<string, unknown>)
          : null;
      const rawValue = itemRecord ? itemRecord.value : item;

      let x: string | number | undefined;
      let y: string | number | undefined;
      if (Array.isArray(rawValue)) {
        if (
          (typeof rawValue[0] === "string" ||
            typeof rawValue[0] === "number") &&
          (typeof rawValue[1] === "string" || typeof rawValue[1] === "number")
        ) {
          x = rawValue[0];
          y = rawValue[1];
        }
      } else if (
        (typeof rawValue === "string" || typeof rawValue === "number") &&
        axes.xLabels?.[dataIndex] !== undefined
      ) {
        x = axes.xLabels[dataIndex];
        y = rawValue;
      }
      if (x === undefined || y === undefined) continue;

      const pixel = instance.convertToPixel(
        { seriesIndex: params.seriesIndex },
        [x, y],
      );
      if (!Array.isArray(pixel) || typeof pixel[0] !== "number") continue;

      const distance = Math.abs(pixel[0] - clickX);
      if (distance < nearestDistance) {
        nearestDistance = distance;
        nearest = {
          name:
            typeof itemRecord?.name === "string" ? itemRecord.name : String(x),
          value: [x, y],
          dataIndex,
        };
      }
    }

    return nearest;
  } catch {
    return null;
  }
}

/**
 * Maps a raw ECharts click-event `params` object into a public
 * {@link ChartClickDatum}.
 *
 * @param params - The raw ECharts click-event payload (untyped at our boundary).
 * @param axes - Category labels used to resolve index-addressed heatmap data.
 * @param instance - The chart instance used to resolve series-level line clicks.
 * @returns A normalized, ECharts-free {@link ChartClickDatum}.
 */
export function mapToDatum(
  params: unknown,
  axes: DatumAxisContext = {},
  instance?: ChartEventInstance,
): ChartClickDatum {
  const p = (
    params !== null && typeof params === "object" ? params : {}
  ) as Record<string, unknown>;

  const isScalar = (v: unknown): v is number | string =>
    typeof v === "number" || typeof v === "string";

  const linePoint = resolveLineStrokePoint(p, axes, instance);
  const rawValue = linePoint?.value ?? p.value;
  const seriesType =
    typeof p.seriesType === "string" ? p.seriesType : undefined;

  let x: number | string | undefined;
  let y: number | string | undefined;
  let value: number | string | null;

  if (seriesType === "heatmap" && Array.isArray(rawValue)) {
    // `[xIndex, yIndex, value]`: report the cell value
    const labelAt = (
      labels: (string | number)[] | undefined,
      index: unknown,
    ): number | string | undefined => {
      if (!isScalar(index)) return undefined;
      if (typeof index === "number" && labels?.[index] !== undefined) {
        return labels[index];
      }
      return index;
    };
    x = labelAt(axes.xLabels, rawValue[0]);
    y = labelAt(axes.yLabels, rawValue[1]);
    value = isScalar(rawValue[2]) ? rawValue[2] : null;
  } else if (seriesType === "radar") {
    // A radar item holds one value per indicator;
    value = null;
  } else if (Array.isArray(rawValue)) {
    // `[x, y]` (time-series / scatter): split values so callers don't have to re-parse `raw`.
    if (isScalar(rawValue[0])) x = rawValue[0];
    if (isScalar(rawValue[1])) y = rawValue[1];
    value = y ?? null;
  } else {
    value = isScalar(rawValue) ? rawValue : null;
  }

  const name =
    typeof p.name === "string"
      ? p.name
      : (linePoint?.name ?? (x !== undefined ? String(x) : ""));

  const seriesName =
    typeof p.seriesName === "string" ? p.seriesName : undefined;

  const dataIndex =
    typeof p.dataIndex === "number"
      ? p.dataIndex
      : (linePoint?.dataIndex ?? -1);
  const seriesIndex = typeof p.seriesIndex === "number" ? p.seriesIndex : -1;

  return {
    name,
    value,
    x,
    y,
    seriesName,
    dataIndex,
    seriesIndex,
    raw: params,
  };
}

const DATE_STRING_PATTERN = /^\d{4}-\d{2}-\d{2}(?:$|[T\s])/;
const DATE_ONLY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
/** A timestamp with no zone, e.g. Spark's default `2026-01-01 10:00:00.123456`. */
const ZONELESS_TIMESTAMP_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?$/;

/** True when every value is a DATE string (`YYYY-MM-DD`, no time). */
export function isDateOnlyColumn(values: readonly unknown[]): boolean {
  let present = 0;
  for (const value of values) {
    if (value === null || value === undefined || value === "") continue;
    if (typeof value !== "string" || !DATE_ONLY_PATTERN.test(value)) {
      return false;
    }
    present++;
  }
  return present > 0;
}

/**
 * Formats a timestamp for a category-axis label: the date, plus `HH:mm` when
 * the data has a time of day.
 */
export function formatTimeLabel(timestamp: number, dateOnly: boolean): string {
  const day = formatLocalDate(timestamp);
  if (dateOnly) return day;
  const d = new Date(timestamp);
  if (d.getHours() === 0 && d.getMinutes() === 0 && d.getSeconds() === 0) {
    return day;
  }
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${day} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Formats a timestamp as a local calendar date, `YYYY-MM-DD`. */
export function formatLocalDate(timestamp: number): string {
  const d = new Date(timestamp);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * Converts a value to a number that can be compared chronologically, or null
 * when it is not a date. This is the single definition of "chartable date"
 * shared by field detection, value conversion and sorting: a shape-only check
 * would classify "2025-01-01 nonsense" as a date field and then fail to place
 * it on a time axis.
 */
export function toChronologicalValue(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }

  if (typeof value !== "string") return null;
  if (!DATE_STRING_PATTERN.test(value)) return null;

  // A DATE value has no time zone: it is the same calendar day for every
  // viewer. `Date.parse("2026-01-01")` reads it as UTC midnight, which is the
  // previous evening west of UTC, so build it as local midnight instead.
  const dateOnly = DATE_ONLY_PATTERN.exec(value);
  if (dateOnly) {
    const [, y, m, d] = dateOnly;
    const local = new Date(Number(y), Number(m) - 1, Number(d));
    return local.getMonth() === Number(m) - 1 ? local.getTime() : null;
  }

  // A timestamp with no zone is a wall-clock time, read the same way as a
  // DATE: in the viewer's zone, so DATE and DATE_TRUNC columns line up and the
  // value renders the same for every viewer. Only a value with `Z` or an
  // offset is an absolute instant.
  const zoneless = ZONELESS_TIMESTAMP_PATTERN.exec(value);
  if (zoneless) {
    const [, y, m, d, hh, mm, ss = "0", frac = "0"] = zoneless;
    const local = new Date(
      Number(y),
      Number(m) - 1,
      Number(d),
      Number(hh),
      Number(mm),
      Number(ss),
      Number(frac.slice(0, 3).padEnd(3, "0")),
    );
    return local.getMonth() === Number(m) - 1 ? local.getTime() : null;
  }

  // Spark JSON_ARRAY timestamps commonly use a space between the date and
  // time. Normalize that separator to the ISO form before parsing.
  const timestamp = Date.parse(value.replace(" ", "T"));
  return Number.isFinite(timestamp) ? timestamp : null;
}

/**
 * Sorts time-series data in ascending chronological order while preserving
 * the correlation between each x value and its y values. Non-date category
 * strings are intentionally left in their source order.
 */
export function sortTimeSeriesAscending(
  xData: (string | number)[],
  yDataMap: Record<string, (string | number)[]>,
  yFields: string[],
): {
  xData: (string | number)[];
  yDataMap: Record<string, (string | number)[]>;
};
export function sortTimeSeriesAscending<T extends ChartValue>(
  xData: (string | number)[],
  yDataMap: Record<string, T[]>,
  yFields: string[],
): {
  xData: (string | number)[];
  yDataMap: Record<string, T[]>;
};
// TypeScript's Parameters/ReturnType use the last overload.
export function sortTimeSeriesAscending(
  xData: (string | number)[],
  yDataMap: Record<string, (string | number)[]>,
  yFields: string[],
): {
  xData: (string | number)[];
  yDataMap: Record<string, (string | number)[]>;
};
export function sortTimeSeriesAscending(
  xData: (string | number)[],
  yDataMap: Record<string, ChartValue[]>,
  yFields: string[],
): {
  xData: (string | number)[];
  yDataMap: Record<string, ChartValue[]>;
} {
  if (xData.length <= 1) {
    return { xData, yDataMap };
  }

  const chronologicalValues = xData.map(toChronologicalValue);
  if (chronologicalValues.some((value) => value === null)) {
    return { xData, yDataMap };
  }

  const indices = xData.map((_, i) => i);
  indices.sort(
    (a, b) =>
      (chronologicalValues[a] as number) - (chronologicalValues[b] as number),
  );

  if (indices.every((originalIndex, index) => originalIndex === index)) {
    return { xData, yDataMap };
  }

  const sortedXData = indices.map((i) => xData[i]);
  const sortedYDataMap: Record<string, ChartValue[]> = {
    ...yDataMap,
  };
  for (const key of yFields) {
    const original = yDataMap[key];
    sortedYDataMap[key] = indices.map((i) => original[i]);
  }

  return { xData: sortedXData, yDataMap: sortedYDataMap };
}

const compactNumber = new Intl.NumberFormat(undefined, {
  notation: "compact",
  maximumFractionDigits: 1,
});
const fullNumber = new Intl.NumberFormat(undefined, {
  maximumFractionDigits: 2,
});
/** Three significant digits, for values between -1 and 1 ("0.012", "0.018"). */
const fullSmallNumber = new Intl.NumberFormat(undefined, {
  maximumSignificantDigits: 3,
});

function formatNumberWith(format: Intl.NumberFormat) {
  return (value: string | number): string => {
    const n = typeof value === "number" ? value : Number(value);
    return value !== "" && Number.isFinite(n)
      ? format.format(n)
      : String(value);
  };
}

const labelNumber = new Intl.NumberFormat(undefined, {
  notation: "compact",
  maximumSignificantDigits: 3,
});

/**
 * `defaults="v3"` value labels (`showValues`): compact with three significant
 * digits ("1.25M", "82.8K", "0.25"). Ticks round to one decimal, which made
 * 1,249,000 and 1,250,000 read "1.2M" and "1.3M" and 0.25 read "0.3".
 */
export const formatLabelNumber = formatNumberWith(labelNumber);

/** Two significant digits, for values between -1 and 1 ("0.012", "0.04"). */
const smallNumber = new Intl.NumberFormat(undefined, {
  maximumSignificantDigits: 2,
});

/**
 * `defaults="v3"` axis ticks: compact numbers ("18M", "2.5K"). A nonzero value
 * between -1 and 1 keeps two significant digits ("0.012") instead of rounding
 * to "0" at one decimal.
 */
export const formatCompactNumber = (value: string | number): string => {
  const n = typeof value === "number" ? value : Number(value);
  if (value !== "" && Number.isFinite(n) && n !== 0 && Math.abs(n) < 1) {
    return smallNumber.format(n);
  }
  return formatNumberWith(compactNumber)(value);
};

/** Grouped digits with the value's own precision ("1,234.5678"). */
const exactNumber = new Intl.NumberFormat(undefined, {
  maximumFractionDigits: 20,
});

/**
 * Groups the digits of a value without rounding it ("4,200,000,000,000",
 * "1.2345", "0.00000012"). For labels that must show the measure as it is.
 */
export const formatExactNumber = (value: string | number): string => {
  const n = typeof value === "number" ? value : Number(value);
  // 20 fraction digits show nothing of a value below 1e-20: use its own form.
  if (value !== "" && Number.isFinite(n) && n !== 0 && Math.abs(n) < 1e-20) {
    return String(n);
  }
  return formatNumberWith(exactNumber)(value);
};

/**
 * `defaults="v3"` tooltips: the full value with grouping ("15,234,567.89"),
 * two decimals. A nonzero
 * value between -1 and 1 keeps three significant digits, so 0.012 is not
 * "0.01".
 */
export const formatFullNumber = (value: string | number): string => {
  const n = typeof value === "number" ? value : Number(value);
  if (value !== "" && Number.isFinite(n) && n !== 0 && Math.abs(n) < 1) {
    return fullSmallNumber.format(n);
  }
  return formatNumberWith(fullNumber)(value);
};
