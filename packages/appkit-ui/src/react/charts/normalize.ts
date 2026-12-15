import type { Table } from "apache-arrow";

import { ArrowClient } from "@/js";
import { ARROW_TYPE_IDS, getTypeIdSets } from "@/js/arrow/lazy-arrow";

import { METADATA_DATE_PATTERNS, NAME_FIELD_PATTERNS } from "./constants";
import type {
  ChartData,
  ChartType,
  ChartValue,
  NormalizedChartData,
  NormalizedChartDataBase,
  Orientation,
  XAxisType,
} from "./types";
import { isArrowTable } from "./types";
import {
  isDateOnlyColumn,
  sortNumericAscending,
  sortTimeSeriesAscending,
  toChartArray,
  toChartValue,
  toChronologicalValue,
} from "./utils";

// ============================================================================
// Type Detection Helpers
// ============================================================================

/**
 * Checks if a value is a date string a time axis can plot.
 */
function isDateString(value: unknown): boolean {
  if (typeof value !== "string") return false;
  return toChronologicalValue(value) !== null;
}

/**
 * Checks if a value is numeric (number or numeric string)
 */
function isNumericValue(value: unknown): boolean {
  if (typeof value === "number") return true;
  if (typeof value === "bigint") return true;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed === "" || isDateString(trimmed)) return false;
    const parsed = Number(trimmed);
    return !Number.isNaN(parsed) && Number.isFinite(parsed);
  }
  return false;
}

// SQL JSON results send numbers as strings, so these still sort number-like x.
const SORTS_NUMBER_LIKE_STRINGS = new Set<ChartType>([
  "line",
  "area",
  "scatter",
]);

/** Category charts sort x only when it holds real numbers, so "02" keeps its text. */
function isNumericXAxis(
  xData: (string | number)[],
  chartType?: ChartType,
): boolean {
  if (xData.length === 0) return false;
  if (chartType === undefined || SORTS_NUMBER_LIKE_STRINGS.has(chartType)) {
    return xData.every(isNumericValue);
  }
  return xData.every((v) => typeof v === "number");
}

/**
 * Checks if a value looks like a category/label (non-numeric string)
 */
function isCategoryValue(value: unknown): boolean {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (trimmed === "") return false;
  if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) return false;
  const parsed = Number(trimmed);
  return Number.isNaN(parsed) || !Number.isFinite(parsed);
}

function isMissing(value: unknown): boolean {
  return value === null || value === undefined || value === "";
}

/**
 * Infers an x axis type from a column's values, ignoring missing ones: all
 * dates gives `"time"`, anything else `"category"`. Column names play no part.
 */
function inferXType(values: readonly unknown[]): XAxisType {
  let dates = 0;
  let others = 0;
  for (const value of values) {
    if (isMissing(value)) continue;
    if (value instanceof Date || isDateString(value)) dates++;
    else others++;
  }
  if (dates === 0) return "category";
  // A stray non-date (such as "TBD") among at least three dates still makes a
  // time axis; the stray rows are left off it with a warning.
  const tolerated =
    dates >= 3 ? Math.max(1, Math.floor((dates + others) / 10)) : 0;
  return others <= tolerated ? "time" : "category";
}

function columnValues(data: Record<string, unknown>[], key: string): unknown[] {
  return data.map((row) => row[key]);
}

// ============================================================================
// Field Detection
// ============================================================================

/** What a column holds, when its type is known (Arrow schema). */
type FieldKind = "time" | "numeric" | "string" | "other";

interface FieldSource {
  keys: string[];
  /** All values of a column. */
  values: (key: string) => unknown[];
  /** The column's declared type, when known (Arrow); JSON has none. */
  kind?: (key: string) => FieldKind;
}

function firstPresent(values: unknown[]): unknown {
  for (const value of values) if (!isMissing(value)) return value;
  return undefined;
}

/**
 * Detects the x and y fields. This is the one detection path for JSON rows
 * and Arrow tables: an Arrow column's declared type is used when known, and
 * otherwise the same value rules apply to both. Column names only rank
 * candidates (a `name` column before other text, metadata dates such as
 * `created_at` last); they never decide whether a column is a date.
 */
