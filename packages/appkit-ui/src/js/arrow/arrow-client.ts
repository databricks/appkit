import type { Field, Table, Vector } from "apache-arrow";

import {
  DATE_FIELD_PATTERNS,
  METADATA_DATE_PATTERNS,
  NAME_FIELD_PATTERNS,
} from "../constants";
import {
  ARROW_TYPE_IDS,
  getArrowModule,
  getDecimalTypeId,
  getTypeIdSets,
  initializeTypeIdSets,
} from "./lazy-arrow";

// Re-export for backward compatibility
export { DATE_FIELD_PATTERNS, NAME_FIELD_PATTERNS };

// Re-export Table type for consumers
export type { Table, Field };

export class ArrowClient {
  /**
   * Processes an Arrow IPC buffer into a Table.
   * Lazily loads the Apache Arrow library on first use.
   *
   * @param buffer - The Arrow IPC format buffer
   * @param columnNames - Optional real column names to relabel the schema
   *   with. Databricks encodes ARROW_STREAM schemas positionally (`col_0`,
   *   …); the analytics server sends the manifest names in a response header
   *   so charts can look columns up by their real name. Relabels in-place by
   *   rebuilding the Table around the existing vectors (no re-decode). A
   *   no-op when the names already match, the count differs, or the names
   *   aren't unique.
   * @returns Promise resolving to an Arrow Table
   */
  static async processArrowBuffer(
    buffer: Uint8Array,
    columnNames?: string[],
  ): Promise<Table> {
    try {
      const arrow = await getArrowModule();
      // Initialize type ID sets now that Arrow is loaded
      await initializeTypeIdSets();
      const table = arrow.tableFromIPC(buffer);

      if (!columnNames || columnNames.length !== table.numCols) return table;
      const fields = table.schema.fields;
      const targetNames = columnNames.map((n, i) =>
        n && n.length > 0 ? n : fields[i].name,
      );
      if (targetNames.every((n, i) => n === fields[i].name)) return table;
      if (new Set(targetNames).size !== targetNames.length) return table;

      const children: Record<string, Vector> = {};
      for (let i = 0; i < fields.length; i++) {
        const child = table.getChildAt(i);
        if (!child) return table;
        children[targetNames[i]] = child;
      }
      return new arrow.Table(children);
    } catch (error) {
      throw new Error(
        `Failed to process Arrow buffer: ${
          error instanceof Error ? error.message : "Unknown error"
        }`,
      );
    }
  }

  /**
   * Fetches Arrow data from a URL and processes it into a Table.
   * Convenience method that combines fetchArrow and processArrowBuffer.
   *
   * @param url - URL to fetch Arrow data from
   * @param headers - Optional HTTP headers to include in the request
   * @returns Promise resolving to an Arrow Table
   * @example
   * ```typescript
   * const table = await ArrowClient.fetchAndProcessArrow('/api/data/arrow');
   * console.log(`Loaded ${table.numRows} rows`);
   * ```
   */
  static async fetchAndProcessArrow(
    url: string,
    headers?: Record<string, string>,
  ): Promise<Table> {
    try {
      const buffer = await ArrowClient.fetchArrow(url, headers);

      return ArrowClient.processArrowBuffer(buffer);
    } catch (error) {
      throw new Error(
        `Failed to fetch Arrow data: ${
          error instanceof Error ? error.message : "Unknown error"
        }`,
      );
    }
  }

  /**
   * Extracts field metadata (name and type) from an Arrow Table.
   *
   * @param table - Arrow Table to extract fields from
   * @returns Array of field metadata objects
   * @example
   * ```typescript
   * const fields = ArrowClient.extractArrowFields(table);
   * // [{ name: "date", type: Date32 }, { name: "value", type: Float64 }]
   * ```
   */
  static extractArrowFields(table: Table) {
    return table.schema.fields.map((field: Field) => {
      return {
        name: field.name,
        type: field.type,
      };
    });
  }

