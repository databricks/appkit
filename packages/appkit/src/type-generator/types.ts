/**
 * Databricks statement execution response interface for DESCRIBE QUERY /
 * DESCRIBE TABLE EXTENDED.
 *
 * A hand-written camelCase subset of the modular SDK's `StatementResponse` —
 * only the fields the type generators read. `describeAdaptive` narrows the SDK
 * response into this type directly (the sole difference is `dataArray`, which
 * the SDK types as `JsonValue[][]`; DESCRIBE cells are always string/null).
 *
 * Two result shapes matter here:
 *  - `result.dataArray` — rows already materialized as JSON arrays. Present
 *    when the warehouse returns `JSON_ARRAY` (and what every mocked test
 *    builds).
 *  - `result.attachment` — a base64-encoded Arrow IPC stream. Present when the
 *    statement runs with `format: "ARROW_STREAM"` + `disposition: "INLINE"`,
 *    which is the SDK's default disposition. The single row lands here and
 *    `dataArray` is left undefined. {@link normalizeResultRows} decodes this
 *    back into `dataArray` so downstream parsers stay shape-agnostic.
 *
 * @property statementId - the id of the statement
 * @property status - the status of the statement
 * @property manifest - result metadata; `manifest.format` echoes the wire
 *   format (`ARROW_STREAM`, `JSON_ARRAY`, ...) the warehouse chose.
 * @property result - the result; either `dataArray` (rows as
 *   `[col_name, data_type, comment]` arrays) or `attachment` (base64 Arrow IPC)
 */
export interface DatabricksStatementExecutionResponse {
  statementId: string;
  status: {
    state: string;
    error?: { errorCode?: string; message?: string };
  };
  manifest?: {
    format?: string;
  };
  result?: {
    dataArray?: (string | null)[][];
    /** Base64-encoded Arrow IPC stream (ARROW_STREAM + INLINE disposition). */
    attachment?: string;
    /**
     * Set when the result spans multiple chunks (rows exceeded INLINE's size
     * limit). Its presence means this response holds only the FIRST chunk;
     * {@link normalizeResultRows} throws rather than emit truncated types.
     */
    nextChunkIndex?: number;
    /** Companion to {@link nextChunkIndex}: link to fetch the next chunk. */
    nextChunkInternalLink?: string;
  };
}

/**
 * Map of SQL types to their corresponding marker types
 * Used to convert SQL types to their corresponding marker types
 */
export const sqlTypeToMarker: Record<string, string> = {
  // string
  STRING: "SQLStringMarker",
  BINARY: "SQLBinaryMarker",
  // boolean
  BOOLEAN: "SQLBooleanMarker",
  // numeric
  NUMERIC: "SQLNumberMarker",
  INT: "SQLNumberMarker",
  BIGINT: "SQLNumberMarker",
  TINYINT: "SQLNumberMarker",
  SMALLINT: "SQLNumberMarker",
  FLOAT: "SQLNumberMarker",
  DOUBLE: "SQLNumberMarker",
  DECIMAL: "SQLNumberMarker",
  // date/time
  DATE: "SQLDateMarker",
  TIMESTAMP: "SQLTimestampMarker",
  TIMESTAMP_NTZ: "SQLTimestampMarker",
};

/**
 * Map of SQL types to their corresponding helper function names
 * Used to generate JSDoc hints for parameters
 */
export const sqlTypeToHelper: Record<string, string> = {
  // string
  STRING: "sql.string()",
  BINARY: "sql.binary()",
  // boolean
  BOOLEAN: "sql.boolean()",
  // numeric — route each SQL type to its closest typed helper. INT/BIGINT
  // are critical for LIMIT/OFFSET; FLOAT/DOUBLE preserve precision intent;
  // NUMERIC/DECIMAL route to sql.numeric() for exact-decimal columns.
  NUMERIC: "sql.numeric()",
  DECIMAL: "sql.numeric()",
  BIGINT: "sql.bigint()",
  INT: "sql.int()",
  TINYINT: "sql.int()",
  SMALLINT: "sql.int()",
  FLOAT: "sql.float()",
  DOUBLE: "sql.double()",
  // date/time
  DATE: "sql.date()",
  TIMESTAMP: "sql.timestamp()",
  TIMESTAMP_NTZ: "sql.timestamp()",
};