function detectFields(
  source: FieldSource,
  orientation?: Orientation,
): {
  xField: string;
  yFields: string[];
  chartType: "timeseries" | "categorical";
} {
  const { keys } = source;
  if (keys.length === 0) {
    return { xField: "x", yFields: ["y"], chartType: "categorical" };
  }
  const kindOf = (key: string) => source.kind?.(key);

  // Date fields are decided by their values (or declared type), never by
  // their names: a measure named `avg_response_time` is not a date.
  const isMetadataDate = (key: string) =>
    METADATA_DATE_PATTERNS.some((p) => key.toLowerCase().includes(p));
  const dateFields = keys
    .filter((key) => {
      const kind = kindOf(key);
      if (kind === "time") return true;
      if (kind === "numeric") return false;
      return inferXType(source.values(key)) === "time";
    })
    .sort((a, b) => Number(isMetadataDate(a)) - Number(isMetadataDate(b)));

  const isCategoryField = (key: string) => {
    const kind = kindOf(key);
    if (kind !== undefined && kind !== "string") return false;
    return (
      !dateFields.includes(key) &&
      isCategoryValue(firstPresent(source.values(key)))
    );
  };

  // Detect name/category fields by pattern AND value type
  let nameFields = keys.filter(
    (key) =>
      isCategoryField(key) &&
      NAME_FIELD_PATTERNS.some((p) => key.toLowerCase().includes(p)),
  );

  // Fallback: any text field that isn't a date or ID
  if (nameFields.length === 0) {
    nameFields = keys.filter(
      (key) => isCategoryField(key) && !key.toLowerCase().endsWith("_id"),
    );
  }

  // Detect numeric fields
  const numericFields = keys.filter((key) => {
    if (dateFields.includes(key)) return false;
    const kind = kindOf(key);
    if (kind !== undefined) return kind === "numeric";
    return isNumericValue(firstPresent(source.values(key)));
  });

  const isHorizontal = orientation === "horizontal";

  if (isHorizontal || (nameFields.length > 0 && dateFields.length === 0)) {
    const xField = nameFields[0] || dateFields[0] || keys[0];
    const yFields =
      numericFields.length > 0
        ? numericFields
        : keys.filter((k) => k !== xField);
    return { xField, yFields, chartType: "categorical" };
  }

  const xField = dateFields[0] || nameFields[0] || keys[0];
  const yFields =
    numericFields.length > 0 ? numericFields : keys.filter((k) => k !== xField);
  return {
    xField,
    yFields,
    chartType: dateFields.length > 0 ? "timeseries" : "categorical",
  };
}

/** Detects fields from JSON rows. */
function detectFieldsFromJson(
  data: Record<string, unknown>[],
  orientation?: Orientation,
): ReturnType<typeof detectFields> {
  if (!data || data.length === 0) {
    return { xField: "x", yFields: ["y"], chartType: "categorical" };
  }
  return detectFields(
    { keys: Object.keys(data[0]), values: (key) => columnValues(data, key) },
    orientation,
  );
}

/** Detects fields from an Arrow table with the same rules as JSON rows. */
function detectFieldsFromTable(
  table: Table,
  orientation?: Orientation,
): ReturnType<typeof detectFields> {
  const ids = getTypeIdSets();
  const fields = table.schema.fields;
  const byName = new Map(fields.map((f) => [f.name, f]));
  return detectFields(
    {
      keys: fields.map((f) => f.name),
      values: (key) => {
        const col = table.getChild(key);
        const out: unknown[] = [];
        if (col) for (let i = 0; i < col.length; i++) out.push(col.get(i));
        return out;
      },
      kind: (key) => {
        const typeId = byName.get(key)?.typeId;
        if (typeId === undefined) return "other";
        if (ids.temporal.has(typeId)) return "time";
        if (ids.numeric.has(typeId)) return "numeric";
        if (ids.string.has(typeId)) return "string";
        return "other";
      },
    },
    orientation,
  );
}

// ============================================================================
// Value Conversion
// ============================================================================

/**
 * Converts a JSON value to a chart-compatible value.
 */
function jsonValueToChartValue(
  value: unknown,
  isYValue: boolean,
  isDateField: boolean,
): string | number {
  if (value === null || value === undefined) {
    return isYValue ? 0 : NULL_X_LABEL;
  }
  if (typeof value === "number") {
    return value;
  }
  if (typeof value === "bigint") {
    return Number(value);
  }
  if (value instanceof Date) {
    // A JS Date is a time value, never a "Wed Dec 31 ..." category string.
    return value.getTime();
  }
  if (typeof value === "string") {
    if (isDateField) {
      const timestamp = toChronologicalValue(value);
      if (timestamp !== null) {
        return timestamp;
      }
    }
    if (isYValue) {
      const trimmed = value.trim();
      const parsed = Number(trimmed);
      if (!Number.isNaN(parsed) && Number.isFinite(parsed)) {
        return parsed;
      }
    }
    return value;
  }
  return String(value);
}

