import type { Table } from "apache-arrow";
import { useMemo } from "react";

import { arrowRowsToObjects } from "@/js";

import type {
  ChartData,
  ChartDefaults,
  ChartRow,
  ChartTransformer,
  DataFormat,
  LegacyChartTransformer,
} from "../charts/types";
import { isArrowTable } from "../charts/types";
import type { WarehouseStatus } from "./types";
import { useAnalyticsQuery } from "./use-analytics-query";

/** Threshold for auto-selecting Arrow format (row count hint) */
const ARROW_THRESHOLD = 500;

// ============================================================================
// Hook Options & Result Types
// ============================================================================

export interface UseChartDataOptions {
  /** Analytics query key */
  queryKey: string;
  /** Query parameters */
  parameters?: Record<string, unknown>;
  /**
   * Data format preference
   * - "json_array": Force JSON format
   * - "arrow_stream": Force Arrow format
   * - "auto": Auto-select based on heuristics
   * @default "auto"
   */
  format?: DataFormat;
  /** Opt into v3 defaults, including rows as transformer input for Arrow results. */
  defaults?: ChartDefaults;
  /** Transform the raw result; with v3, Arrow results are converted to rows. LegacyChartTransformer is deprecated. */
  transformer?: ChartTransformer | LegacyChartTransformer;
}

export interface UseChartDataResult {
  /** The fetched data (Arrow Table or JSON array) */
  data: ChartData | null;
  /** Whether the data is in Arrow format */
  isArrow: boolean;
  /** Loading state */
  loading: boolean;
  /** Error message if any */
  error: string | null;
  /** Whether the data is empty */
  isEmpty: boolean;
  /**
   * Latest warehouse readiness status from SSE. Retains the last value
   * (including `RUNNING`) until the next `start()`; `null` only before
   * the first event. Use with `loading` to distinguish warehouse warm-up
   * from in-flight SQL fetch.
   */
  warehouseStatus: WarehouseStatus | null;
}

// ============================================================================
// Format Resolution
// ============================================================================

/**
 * Resolves the data format based on hints and preferences
 */
function resolveFormat(
  format: DataFormat,
  parameters?: Record<string, unknown>,
): "JSON_ARRAY" | "ARROW_STREAM" {
  // Explicit format selection (legacy "json"/"arrow" accepted for back-compat
  // with appkit-ui < 0.33.0 — see DataFormat in ../charts/types.ts).
  if (format === "json_array" || format === "json") return "JSON_ARRAY";
  if (format === "arrow_stream" || format === "arrow") return "ARROW_STREAM";

  // Auto-selection heuristics
  if (format === "auto") {
    // Check for explicit hint in parameters
    if (parameters?._preferArrow === true) return "ARROW_STREAM";
    if (parameters?._preferJson === true) return "JSON_ARRAY";

    // Check limit parameter as data size hint
    const limit = parameters?.limit;
    if (typeof limit === "number" && limit > ARROW_THRESHOLD) {
      return "ARROW_STREAM";
    }

    // Check for date range queries (often large)
    if (parameters?.startDate && parameters?.endDate) {
      return "ARROW_STREAM";
    }

    return "JSON_ARRAY";
  }

  return "JSON_ARRAY";
}

// ============================================================================
// Main Hook
// ============================================================================

/**
 * Hook for fetching chart data in either JSON or Arrow format.
 * Automatically selects the best format based on query hints.
 *
 * @example
 * ```tsx
 * // Auto-select format
 * const { data, isArrow, loading } = useChartData({
 *   queryKey: "spend_data",
 *   parameters: { limit: 1000 }
 * });
 *
 * // Force Arrow format
 * const { data } = useChartData({
 *   queryKey: "big_query",
 *   format: "arrow_stream"
 * });
 * ```
 */
export function useChartData(options: UseChartDataOptions): UseChartDataResult {
  const {
    queryKey,
    parameters,
    format = "auto",
    defaults,
    transformer,
  } = options;

  // Resolve the format to use
  const resolvedFormat = useMemo(
    () => resolveFormat(format, parameters),
    [format, parameters],
  );

  const isArrowFormat = resolvedFormat === "ARROW_STREAM";

  // Fetch data using the analytics query hook
  const {
    data: rawData,
    loading,
    error,
    warehouseStatus,
  } = useAnalyticsQuery(queryKey, parameters, {
    autoStart: true,
    format: resolvedFormat,
  });

  // Convert Arrow once per result even when an inline transformer changes.
  const hasTransformer = transformer !== undefined;
  const transformerRows = useMemo((): ChartRow[] | null => {
    // useAnalyticsQuery types its result as unknown; it is rows or a Table.
    const data = rawData as ChartData | null;
    if (!data || !hasTransformer || defaults !== "v3") return null;
    if (!isArrowTable(data)) return data;
    try {
      return arrowRowsToObjects(data);
    } catch (err) {
      console.error("[useChartData] Could not read Arrow rows:", err);
      return null;
    }
  }, [rawData, hasTransformer, defaults]);

  const processedData = useMemo(() => {
    if (!rawData) return null;

    try {
      if (transformer) {
        if (defaults === "v3") {
          return transformerRows ? transformer(transformerRows) : rawData;
        }
        // The single prop accepts both callback signatures; legacy input may be a Table.
        return Reflect.apply(transformer, undefined, [rawData]);
      }
    } catch (err) {
      console.error("[useChartData] Transformer error:", err);
      return rawData;
    }

    return rawData;
  }, [rawData, transformer, transformerRows, defaults]);

  // Determine if data is empty
  const isEmpty = useMemo(() => {
    if (!processedData) return true;

    // Arrow Table - check using duck typing
    if (
      typeof processedData === "object" &&
      "numRows" in processedData &&
      typeof (processedData as Table).numRows === "number"
    ) {
      return (processedData as Table).numRows === 0;
    }

    // JSON Array
    if (Array.isArray(processedData)) {
      return processedData.length === 0;
    }

    return true;
  }, [processedData]);

  // Detect actual data type (may differ from requested if server doesn't support format)
  const isArrow = useMemo(() => {
    if (!processedData) return isArrowFormat;
    // Duck type check for Arrow Table
    return (
      typeof processedData === "object" &&
      processedData !== null &&
      "schema" in processedData &&
      "numRows" in processedData &&
      typeof (processedData as Table).getChild === "function"
    );
  }, [processedData, isArrowFormat]);

  return {
    data: processedData as ChartData | null,
    isArrow,
    loading,
    error,
    isEmpty,
    warehouseStatus,
  };
}