  /**
   * Extracts all columns from an Arrow Table as JavaScript arrays.
   * Each column is converted to a native JavaScript array.
   *
   * @param table - Arrow Table to extract columns from
   * @returns Object mapping column names to arrays
   * @example
   * ```typescript
   * const columns = ArrowClient.extractArrowColumns(table);
   * // { date: ["2024-01-01", "2024-01-02"], value: [100, 200] }
   * ```
   */
  static extractArrowColumns(table: Table): Record<string, any> {
    const cols: Record<string, any> = {};

    for (const field of table.schema.fields) {
      const child = table.getChild(field.name);

      if (child) {
        cols[field.name] = child.toArray();
      }
    }

    return cols;
  }

  /**
   * Extracts chart data from Arrow table.
   * Uses get(i) to properly handle complex types like Decimal128.
   * Applies decimal scaling for DECIMAL types. With `keepNulls`, null cells
   * stay `null` instead of becoming 0.
   *
   * Note: This method assumes Arrow has been loaded (via processArrowBuffer).
   *
   * @returns xData for axis, yDataMap for series data
   */
  static extractChartData(
    table: Table,
    xKey: string,
    yKeys: string[],
    opts: { keepNulls: boolean },
  ): {
    xData: (string | number | null)[];
    yDataMap: Record<string, (string | number | null)[]>;
  };
  /** With no options, missing cells become 0. */
  static extractChartData(
    table: Table,
    xKey: string,
    yKeys: string[],
  ): {
    xData: (string | number)[];
    yDataMap: Record<string, (string | number)[]>;
  };
  static extractChartData(
    table: Table,
    xKey: string,
    yKeys: string[],
    opts: { keepNulls: boolean } = { keepNulls: false },
  ) {
    // Early exit for empty tables - return cached empty object
    if (table.numRows === 0) {
      return EMPTY_RESULT;
    }

    // Get the Decimal type ID (Arrow must be loaded to have a Table)
    const decimalType = getDecimalTypeId();

    // Build a map of field name -> pre-computed divisor (10^scale) for decimal types
    const decimalDivisors = new Map<string, number>();
    for (const field of table.schema.fields) {
      if (field.typeId === decimalType) {
        const decType = field.type as { scale: number };
        if (typeof decType.scale === "number") {
          // Pre-compute divisor once per field instead of per-column call
          decimalDivisors.set(field.name, 10 ** decType.scale);
        }
      }
    }

    // Extract X column using proper value extraction
    const xCol = table.getChild(xKey);
    const xData = extractColumnValues(
      xCol,
      decimalDivisors.get(xKey),
      opts.keepNulls,
    );

    // Extract Y columns using proper value extraction
    const yDataMap: Record<string, (string | number | null)[]> = {};
    for (let i = 0; i < yKeys.length; i++) {
      const key = yKeys[i];
      const col = table.getChild(key);
      yDataMap[key] = extractColumnValues(
        col,
        decimalDivisors.get(key),
        opts.keepNulls,
      );
    }

    return { xData, yDataMap };
  }