// ============================================================================
// Data Extraction
// ============================================================================

/**
 * Extracts chart data from JSON array
 */
function extractFromJson(
  data: Record<string, unknown>[],
  xField: string,
  yFields: string[],
  xIsDateField: boolean,
  keepNulls: boolean,
): {
  xData: (string | number)[];
  yDataMap: Record<string, ChartValue[]>;
} {
  const xData: (string | number)[] = [];
  const yDataMap: Record<string, ChartValue[]> = {};

  for (const field of yFields) {
    yDataMap[field] = [];
  }

  for (const row of data) {
    xData.push(jsonValueToChartValue(row[xField], false, xIsDateField));
    for (const field of yFields) {
      const value = row[field];
      yDataMap[field].push(
        keepNulls && isMissing(value)
          ? null
          : jsonValueToChartValue(value, true, false),
      );
    }
  }

  return { xData, yDataMap };
}

// ============================================================================
// Main Normalization Function
// ============================================================================

/**
 * Normalizes chart data from either Arrow or JSON format.
 * Converts BigInt and Date values to chart-compatible types.
 */
/**
 * Resolves the x and y keys. A key the caller gave is never auto-detected for
 * the other axis, so `xKey` alone can't also become the only y field.
 */
function resolveKeys(
  detected: { xField: string; yFields: string[] },
  allKeys: string[],
  xKey: string | undefined,
  yKey: string | string[] | undefined,
): { resolvedXKey: string; resolvedYKeys: string[] } {
  const givenY = yKey ? (Array.isArray(yKey) ? yKey : [yKey]) : undefined;
  const resolvedXKey =
    xKey ??
    (givenY?.includes(detected.xField)
      ? (allKeys.find((k) => !givenY.includes(k)) ?? detected.xField)
      : detected.xField);
  if (givenY) return { resolvedXKey, resolvedYKeys: givenY };
  const detectedY = detected.yFields.filter((k) => k !== resolvedXKey);
  const resolvedYKeys =
    detectedY.length > 0
      ? detectedY
      : allKeys.filter((k) => k !== resolvedXKey).slice(0, 1);
  return {
    resolvedXKey,
    resolvedYKeys: resolvedYKeys.length > 0 ? resolvedYKeys : detected.yFields,
  };
}

/** Column names available in chart data (Arrow schema, or keys of any row). */
function availableKeys(data: ChartData): string[] {
  if (isArrowTable(data)) return data.schema.fields.map((f) => f.name);
  const keys = new Set<string>();
  for (const row of data as Record<string, unknown>[]) {
    if (row && typeof row === "object") {
      for (const key of Object.keys(row)) keys.add(key);
    }
  }
  return Array.from(keys);
}

/**
 * Returns a message naming the keys that are not in the data, or `null` when
 * every given key exists. Empty data is never reported.
 */
export function unknownKeysMessage(
  data: ChartData,
  keys: Record<string, string | readonly string[] | undefined>,
): string | null {
  const available = availableKeys(data);
  if (available.length === 0) return null;
  const missing: string[] = [];
  for (const [prop, value] of Object.entries(keys)) {
    if (value === undefined) continue;
    for (const key of Array.isArray(value) ? value : [value]) {
      if (!available.includes(key)) missing.push(`${prop} "${key}"`);
    }
  }
  if (missing.length === 0) return null;
  return `Unknown ${missing.join(", ")}. Available keys: ${available.join(", ")}.`;
}

/** Extra normalization options. */
export interface NormalizeOptions {
  /** Chart type, used to sort numeric x values according to chart semantics. */
  chartType?: ChartType;
  /** Overrides the x axis type inferred from the `xKey` values. */
  xType?: XAxisType;
  /** Include missing measures as gaps in `yDataMapWithNulls`. v3 default. */
  keepNulls?: boolean;
  /**
   * Column whose values name the series in long rows (x, series, value). The
   * rows are pivoted to one series per distinct value of this column.
   */
  seriesKey?: string;
}