/**
 * Query schema interface
 * @property name - the name of the query
 * @property type - the type of the query (string, number, boolean, object, array, etc.)
 * @property degraded - true when the schema could not be resolved and `type`
 *   is an unknown fallback. Absent when `type` came from DESCRIBE or a matching
 *   last-known-good cache entry.
 */
export interface QuerySchema {
  name: string;
  type: string;
  degraded?: boolean;
  /** Result columns from DESCRIBE QUERY; absent when the query was not described. */
  columns?: QueryColumn[];
  /**
   * Fingerprint of the SQL text the columns were described from; set whenever
   * columns are present so the metadata bundle can detect stale entries.
   */
  sqlHash?: string;
}

/** One result column of a described query, as DESCRIBE QUERY reports it. */
export interface QueryColumn {
  name: string;
  type: string;
}

/**
 * A genuine SQL error: `DESCRIBE QUERY` ran against a *reachable* warehouse and
 * the warehouse reported the statement as FAILED (bad table, syntax error,
 * incompatible type, …). Distinct from a connectivity failure (warehouse
 * unreachable), which is non-fatal and never recorded here.
 * @property name - the query name
 * @property message - the SQL error message reported by the warehouse
 */
export interface QuerySyntaxError {
  name: string;
  message: string;
}

/**
 * A non-SQL fatal error while attempting to describe a query: authentication,
 * authorization, invalid warehouse/configuration, malformed SDK request, or
 * any other setup problem that should not be treated as an offline warehouse.
 * @property name - the query name
 * @property message - the fatal error message
 */
export interface QueryFatalError {
  name: string;
  message: string;
}

/**
 * Result of describing a folder of queries.
 * @property schemas - one schema per query, in original file order. Queries that
 *   could not be described carry `result: unknown` so output stays valid.
 * @property syntaxErrors - queries whose DESCRIBE failed against a reachable
 *   warehouse (genuine SQL errors). Connectivity failures are deliberately NOT
 *   included: they degrade silently (reuse last-known-good type or emit
 *   `unknown`) so a transient outage never fails a build. Permission-denied
 *   DESCRIBEs are not included either (see `permissionErrors`).
 * @property fatalErrors - deterministic non-SQL fatal describe request failures
 *   (404/400). These still produce `result: unknown` schemas so callers can write
 *   declarations before surfacing the error.
 * @property permissionErrors - queries whose DESCRIBE the warehouse rejected for a
 *   missing grant (`INSUFFICIENT_PERMISSIONS` / `PERMISSION_DENIED`). Environmental,
 *   like a 401/403: the has-types gate reuses committed types or names the grant.
 * @property hadEnvironmentalFailure - `true` when an environmental failure occurred
 *   in blocking mode (auth, connectivity, timeouts, or other unrecognized failures).
 *   Used by {@link generateFromEntryPoint} to decide whether to apply the has-types
 *   gate. Always false in non-blocking mode.
 * @property environmentalCause - coarse cause label for the environmental failure,
 *   one of "auth" (401/403 or a denied grant), "unreachable" (connectivity), or "unavailable" (other).
 *   Only set when hadEnvironmentalFailure is true; used by the warning message.
 */
export interface QueryGenerationResult {
  schemas: QuerySchema[];
  syntaxErrors: QuerySyntaxError[];
  fatalErrors: QueryFatalError[];
  permissionErrors?: QueryFatalError[];
  hadEnvironmentalFailure?: boolean;
  environmentalCause?: "auth" | "unreachable" | "unavailable";
  /** Specific reason for the environmental failure (e.g. wait limit reached). */
  environmentalDetail?: string;
}