  /**
   * Automatically detect which fields to use for chart axes from an Arrow table
   * Uses the schema's type information for accurate field detection
   *
   * Note: This method assumes Arrow has been loaded (via processArrowBuffer).
   *
   * @param table - Arrow Table to analyze
   * @param orientation - Chart orientation ("vertical" for time-series, "horizontal" for categorical)
   * @returns Object containing the detected fields
   * @example
   * // Time-series data
   * detectFieldsFromArrow(timeSeriesTable)
   * // { xField: "date", yFields: ["revenue", "cost"], chartType: "timeseries" }
   *
   * // Categorical data
   * detectFieldsFromArrow(categoricalTable)
   * // { xField: "app_name", yFields: ["totalSpend"], chartType: "categorical" }
   */
  static detectFieldsFromArrow(
    table: Table,
    orientation?: "vertical" | "horizontal",
  ): DetectedFields & { chartType: "timeseries" | "categorical" } {
    const fields = table.schema.fields;

    if (fields.length === 0) {
      return { xField: "x", yFields: ["y"], chartType: "categorical" };
    }

    const fieldNames = fields.map((f) => f.name);

    // Get type ID sets (Arrow must be loaded to have a Table)
    const typeIdSets = getTypeIdSets();

    // Categorize fields by their Arrow type
    const temporalFields: string[] = [];
    const numericFields: string[] = [];
    const stringFields: string[] = [];

    for (const field of fields) {
      const typeId = field.typeId;

      if (typeIdSets.temporal.has(typeId)) {
        temporalFields.push(field.name);
      } else if (typeIdSets.numeric.has(typeId)) {
        numericFields.push(field.name);
      } else if (typeIdSets.string.has(typeId)) {
        stringFields.push(field.name);
      }
    }

    // Detect name/category fields: string fields matching name patterns
    let nameFields = stringFields.filter((name) =>
      NAME_FIELD_PATTERNS.some((pattern) =>
        name.toLowerCase().includes(pattern),
      ),
    );

    // Fallback: use any string field that doesn't end with _id
    if (nameFields.length === 0) {
      nameFields = stringFields.filter(
        (name) => !name.toLowerCase().endsWith("_id"),
      );
    }

    // Separate temporal fields into "chart-worthy" dates vs metadata dates
    const chartDateFields = temporalFields.filter(
      (name) =>
        !METADATA_DATE_PATTERNS.some((pattern) =>
          name.toLowerCase().includes(pattern),
        ),
    );
    const metadataDateFields = temporalFields.filter((name) =>
      METADATA_DATE_PATTERNS.some((pattern) =>
        name.toLowerCase().includes(pattern),
      ),
    );

    // Also check string fields for date patterns (but not metadata patterns)
    const stringDateFields = stringFields.filter(
      (name) =>
        DATE_FIELD_PATTERNS.some((pattern) =>
          name.toLowerCase().includes(pattern),
        ) &&
        !METADATA_DATE_PATTERNS.some((pattern) =>
          name.toLowerCase().includes(pattern),
        ),
    );

    const primaryDateFields = [...chartDateFields, ...stringDateFields];

    // Determine chart type: if we have good date fields for charting, it's time-series
    // If we only have metadata dates (like createdAt) and name fields, it's categorical
    const isTimeSeries =
      primaryDateFields.length > 0 && orientation !== "horizontal";
    const isCategorical =
      nameFields.length > 0 &&
      (primaryDateFields.length === 0 || orientation === "horizontal");

    if (orientation === "horizontal" || isCategorical) {
      // Categorical: x is name/category field, y is numeric field
      const xField =
        nameFields[0] ||
        primaryDateFields[0] ||
        metadataDateFields[0] ||
        fieldNames[0];
      const yFields =
        numericFields.length > 0
          ? numericFields
          : fieldNames.filter((k) => k !== xField);
      return { xField, yFields, chartType: "categorical" };
    }

    // Time-series (default): x is date/time field, y is numeric field
    const xField =
      primaryDateFields[0] ||
      metadataDateFields[0] ||
      nameFields[0] ||
      fieldNames[0];
    const yFields =
      numericFields.length > 0
        ? numericFields
        : fieldNames.filter((k) => k !== xField);
    return {
      xField,
      yFields,
      chartType: isTimeSeries ? "timeseries" : "categorical",
    };
  }