/**
 * Pivots long rows (one row per x and series) into wide rows with one column
 * per series, in first-appearance order. Returns the wide rows and the series
 * names, which become the y keys.
 */
/**
 * The x column of a pivoted row. Series names become columns too, so x has a
 * key no series can take (a series named like the x column would overwrite it).
 */
const PIVOT_X_KEY = "\u0000x";

function pivotLongRows(
  rows: Record<string, unknown>[],
  xKey: string,
  seriesKey: string,
  valueKey: string,
): { rows: Record<string, unknown>[]; seriesNames: string[] } {
  const byX = new Map<unknown, Record<string, unknown>>();
  const seriesNames: string[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const x = row[xKey];
    const xId = x instanceof Date ? x.getTime() : x;
    const series = String(row[seriesKey] ?? "");
    if (!seen.has(series)) {
      seen.add(series);
      seriesNames.push(series);
    }
    let wide = byX.get(xId);
    if (!wide) {
      // No prototype: a series named "__proto__" must become a column.
      wide = Object.create(null) as Record<string, unknown>;
      wide[PIVOT_X_KEY] = x;
      byX.set(xId, wide);
    }
    wide[series] = row[valueKey];
  }
  return { rows: Array.from(byX.values()), seriesNames };
}

const WEEKDAYS = [
  ["mon", "monday"],
  ["tue", "tues", "tuesday"],
  ["wed", "wednesday"],
  ["thu", "thur", "thurs", "thursday"],
  ["fri", "friday"],
  ["sat", "saturday"],
  ["sun", "sunday"],
];
const MONTHS = [
  ["jan", "january"],
  ["feb", "february"],
  ["mar", "march"],
  ["apr", "april"],
  ["may"],
  ["jun", "june"],
  ["jul", "july"],
  ["aug", "august"],
  ["sep", "sept", "september"],
  ["oct", "october"],
  ["nov", "november"],
  ["dec", "december"],
];

/** Position of `value` in a list of named periods, or -1. */
function periodIndex(names: string[][], value: string | number): number {
  const key = String(value).trim().toLowerCase().replace(/\.$/, "");
  return names.findIndex((forms) => forms.includes(key));
}

/**
 * Heatmap axis order. `order` lists values to put first, in that order.
 * Otherwise weekdays (Monday first) and month names are put in calendar
 * order, numbers (such as hours) ascending and date strings chronologically;
 * any other categories keep their first-appearance order.
 */
function orderHeatmapAxis(
  values: (string | number)[],
  order?: readonly (string | number)[],
): (string | number)[] {
  if (order?.length) {
    const rank = new Map(order.map((v, i) => [String(v), i]));
    const listed = values
      .filter((v) => rank.has(String(v)))
      .sort((a, b) => (rank.get(String(a)) ?? 0) - (rank.get(String(b)) ?? 0));
    return [...listed, ...values.filter((v) => !rank.has(String(v)))];
  }
  for (const names of [WEEKDAYS, MONTHS]) {
    if (values.length > 0 && values.every((v) => periodIndex(names, v) >= 0)) {
      return [...values].sort(
        (a, b) => periodIndex(names, a) - periodIndex(names, b),
      );
    }
  }
  if (values.length > 0 && values.every(isNumericValue)) {
    return [...values].sort((a, b) => Number(a) - Number(b));
  }
  const times = values.map(toChronologicalValue);
  if (
    values.length > 0 &&
    values.every((v) => typeof v === "string") &&
    times.every((t) => t !== null)
  ) {
    return values
      .map((v, i) => ({ v, t: times[i] as number }))
      .sort((a, b) => a.t - b.t)
      .map(({ v }) => v);
  }
  return values;
}

/**
 * Labels for a missing and an empty category. Both used to be "", so two
 * different rows got two blank labels and a click returned `name: ""`.
 */
export const NULL_X_LABEL = "(null)";
const EMPTY_X_LABEL = "(empty)";

/** Arrow x values: a missing value is labelled instead of turned into 0. */
function arrowXValues(values: unknown[]): (string | number)[] {
  return values.map((v) =>
    v === null || v === undefined ? NULL_X_LABEL : toChartValue(v),
  );
}

/** Column that names the spokes of a radar pivoted from entity rows. */
export const RADAR_METRIC_KEY = "\u0000metric";

/**
 * Turns one row per entity (`name, speed, power, range`) into the one row
 * per metric a radar draws (`metric, <entity 1>, <entity 2>`). The entity
 * names, from `entityKey` (or the first text column), become the series.
 */
export function pivotRadarEntities(
  data: ChartData,
  entityKey: string | undefined,
  metrics: readonly string[],
): {
  rows: Record<string, unknown>[];
  entities: string[];
  entityRows: Record<string, unknown>[];
} {
  const entityRows = (
    isArrowTable(data) ? extractJsonFromArrow(data) : data
  ) as Record<string, unknown>[];
  const first = entityRows[0] ?? {};
  const key =
    entityKey ??
    Object.keys(first).find((k) => typeof first[k] === "string") ??
    Object.keys(first)[0];
  const entities = entityRows.map((row, i) =>
    row[key] === null || row[key] === undefined
      ? `Row ${i + 1}`
      : String(row[key]),
  );
  const rows = metrics.map((metric) => {
    const row: Record<string, unknown> = { [RADAR_METRIC_KEY]: metric };
    entityRows.forEach((entity, i) => {
      row[entities[i]] = entity[metric];
    });
    return row;
  });
  return { rows, entities, entityRows };
}

/** Key that carries source row indices through the x sorts. */
const ROW_INDEX_KEY = "\u0000row";

/**
 * Sorts time axes chronologically and numeric axes according to the chart type.
 * An explicit category axis keeps row order and text ("007" stays "007").
 * Also returns, for each x position, the index of its source row.
 */
function sortByXAxis(
  xData: (string | number)[],
  yDataMap: Record<string, ChartValue[]>,
  yFields: string[],
  chartType: "timeseries" | "categorical",
  xAxisType: XAxisType,
  opts: NormalizeOptions,
): {
  xData: (string | number)[];
  yDataMap: Record<string, ChartValue[]>;
  rowIndex: number[];
} {
  if (xAxisType === "category") {
    xData = xData.map((x) => (x === "" ? EMPTY_X_LABEL : x));
  }
  const tracked: Record<string, ChartValue[]> = {
    ...yDataMap,
    [ROW_INDEX_KEY]: xData.map((_, i) => i),
  };
  const fields = [...yFields, ROW_INDEX_KEY];
  let sorted = { xData, yDataMap: tracked };
  if (chartType === "timeseries") {
    // A row whose x is not a date (such as "TBD") can't be placed on a time
    // axis. It used to break the line and stop the whole series from being
    // sorted; it is now left out, with a warning, and the rest is sorted.
    const keep = xData
      .map((x, i) => (toChronologicalValue(x) === null ? -1 : i))
      .filter((i) => i >= 0);
    if (keep.length < xData.length) {
      const bad = xData.find((x) => toChronologicalValue(x) === null);
      console.warn(
        `[appkit-ui] ${xData.length - keep.length} row(s) have an x value that is not a date (such as ${JSON.stringify(bad)}) and were left off the time axis.`,
      );
      const pick = <T>(values: T[]) => keep.map((i) => values[i]);
      const filtered: Record<string, ChartValue[]> = {};
      for (const field of fields) filtered[field] = pick(tracked[field]);
      sorted = sortTimeSeriesAscending(pick(xData), filtered, fields);
    } else {
      sorted = sortTimeSeriesAscending(xData, tracked, fields);
    }
  } else if (
    (xAxisType === "value" &&
      xData.length > 0 &&
      xData.every(isNumericValue)) ||
    (opts.xType === undefined &&
      opts.chartType !== undefined &&
      isNumericXAxis(xData, opts.chartType))
  ) {
    sorted = sortNumericAscending(xData, tracked, fields);
  }
  const { [ROW_INDEX_KEY]: rowIndex, ...rest } = sorted.yDataMap;
  return {
    xData: sorted.xData,
    yDataMap: rest,
    rowIndex: rowIndex as number[],
  };
}

/** A DATE column: Arrow stores each day as UTC midnight, so it names a day and not an instant. */
function isArrowDateField(table: Table, key: string): boolean {
  const field = table.schema.fields.find((f) => f.name === key);
  return field?.typeId === ARROW_TYPE_IDS.Date;
}

/**
 * The local midnight of the day a DATE value names. UTC midnight is the
 * previous evening west of UTC, so the day is read from its UTC fields, as
 * toChronologicalValue reads DATE strings.
 */
function utcDayToLocalMidnight(ms: number): number {
  const d = new Date(ms);
  return new Date(
    d.getUTCFullYear(),
    d.getUTCMonth(),
    d.getUTCDate(),
  ).getTime();
}