  /**
   * Fetches raw Arrow IPC data from a URL.
   *
   * @param url - URL to fetch Arrow data from
   * @param headers - Optional HTTP headers to include in the request
   * @returns Promise resolving to the raw Arrow buffer as Uint8Array
   * @example
   * ```typescript
   * const buffer = await ArrowClient.fetchArrow('/api/data/arrow');
   * const table = await ArrowClient.processArrowBuffer(buffer);
   * ```
   */
  static async fetchArrow(
    url: string,
    headers?: Record<string, string>,
  ): Promise<Uint8Array> {
    try {
      const response = await fetch(url, {
        headers: { "Content-Type": "application/octet-stream", ...headers },
      });

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}: ${response.statusText}`);
      }

      const buffer = await response.arrayBuffer();

      return new Uint8Array(buffer);
    } catch (error) {
      throw new Error(
        `Failed to fetch Arrow data: ${
          error instanceof Error ? error.message : "Unknown error"
        }`,
      );
    }
  }
}

export interface DetectedFields {
  /** X field */
  xField: string;
  /** Y fields */
  yFields: string[];
}

// ============================================================================
// Utility Functions
// ============================================================================

// Cached empty result to avoid allocations
const EMPTY_RESULT: {
  xData: (string | number)[];
  yDataMap: Record<string, (string | number)[]>;
} = {
  xData: [],
  yDataMap: {},
};

/**
 * Arrow rows in the shape the JSON rows have: DECIMAL scaled to its value, DATE
 * as `YYYY-MM-DD` (the UTC day Arrow stores) and TIMESTAMP as an ISO 8601
 * instant. `row.toJSON()` keeps DECIMAL as its unscaled integer and DATE and
 * TIMESTAMP as epoch milliseconds, so transformers and tables read them wrong.
 *
 * Note: assumes Arrow has been loaded (via processArrowBuffer or a Table).
 */
export function arrowRowsToObjects(table: Table): Record<string, unknown>[] {
  const decimalType = getDecimalTypeId();
  const scaled = table.schema.fields.flatMap((field) => {
    const decType = field.type as { scale?: number };
    const isDecimal = field.typeId === decimalType;
    const isDate = field.typeId === ARROW_TYPE_IDS.Date;
    const isTimestamp = field.typeId === ARROW_TYPE_IDS.Timestamp;
    if (!isDecimal && !isDate && !isTimestamp) return [];
    const divisor =
      isDecimal && typeof decType.scale === "number"
        ? 10 ** decType.scale
        : undefined;
    return [
      {
        name: field.name,
        column: table.getChild(field.name),
        divisor,
        isDate,
        isTimestamp,
      },
    ];
  });
  if (!scaled.length) return Array.from(table, (row) => ({ ...row.toJSON() }));

  return Array.from(table, (row, i) => {
    const json: Record<string, unknown> = { ...row.toJSON() };
    for (const { name, column, divisor, isDate, isTimestamp } of scaled) {
      const value = column?.get(i);
      if (value === null || value === undefined) {
        json[name] = null;
      } else if (divisor !== undefined) {
        json[name] = Number(value) / divisor;
      } else if (typeof value === "number" && Number.isFinite(value)) {
        const iso = new Date(value).toISOString();
        json[name] = isDate ? iso.slice(0, 10) : isTimestamp ? iso : value;
      }
    }
    return json;
  });
}

/**
 * Extracts values from an Arrow Vector properly.
 * Uses get(i) to handle complex types like Decimal128 correctly.
 * toArray() doesn't work properly for Decimal types - it returns raw bytes.
 *
 * @param col - The Arrow column/vector
 * @param divisor - Pre-computed divisor for DECIMAL types (10^scale)
 */
function extractColumnValues(
  col: { length: number; get: (i: number) => unknown } | null | undefined,
  divisor?: number,
  keepNulls = false,
): (string | number | null)[] {
  if (!col) return [];

  // Pre-allocate array for better performance with large datasets
  const len = col.length;
  const result: (string | number | null)[] = new Array(len);

  for (let i = 0; i < len; i++) {
    const val = col.get(i);
    if (val === null || val === undefined) {
      result[i] = keepNulls ? null : 0;
    } else if (typeof val === "bigint") {
      // Apply decimal scaling if needed
      const num = Number(val);
      result[i] = divisor !== undefined ? num / divisor : num;
    } else if (typeof val === "number") {
      // Apply decimal scaling if needed
      result[i] = divisor !== undefined ? val / divisor : val;
    } else if (typeof val === "string") {
      result[i] = val;
    } else {
      // For complex types (like Decimal), try to convert to number
      const num = Number(val);
      result[i] = divisor !== undefined ? num / divisor : num;
    }
  }
  return result;
}