function isArrowTemporalField(table: Table, key: string): boolean {
  const field = table.schema.fields.find((f) => f.name === key);
  if (!field) return false;
  return getTypeIdSets().temporal.has(field.typeId);
}

/** Retain the legacy zero-filled map alongside the optional gap-aware map. */
function normalizedMeasureMaps(
  values: Record<string, ChartValue[]>,
  keepNulls: boolean,
): Pick<NormalizedChartData, "yDataMap" | "yDataMapWithNulls"> {
  const yDataMap = Object.fromEntries(
    Object.entries(values).map(([key, series]) => [key, toChartArray(series)]),
  );
  return keepNulls ? { yDataMap, yDataMapWithNulls: values } : { yDataMap };
}

export function normalizeChartData(
  data: ChartData,
  xKey?: string,
  yKey?: string | string[],
  orientation?: Orientation,
  options: NormalizeOptions | ChartType = {},
): NormalizedChartData {
  const opts = typeof options === "string" ? { chartType: options } : options;
  if (opts.seriesKey) {
    const seriesKey = opts.seriesKey;
    const rows = (
      isArrowTable(data) ? extractJsonFromArrow(data) : data
    ) as Record<string, unknown>[];
    const rest = rows.map((row) => {
      const { [seriesKey]: _series, ...others } = row;
      return others;
    });
    const detected = detectFieldsFromJson(rest, orientation);
    const { resolvedXKey, resolvedYKeys } = resolveKeys(
      detected,
      rest.length > 0 ? Object.keys(rest[0]) : [],
      xKey,
      yKey,
    );
    const pivot = pivotLongRows(
      rows,
      resolvedXKey,
      seriesKey,
      resolvedYKeys[0],
    );
    const pivoted = normalizeChartData(
      pivot.rows,
      PIVOT_X_KEY,
      pivot.seriesNames,
      orientation,
      {
        ...opts,
        seriesKey: undefined,
      },
    );
    // Row indices point at the pivoted rows, not the caller's rows.
    return { ...pivoted, xField: resolvedXKey, rowIndex: undefined };
  }

  if (isArrowTable(data)) {
    const table = data as Table;
    const detected = detectFieldsFromTable(table, orientation);
    const { resolvedXKey, resolvedYKeys } = resolveKeys(
      detected,
      table.schema.fields.map((f) => f.name),
      xKey,
      yKey,
    );

    const keepNulls = opts.keepNulls === true;
    // The x column always keeps its nulls, so a null x is labelled (null) and not 0.
    // Y values still follow `keepNulls` through toChartArray below.
    const { xData: rawXData, yDataMap: rawYDataMap } =
      ArrowClient.extractChartData(table, resolvedXKey, resolvedYKeys, {
        keepNulls: true,
      });

    const xAxisType: XAxisType =
      opts.xType ??
      (isArrowTemporalField(table, resolvedXKey)
        ? "time"
        : inferXType(rawXData));
    const chartType = xAxisType === "time" ? "timeseries" : "categorical";

    let xData = arrowXValues(rawXData);
    if (isArrowDateField(table, resolvedXKey)) {
      xData = xData.map((x) =>
        typeof x === "number" ? utcDayToLocalMidnight(x) : x,
      );
    }
    let yDataMap: Record<string, ChartValue[]> = {};
    for (const key of resolvedYKeys) {
      yDataMap[key] = toChartArray(rawYDataMap[key] ?? [], keepNulls);
    }

    let rowIndex: number[];
    ({ xData, yDataMap, rowIndex } = sortByXAxis(
      xData,
      yDataMap,
      resolvedYKeys,
      chartType,
      xAxisType,
      opts,
    ));

    return {
      rowIndex,
      xData,
      ...normalizedMeasureMaps(yDataMap, keepNulls),
      xField: resolvedXKey,
      yFields: resolvedYKeys,
      chartType,
      xAxisType,
      xDateOnly:
        chartType === "timeseries" && isArrowDateField(table, resolvedXKey),
    };
  }

  // JSON Array
  const jsonData = data as Record<string, unknown>[];
  const detected = detectFieldsFromJson(jsonData, orientation);
  const { resolvedXKey, resolvedYKeys } = resolveKeys(
    detected,
    jsonData.length > 0 ? Object.keys(jsonData[0]) : [],
    xKey,
    yKey,
  );

  const xAxisType: XAxisType =
    opts.xType ?? inferXType(columnValues(jsonData, resolvedXKey));
  const chartType = xAxisType === "time" ? "timeseries" : "categorical";

  const { xData: rawXData, yDataMap: rawYDataMap } = extractFromJson(
    jsonData,
    resolvedXKey,
    resolvedYKeys,
    chartType === "timeseries",
    opts.keepNulls === true,
  );

  let xData = toChartArray(rawXData);
  let yDataMap: Record<string, ChartValue[]> = {};
  for (const key of resolvedYKeys) {
    yDataMap[key] = toChartArray(
      rawYDataMap[key] ?? [],
      opts.keepNulls === true,
    );
  }

  let rowIndex: number[];
  ({ xData, yDataMap, rowIndex } = sortByXAxis(
    xData,
    yDataMap,
    resolvedYKeys,
    chartType,
    xAxisType,
    opts,
  ));

  return {
    rowIndex,
    xData,
    ...normalizedMeasureMaps(yDataMap, opts.keepNulls === true),
    xField: resolvedXKey,
    yFields: resolvedYKeys,
    chartType,
    xAxisType,
    xDateOnly:
      chartType === "timeseries" &&
      isDateOnlyColumn(columnValues(jsonData, resolvedXKey)),
  };
}

// ============================================================================
// Heatmap Data Normalization
// ============================================================================

/**
 * Normalized data for heatmap charts.
 * Extends base (not NormalizedChartData) because heatmaps don't use yDataMap.
 * Instead, they use heatmapData which contains [xIndex, yIndex, value] tuples.
 */
export interface NormalizedHeatmapData extends NormalizedChartDataBase {
  /** Y-axis categories (rows) */
  yAxisData: (string | number)[];
  /** Heatmap data as [xIndex, yIndex, value] tuples */
  heatmapData: [number, number, number][];
  /** Source row index of each `heatmapData` cell, when available. */
  cellRowIndex?: number[];
  /** Every value of the value column is text, so nothing can be drawn. */
  valueIsText?: boolean;
  /** The row (y axis) column. */
  yAxisField?: string;
  /** Min value in the data */
  min: number;
  /** Max value in the data */
  max: number;
}

/**
 * Normalizes data specifically for heatmap charts.
 * Expects data in format: `{ xKey: string, yAxisKey: string, valueKey: number }`
 *
 * @param data - Raw data (Arrow Table or JSON array)
 * @param xKey - Field key for X-axis (columns)
 * @param yAxisKey - Field key for Y-axis (rows)
 * @param valueKey - Field key for the cell values
 */
export function normalizeHeatmapData(
  data: ChartData,
  xKey?: string,
  yAxisKey?: string,
  valueKey?: string | string[],
  opts: {
    /** @deprecated No effect: missing values are always left out of the grid. */
    keepNulls?: boolean;
    xOrder?: readonly (string | number)[];
    yOrder?: readonly (string | number)[];
  } = {},
): NormalizedHeatmapData {
  // First, get the standard normalization
  const jsonData = isArrowTable(data)
    ? extractJsonFromArrow(data)
    : (data as Record<string, unknown>[]);

  if (jsonData.length === 0) {
    return {
      xData: [],
      xField: xKey ?? "x",
      yFields: [],
      chartType: "categorical",
      yAxisData: [],
      heatmapData: [],
      cellRowIndex: [],
      min: 0,
      max: 0,
    };
  }

  // Detect fields if not provided
  // A key not given is picked from the columns the others don't use: the
  // value from the numeric ones, the column and row from the rest (it used to
  // be columns 1, 2 and 3 by position).
  const keys = Object.keys(jsonData[0]);
  const firstRow = jsonData[0];
  const givenValueKey = Array.isArray(valueKey) ? valueKey[0] : valueKey;
  const taken = new Set([xKey, yAxisKey, givenValueKey].filter(Boolean));
  const free = keys.filter((k) => !taken.has(k));
  const isNumberColumn = (k: string) => isNumericValue(firstRow[k]);
  const resolvedValueKey =
    givenValueKey ?? free.find(isNumberColumn) ?? free[free.length - 1];
  const dims = free.filter((k) => k !== resolvedValueKey);
  const resolvedXKey = xKey ?? dims[0] ?? keys[0];
  const resolvedYAxisKey =
    yAxisKey ?? dims.find((k) => k !== resolvedXKey) ?? keys[1];

  // Extract unique X and Y categories
  const xSet = new Set<string | number>();
  const ySet = new Set<string | number>();

  for (const row of jsonData) {
    const xVal = jsonValueToChartValue(row[resolvedXKey], false, false);
    const yVal = jsonValueToChartValue(row[resolvedYAxisKey], false, false);
    xSet.add(xVal);
    ySet.add(yVal);
  }

  const xData = orderHeatmapAxis(Array.from(xSet), opts.xOrder);
  const yAxisData = orderHeatmapAxis(Array.from(ySet), opts.yOrder);

  // Create index maps for fast lookup
  const xIndexMap = new Map<string | number, number>();
  const yIndexMap = new Map<string | number, number>();
  xData.forEach((v, i) => {
    xIndexMap.set(v, i);
  });
  yAxisData.forEach((v, i) => {
    yIndexMap.set(v, i);
  });

  // Build heatmap data and track min/max
  const heatmapData: [number, number, number][] = [];
  const cellRowIndex: number[] = [];
  const cellAt = new Map<string, number>();
  let repeated = 0;
  const nonNumeric: unknown[] = [];
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;

  for (const [rowIdx, row] of jsonData.entries()) {
    const xVal = jsonValueToChartValue(row[resolvedXKey], false, false);
    const yVal = jsonValueToChartValue(row[resolvedYAxisKey], false, false);
    const rawValue = row[resolvedValueKey];
    // A missing value (SQL NULL) is an empty cell: it used to be drawn as 0,
    // with the lowest color, a "0" label and a tooltip saying 0.
    if (isMissing(rawValue)) continue;
    const value = jsonValueToChartValue(rawValue, true, false);

    const xIdx = xIndexMap.get(xVal);
    const yIdx = yIndexMap.get(yVal);
    let numValue: number;
    if (typeof value === "number" && Number.isFinite(value)) {
      numValue = value;
    } else {
      // Text such as "high", booleans or "1,234.5" are not values: leave the
      // cell empty instead of drawing 0 and dragging the color scale to 0.
      nonNumeric.push(rawValue);
      continue;
    }

    if (xIdx !== undefined && yIdx !== undefined) {
      // Repeated (x, y) pairs are summed into one cell instead of drawn on
      // top of each other.
      const cellKey = `${xIdx}:${yIdx}`;
      const existing = cellAt.get(cellKey);
      if (existing !== undefined) {
        heatmapData[existing][2] += numValue;
        repeated++;
      } else {
        cellAt.set(cellKey, heatmapData.length);
        heatmapData.push([xIdx, yIdx, numValue]);
        cellRowIndex.push(rowIdx);
      }
    }
  }

  const valueIsText = nonNumeric.length > 0 && heatmapData.length === 0;
  if (nonNumeric.length > 0 && !valueIsText) {
    console.warn(
      `[appkit-ui] heatmap: ${nonNumeric.length} value(s) in "${resolvedValueKey}" are not numbers and were left empty (first: ${JSON.stringify(nonNumeric[0])}).`,
    );
  }

  if (repeated > 0) {
    console.warn(
      `[appkit-ui] heatmap: ${repeated} row(s) repeat an existing (${resolvedXKey}, ${resolvedYAxisKey}) cell; their values were summed. Aggregate in SQL to choose another rule.`,
    );
  }
  for (const [, , value] of heatmapData) {
    min = Math.min(min, value);
    max = Math.max(max, value);
  }

  // Handle edge case where no valid data was found
  if (heatmapData.length === 0) {
    min = 0;
    max = 0;
  }

  return {
    xData,
    xField: resolvedXKey,
    yFields: [resolvedValueKey],
    chartType: "categorical",
    yAxisData,
    heatmapData,
    cellRowIndex,
    min,
    max,
    ...(valueIsText ? { valueIsText } : {}),
    yAxisField: resolvedYAxisKey,
  };
}

/**
 * Helper to extract JSON array from Arrow table for heatmap processing.
 */
function extractJsonFromArrow(table: Table): Record<string, unknown>[] {
  const result: Record<string, unknown>[] = [];
  const fields = table.schema.fields.map((f) => f.name);

  for (let i = 0; i < table.numRows; i++) {
    const row: Record<string, unknown> = {};
    for (const field of fields) {
      const col = table.getChild(field);
      row[field] = col?.get(i);
    }
    result.push(row);
  }

  return result;
}
