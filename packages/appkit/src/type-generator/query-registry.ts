import fs from "node:fs/promises";
import path from "node:path";

import { tableFromIPC } from "apache-arrow";
import pc from "picocolors";

import { createLogger } from "../logging/logger";
import {
  extractParameters,
  getProtectedRanges,
  isInsideProtectedRange,
} from "../utils/sql-parameters";
import { CACHE_VERSION, hashSQL, loadCache, saveCache } from "./cache";
import {
  classifyBlockingFailure,
  classifyEnvironmentalCause,
  getErrorDiagnostic,
  isConnectivityError,
  isPermissionDeniedStatement,
} from "./errors";
import { decidePreflight, type PreflightMode } from "./preflight";
import { Spinner } from "./spinner";
import { type DescribeFormatMemo, describeAdaptive } from "./statement-result";
import { createTypegenWorkspaceClient } from "./typegen-client";
import {
  type DatabricksStatementExecutionResponse,
  type QueryColumn,
  type QueryFatalError,
  type QueryGenerationResult,
  type QuerySchema,
  type QuerySyntaxError,
  sqlTypeToHelper,
  sqlTypeToMarker,
} from "./types";
import {
  describeStatusTimeout,
  describeWaitTimeout,
  getWarehouseState,
  remainingWaitMs,
  resolveWarehouseWaitTimeoutMs,
  startWarehouse,
  statusRequestTimeoutMs,
  WarehouseStatusTimeoutError,
  WarehouseWaitTimeoutError,
  waitUntilRunning,
} from "./warehouse-status";

const logger = createLogger("type-generator:query-registry");

/**
 * Numeric-context patterns for positional type inference.
 * Hoisted to module scope — safe because matchAll() clones the regex internally.
 */
const NUMERIC_PATTERNS: RegExp[] = [
  /\bLIMIT\s+:([a-zA-Z_]\w*)/gi,
  /\bOFFSET\s+:([a-zA-Z_]\w*)/gi,
  /\bTOP\s+:([a-zA-Z_]\w*)/gi,
  /\bFETCH\s+FIRST\s+:([a-zA-Z_]\w*)\s+ROWS/gi,
  // V1 limitation: arithmetic operators may false-positive for date
  // expressions like `:start_date - INTERVAL '1 day'`. A smarter
  // heuristic (e.g. look-ahead for INTERVAL) is deferred to a future PR.
  /[+\-*/]\s*:([a-zA-Z_]\w*)/g,
  /:([a-zA-Z_]\w*)\s*[+\-*/]/g,
];

/**
 * Parse a raw API/SDK error into a structured code + message.
 * Handles Databricks-style JSON bodies embedded in the message string,
 * e.g. `Response from server (Bad Request) {"error_code":"...","message":"..."}`.
 */
function parseError(raw: string): { code?: string; message: string } {
  const jsonMatch = raw.match(/\{[\s\S]*\}/);
  if (jsonMatch) {
    try {
      const parsed = JSON.parse(jsonMatch[0]);
      if (parsed.error_code || parsed.message) {
        return {
          code: parsed.error_code,
          message: parsed.message || raw,
        };
      }
    } catch {
      // not valid JSON, fall through
    }
  }
  return { message: raw };
}

export { extractParameters, getProtectedRanges };

// parameters that are injected by the server
export const SERVER_INJECTED_PARAMS = ["workspaceId"];

/**
 * Generates the TypeScript type literal for query parameters from SQL.
 * Shared by both the success and failure paths.
 */
function formatParametersType(sql: string): string {
  const params = extractParameters(sql).filter(
    (p) => !SERVER_INJECTED_PARAMS.includes(p),
  );
  const paramTypes = extractParameterTypes(sql);

  return params.length > 0
    ? `{\n      ${params
        .map((p) => {
          const sqlType = paramTypes[p];
          const markerType = sqlType
            ? sqlTypeToMarker[sqlType]
            : "SQLTypeMarker";
          const helper = sqlType ? sqlTypeToHelper[sqlType] : "sql.*()";
          return `/** ${sqlType || "any"} - use ${helper} */\n      ${p}: ${markerType}`;
        })
        .join(";\n      ")};\n    }`
    : "Record<string, never>";
}

/**
 * Decode a base64 Arrow IPC attachment from a DESCRIBE QUERY response and
 * extract column metadata. Returns the same shape as rows parsed from the
 * legacy dataArray path.
 *
 * IMPORTANT: a DESCRIBE QUERY response is itself a result *table* with rows
 * shaped like `(col_name, data_type, comment)` describing the user query's
 * output schema. We must read those rows — NOT `table.schema.fields`, which
 * would describe DESCRIBE QUERY's own output (`col_name`, `data_type`,
 * `comment`) and yield bogus types for every query.
 */
function columnsFromArrowAttachment(
  attachment: string,
): Array<{ name: string; type_name: string; comment: string | undefined }> {
  const buf = Buffer.from(attachment, "base64");
  const table = tableFromIPC(buf);
  return table.toArray().map((row) => {
    const obj = row.toJSON() as {
      col_name?: unknown;
      data_type?: unknown;
      comment?: unknown;
    };
    return {
      name: typeof obj.col_name === "string" ? obj.col_name : "",
      type_name:
        typeof obj.data_type === "string"
          ? obj.data_type.toUpperCase()
          : "STRING",
      comment:
        typeof obj.comment === "string" && obj.comment !== ""
          ? obj.comment
          : undefined,
    };
  });
}

export function convertToQueryType(
  result: DatabricksStatementExecutionResponse,
  sql: string,
  queryName: string,
): { type: string; hasResults: boolean; columns: QueryColumn[] } {
  const dataRows = result.result?.dataArray || [];
  let columns = dataRows.map((row) => ({
    name: row[0] || "",
    type_name: row[1]?.toUpperCase() || "STRING",
    comment: row[2] || undefined,
  }));

  // Fallback: serverless warehouses return ARROW_STREAM format with an inline
  // base64 attachment instead of dataArray. Decode the Arrow IPC rows (the
  // DESCRIBE QUERY result table) to extract column names and types.
  if (columns.length === 0 && result.result?.attachment) {
    logger.debug("dataArray empty, decoding Arrow IPC attachment for schema");
    try {
      columns = columnsFromArrowAttachment(result.result.attachment);
    } catch (err) {
      logger.warn(
        "Failed to decode Arrow IPC attachment: %s",
        err instanceof Error ? err.message : String(err),
      );
    }
  }

  const paramsType = formatParametersType(sql);

  // generate result fields with JSDoc
  const resultFields = columns.map((column) => {
    const normalizedType = normalizeTypeName(column.type_name);
    const mappedType = typeMap[normalizedType] || "unknown";
    // validate column name is a valid identifier
    const name = /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(column.name)
      ? column.name
      : `"${column.name}"`;

    // generate comment for column
    const comment = column.comment
      ? `/** ${column.comment.replace(/\*\//g, "* /")} */\n      `
      : `/** @sqlType ${column.type_name.replace(/\*\//g, "* /")} */\n      `;

    return `${comment}${name}: ${mappedType}`;
  });

  const hasResults = resultFields.length > 0;

  const type = `{
    name: "${queryName}";
    parameters: ${paramsType};
    result: ${
      hasResults
        ? `Array<{
      ${resultFields.join(";\n      ")};
    }>`
        : "unknown"
    };
  }`;

  return {
    type,
    hasResults,
    columns: columns.map(({ name, type_name }) => ({ name, type: type_name })),
  };
}

/**
 * Used when DESCRIBE QUERY fails so the query still appears in QueryRegistry.
 * Generates a type with unknown result from SQL alone (no warehouse call).
 */
function generateUnknownResultQuery(sql: string, queryName: string): string {
  const paramsType = formatParametersType(sql);

  return `{
    name: "${queryName}";
    parameters: ${paramsType};
    result: unknown;
  }`;
}

/**
 * Degrade gracefully when DESCRIBE can't produce a fresh schema (permissions,
 * connectivity, or a warehouse that's reachable but not ready). Reuse
 * the last-good cached type when the SQL hash is unchanged, otherwise emit
 * `unknown` from SQL alone. Never persists `result: unknown`.
 */
function degradedType(
  cache: Awaited<ReturnType<typeof loadCache>>,
  queryName: string,
  sql: string,
  sqlHash: string,
): Pick<QuerySchema, "type" | "degraded" | "columns" | "sqlHash"> {
  const prior = cache.queries[queryName];
  const canReusePrior = prior?.hash === sqlHash && !prior.retry;
  return canReusePrior
    ? { type: prior.type, columns: prior.columns, sqlHash }
    : {
        type: generateUnknownResultQuery(sql, queryName),
        degraded: true,
      };
}

// Single source of truth for the `@param` type alternation, shared by
// extractParameterTypes and extractParameterDefaults so the two can't drift.
// Alternation order matters: TIMESTAMP_NTZ must precede TIMESTAMP so the regex
// engine doesn't greedy-match TIMESTAMP and leave `_NTZ` unconsumed.
const PARAM_TYPE_ALTERNATION =
  "STRING|NUMERIC|DECIMAL|BIGINT|TINYINT|SMALLINT|INT|FLOAT|DOUBLE|BOOLEAN|DATE|TIMESTAMP_NTZ|TIMESTAMP|BINARY";

export function extractParameterTypes(sql: string): Record<string, string> {
  const paramTypes: Record<string, string> = {};
  const regex = new RegExp(
    `--\\s*@param\\s+(\\w+)\\s+(${PARAM_TYPE_ALTERNATION})\\b`,
    "gi",
  );
  const matches = sql.matchAll(regex);
  for (const match of matches) {
    const [, paramName, paramType] = match;
    paramTypes[paramName] = paramType.toUpperCase();
  }

  return paramTypes;
}

export function defaultForType(sqlType: string | undefined): string {
  switch (sqlType?.toUpperCase()) {
    case "NUMERIC":
    case "DECIMAL":
    case "BIGINT":
    case "TINYINT":
    case "SMALLINT":
    case "INT":
      return "0";
    case "FLOAT":
    case "DOUBLE":
      return "0.0";
    case "STRING":
      return "''";
    case "BOOLEAN":
      return "true";
    case "DATE":
      return "'2000-01-01'";
    case "TIMESTAMP":
      return "'2000-01-01T00:00:00Z'";
    case "TIMESTAMP_NTZ":
      return "'2000-01-01T00:00:00'";
    case "BINARY":
      return "X'00'";
    default:
      return "''";
  }
}

/**
 * True when `raw` is already a single, well-formed SQL single-quoted string
 * literal — i.e. it opens and closes with `'` and every interior quote is part
 * of an escaped `''` pair. `'2024-01-01'` and `'O''Brien'` qualify;
 * `'a' OR 1=1 OR 'b'` does not (it has lone interior quotes), so it is treated
 * as raw content and re-escaped rather than trusted. A backslash also
 * disqualifies it: Databricks/Spark treats `\` as an escape inside literals (so
 * `'a\'` is unterminated), and we never trust such input — it is re-escaped.
 */
function isWellFormedStringLiteral(raw: string): boolean {
  if (raw.length < 2 || !raw.startsWith("'") || !raw.endsWith("'")) {
    return false;
  }
  const inner = raw.slice(1, -1);
  if (inner.includes("\\")) return false;
  return !inner.replace(/''/g, "").includes("'");
}

/**
 * Format a user-supplied sample value as a SQL literal for substitution into
 * the build-time DESCRIBE statement. Returns `null` when the value isn't valid
 * for its type, so the caller falls back to the safe type-based placeholder
 * instead of substituting attacker-controllable text.
 *
 * The value comes from a `.sql` file that may be shared via a template or
 * dependency, so it must not be able to inject SQL into `DESCRIBE QUERY`:
 * - string-like types are always emitted as one well-formed, fully-escaped
 *   single-quoted literal (a pre-quoted literal is kept as-is, anything else is
 *   quoted with both `\` and `'` doubled so neither can terminate the literal),
 *   so the value can never break out of the string;
 * - numeric / boolean / binary values must match a strict literal shape and are
 *   rejected (`null`) otherwise, rather than being passed through verbatim.
 */
function formatSampleValue(
  sqlType: string | undefined,
  raw: string,
): string | null {
  switch (sqlType?.toUpperCase()) {
    case "STRING":
    case "DATE":
    case "TIMESTAMP":
    case "TIMESTAMP_NTZ":
      return isWellFormedStringLiteral(raw)
        ? raw
        : `'${raw.replace(/\\/g, "\\\\").replace(/'/g, "''")}'`;
    case "NUMERIC":
    case "DECIMAL":
    case "BIGINT":
    case "TINYINT":
    case "SMALLINT":
    case "INT":
    case "FLOAT":
    case "DOUBLE":
      return /^[+-]?\d+(\.\d+)?$/.test(raw) ? raw : null;
    case "BOOLEAN":
      return /^(?:true|false)$/i.test(raw) ? raw.toLowerCase() : null;
    case "BINARY":
      return /^X'[0-9a-fA-F]*'$/i.test(raw) ? raw : null;
    default:
      return null;
  }
}

/**
 * Parse optional describe-time sample values from `@param` annotations, e.g.
 * `-- @param target_catalog STRING = main`. The value is substituted into the
 * SQL **only during DESCRIBE QUERY** so type generation can resolve queries
 * whose shape depends on a parameter value — most notably dynamic table names
 * via `IDENTIFIER(:target_catalog || '.schema.table')`, where the empty-string
 * default would otherwise produce malformed SQL. Runtime binding is unaffected:
 * the analytics plugin still binds the real parameter at execution time, so the
 * query stays portable across environments.
 *
 * Returns a map of parameter name to the formatted SQL literal to substitute.
 */
export function extractParameterDefaults(sql: string): Record<string, string> {
  const defaults: Record<string, string> = {};
  // Reuses PARAM_TYPE_ALTERNATION, then requires `= <value>` on the same line.
  // All inter-token whitespace is horizontal-only (`[^\S\r\n]`, not `\s`): `\s`
  // matches newlines, so a value-less line like `-- @param x STRING =` would let
  // `\s*=\s*(.+?)` swallow the *next* line as the sample value. Restricting to
  // same-line whitespace makes such a line simply not match, so it correctly
  // falls back to the type placeholder.
  const regex = new RegExp(
    `--[^\\S\\r\\n]*@param[^\\S\\r\\n]+(\\w+)[^\\S\\r\\n]+(${PARAM_TYPE_ALTERNATION})[^\\S\\r\\n]*=[^\\S\\r\\n]*(.+?)[^\\S\\r\\n]*$`,
    "gim",
  );
  for (const match of sql.matchAll(regex)) {
    const [, paramName, paramType, rawValue] = match;
    const formatted = formatSampleValue(paramType, rawValue);
    // A value that fails type validation is dropped, not substituted: the param
    // then falls back to the safe type-based placeholder during DESCRIBE.
    if (formatted !== null) {
      defaults[paramName] = formatted;
    }
  }
  return defaults;
}

/**
 * Replace `:param` placeholders with describe-time literals so `DESCRIBE QUERY`
 * can run without bound parameters. Resolution order per parameter:
 *   1. An explicit `-- @param name TYPE = value` sample value (wins), which lets
 *      dynamic table names via `IDENTIFIER(...)` resolve to a real table.
 *   2. Otherwise a placeholder default derived from the annotated/inferred type.
 * Placeholders inside string literals or comments are left untouched.
 */
export function substituteParametersForDescribe(sql: string): string {
  const protectedRanges = getProtectedRanges(sql);
  const annotatedTypes = extractParameterTypes(sql);
  const inferredTypes = inferParameterTypes(sql, protectedRanges);
  const parameterTypes = { ...inferredTypes, ...annotatedTypes };
  const parameterDefaults = extractParameterDefaults(sql);
  return sql.replace(
    /(?<!:):([a-zA-Z_]\w*)/g,
    (original, paramName, offset) => {
      if (isInsideProtectedRange(offset, protectedRanges)) {
        return original;
      }
      const sampleValue = parameterDefaults[paramName];
      if (sampleValue !== undefined) {
        return sampleValue;
      }
      return defaultForType(parameterTypes[paramName]);
    },
  );
}

/**
 * Append a remediation hint when a DESCRIBE failure looks like a dynamic
 * identifier that couldn't be resolved: the query calls `IDENTIFIER(...)` and
 * has at least one parameter without a describe-time sample value. These fail
 * because typegen substitutes a placeholder default (e.g. `''`) that yields a
 * malformed or non-existent table name. Steering the user to the `= value`
 * annotation turns the fatal error into a one-line fix.
 */
function withIdentifierHint(
  error: { code?: string; message: string },
  sql: string,
): { code?: string; message: string } {
  if (!/\bIDENTIFIER\s*\(/i.test(sql)) {
    return error;
  }
  const protectedRanges = getProtectedRanges(sql);
  const params = extractParameters(sql, protectedRanges);
  const defaults = extractParameterDefaults(sql);
  const unresolved = params.filter(
    (p) => !SERVER_INJECTED_PARAMS.includes(p) && defaults[p] === undefined,
  );
  if (unresolved.length === 0) {
    return error;
  }
  const example = unresolved[0];
  return {
    ...error,
    message: `${error.message}\n  Hint: this query uses IDENTIFIER() with parameter(s) ${unresolved
      .map((p) => `:${p}`)
      .join(
        ", ",
      )}. Give type generation a sample value so it can resolve the table, e.g. \`-- @param ${example} STRING = my_catalog\`. The runtime query still binds the real parameter.`,
  };
}

/**
 * Infer parameter types from positional context in SQL.
 * V1 only infers NUMERIC from patterns like LIMIT, OFFSET, TOP,
 * FETCH FIRST ... ROWS, and arithmetic operators.
 * Parameters inside string literals or SQL comments are ignored.
 */
export function inferParameterTypes(
  sql: string,
  ranges?: Array<[number, number]>,
): Record<string, string> {
  const inferred: Record<string, string> = {};
  const protectedRanges = ranges ?? getProtectedRanges(sql);

  for (const pattern of NUMERIC_PATTERNS) {
    for (const match of sql.matchAll(pattern)) {
      if (
        !isInsideProtectedRange(match.index, protectedRanges) &&
        !isInsideProtectedRange(
          match.index + match[0].length - 1,
          protectedRanges,
        )
      ) {
        inferred[match[1]] = "NUMERIC";
      }
    }
  }

  return inferred;
}

/**
 * Generate query schemas from a folder of SQL files
 * It uses DESCRIBE QUERY to get the schema without executing the query
 * @param queryFolder - the folder containing the SQL files
 * @param warehouseId - the warehouse id to use for schema analysis
 * @param options - options for the query generation
 * @param options.noCache - if true, skip the cache and regenerate all types
 * @param options.mode - preflight policy: "non-blocking" never probes the
 *   warehouse and never describes (emits cached/`unknown` types and returns
 *   immediately), "blocking" waits for a starting warehouse and starts (then
 *   waits for) a stopped one, treating only a deleted/deleting warehouse as
 *   fatal. Defaults to "non-blocking".
 * @param options.waitTimeoutMs - "blocking" only: how long to wait for the
 *   warehouse to reach RUNNING. Defaults to {@link resolveWarehouseWaitTimeoutMs}
 *   (`APPKIT_TYPEGEN_WAIT_TIMEOUT` seconds, else 5 min). When it runs out the
 *   run degrades like any environmental failure and reports the timeout in
 *   `environmentalDetail`.
 * @returns an array of query schemas
 */
export async function generateQueriesFromDescribe(
  queryFolder: string,
  warehouseId: string,
  options: {
    noCache?: boolean;
    concurrency?: number;
    mode?: PreflightMode;
    waitTimeoutMs?: number;
    /** Internal: epoch-ms deadline shared with the metric-view wait. */
    waitDeadline?: number;
  } = {},
): Promise<QueryGenerationResult> {
  const {
    noCache = false,
    concurrency: rawConcurrency = 10,
    mode = "non-blocking",
  } = options;
  const waitTimeoutMs = resolveWarehouseWaitTimeoutMs(options.waitTimeoutMs);
  const concurrency =
    typeof rawConcurrency === "number" && Number.isFinite(rawConcurrency)
      ? Math.max(1, Math.floor(rawConcurrency))
      : 10;

  // read all query files and cache in parallel. A metric-views/database-only
  // project has no config/queries folder: that means no queries, not an error.
  const [allFiles, cache] = await Promise.all([
    fs.readdir(queryFolder).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return [];
      throw error;
    }),
    noCache
      ? ({ version: CACHE_VERSION, queries: {} } as Awaited<
          ReturnType<typeof loadCache>
        >)
      : loadCache(),
  ]);

  const files = new Set(allFiles);
  const queryFiles = allFiles.filter((file) => {
    if (!file.endsWith(".sql")) return false;
    const oboFile = `${file.slice(0, -4)}.obo.sql`;
    if (!file.endsWith(".obo.sql") && files.has(oboFile)) {
      logger.warn(
        `Both ${oboFile} and ${file} found for query ${file.slice(0, -4)}. Using ${oboFile}.`,
      );
      return false;
    }
    return true;
  });
  logger.debug("Found %d SQL queries", queryFiles.length);

  const client = createTypegenWorkspaceClient();
  const spinner = new Spinner();

  // Read all SQL files in parallel
  const sqlContents = await Promise.all(
    queryFiles.map((file) => fs.readFile(path.join(queryFolder, file), "utf8")),
  );

  const startTime = performance.now();

  // Phase 1: Check cache, separate cached vs uncached
  const cachedResults: Array<{ index: number; schema: QuerySchema }> = [];
  const uncachedQueries: Array<{
    index: number;
    queryName: string;
    sql: string;
    sqlHash: string;
    cleanedSql: string;
  }> = [];
  const logEntries: Array<{
    queryName: string;
    status: "HIT" | "MISS";
    // Absent for clean hits/misses. "syntax" = bad SQL on a reachable warehouse;
    // "connectivity" = environmental failure; "empty" = described but no columns;
    // "fatal" = non-SQL setup/request failure surfaced after .d.ts emission;
    // "denied" = DESCRIBE refused for a missing grant.
    kind?: "syntax" | "connectivity" | "denied" | "empty" | "fatal";
    error?: { code?: string; message: string };
  }> = [];

  for (let i = 0; i < queryFiles.length; i++) {
    const file = queryFiles[i];
    const rawName = path.basename(file, ".sql");
    const queryName = normalizeQueryName(rawName);

    const sql = sqlContents[i];
    const sqlHash = hashSQL(sql);

    const cached = cache.queries[queryName];
    // An entry without columns predates them: describe again to fill the metadata bundle.
    if (cached && cached.hash === sqlHash && !cached.retry && cached.columns) {
      cachedResults.push({
        index: i,
        schema: {
          name: queryName,
          type: cached.type,
          columns: cached.columns,
          sqlHash: cached.hash,
        },
      });
      logEntries.push({ queryName, status: "HIT" });
    } else {
      const protectedRanges = getProtectedRanges(sql);
      const annotatedTypes = extractParameterTypes(sql);
      const inferredTypes = inferParameterTypes(sql, protectedRanges);
      const parameterTypes = { ...inferredTypes, ...annotatedTypes };
      // substituteParametersForDescribe applies `-- @param name TYPE = value`
      // sample values (e.g. for IDENTIFIER table names) ahead of type defaults;
      // parameterDefaults is recomputed here only to skip them in the warn loop.
      const parameterDefaults = extractParameterDefaults(sql);
      const sqlWithDefaults = substituteParametersForDescribe(sql);

      // Warn about unresolved parameters
      const allParams = extractParameters(sql, protectedRanges);
      for (const param of allParams) {
        if (SERVER_INJECTED_PARAMS.includes(param)) continue;
        if (parameterDefaults[param]) continue;
        if (parameterTypes[param]) continue;
        logger.warn(
          '%s: parameter ":%s" has no type annotation or inference. Add %s to the query file.',
          queryFiles[i],
          param,
          `-- @param ${param} <TYPE>`,
        );
      }

      const cleanedSql = sqlWithDefaults.trim().replace(/;\s*$/, "");
      uncachedQueries.push({ index: i, queryName, sql, sqlHash, cleanedSql });
    }
  }

  // Phase 2: Execute all uncached DESCRIBE calls in parallel
  type DescribeResult =
    | {
        // Described successfully with a result schema — the only case we cache.
        status: "ok";
        index: number;
        schema: QuerySchema;
        cacheEntry: {
          hash: string;
          type: string;
          retry: boolean;
          columns: QueryColumn[];
        };
      }
    | {
        // Reachable warehouse ran DESCRIBE and rejected the statement — a
        // genuine SQL error. Eligible to fail the build; never cached.
        status: "syntax";
        index: number;
        schema: QuerySchema;
        error: { code?: string; message: string };
      }
    | {
        // Reachable warehouse rejected DESCRIBE for a missing grant (the build
        // identity is not the runtime viewer). Environmental; never cached.
        status: "denied";
        index: number;
        schema: QuerySchema;
        error: { code?: string; message: string };
      }
    | {
        // DESCRIBE succeeded but returned no columns — soft `unknown`. Not a
        // failure, not cached, retried next run.
        status: "empty";
        index: number;
        schema: QuerySchema;
      }
    | {
        // Warehouse reachable but returned a non-terminal state (PENDING/
        // RUNNING) with no rows — stopped/cold-starting/busy. Degrade like a
        // transient outage (reuse cache or `unknown`); not cached, not empty.
        status: "unavailable";
        index: number;
        schema: QuerySchema;
      };

  const freshResults: Array<{ index: number; schema: QuerySchema }> = [];
  // Genuine SQL errors (reachable warehouse). Connectivity failures are NOT
  // recorded here — they degrade silently so a transient outage isn't fatal.
  const syntaxErrors: QuerySyntaxError[] = [];
  // Deterministic fatal errors only (404/400). Environmental failures are
  // tracked separately below.
  const fatalErrors: QueryFatalError[] = [];
  const permissionErrors: QueryFatalError[] = [];
  // Track whether an environmental failure occurred in blocking mode (for the
  // has-types gate in generateFromEntryPoint), plus its coarse cause so the
  // gate's warning can say why generation fell back to committed types.
  let hadEnvironmentalFailure = false;
  let environmentalCause: "auth" | "unreachable" | "unavailable" | undefined;
  // Human-readable reason for the environmental failure, when there is a more
  // specific one than the coarse cause (e.g. the wait limit ran out).
  let environmentalDetail: string | undefined;

  if (uncachedQueries.length > 0) {
    // One-time warehouse preflight (before issuing any DESCRIBE). A single
    // warehouses.get classifies the warehouse so we can skip the whole describe
    // batch when it can't serve this run, instead of letting every query fail
    // (and re-fail next run). Reuses this file's degrade/classify helpers so a
    // not-ready warehouse degrades exactly like a per-query outage.
    let decision: ReturnType<typeof decidePreflight> = "proceed";
    let fatalMessage = "";
    // Track whether an environmental failure occurred so the caller's has-types
    // gate can decide crash-vs-fall-back.
    let isEnvironmental = false;
    if (mode === "non-blocking") {
      // `non-blocking` never describes and must make ZERO warehouse round-trips:
      // skip the probe entirely (no getWarehouseState) and go straight to
      // degradeAll. A foreground/one-shot run can't describe in the background,
      // so it emits best-available types (reused cache or `unknown`) and returns
      // now.
      decision = "degradeAll";
    } else {
      try {
        const state = await getWarehouseState(client, warehouseId, {
          timeoutMs: statusRequestTimeoutMs(
            remainingWaitMs(waitTimeoutMs, options.waitDeadline),
          ),
        });
        decision = decidePreflight(state, mode);
        if (decision === "fatal") {
          // DELETED/DELETING is state-based and environmental.
          fatalMessage = `warehouse ${warehouseId} is ${state}`;
          isEnvironmental = true;
          environmentalCause = "unavailable";
        }
        if (decision === "startWaitProceed") {
          // Stopped/stopping warehouse: nudge it out of the stopped state, then
          // poll to RUNNING. treatStoppedAsTransient rides out the stale
          // pre-start STOPPED/STOPPING reading the start hasn't propagated past
          // yet — only DELETED/DELETING (or the deadline) ends the wait early.
          await startWarehouse(client, warehouseId, {
            timeoutMs: statusRequestTimeoutMs(
              remainingWaitMs(waitTimeoutMs, options.waitDeadline),
            ),
          });
          const final = await waitUntilRunning(client, warehouseId, {
            maxMs: remainingWaitMs(waitTimeoutMs, options.waitDeadline),
            treatStoppedAsTransient: true,
            lastKnownState: state,
          });
          if (final === "RUNNING") {
            decision = "proceed";
          } else {
            decision = "fatal";
            fatalMessage = `warehouse ${warehouseId} did not reach RUNNING (now ${final})`;
            isEnvironmental = true; // DELETED/DELETING or timeout is environmental
            environmentalCause = "unavailable";
          }
        }
        if (decision === "waitThenProceed") {
          const final = await waitUntilRunning(client, warehouseId, {
            maxMs: remainingWaitMs(waitTimeoutMs, options.waitDeadline),
            lastKnownState: state,
          });
          if (final === "RUNNING") {
            decision = "proceed";
          } else {
            decision = "fatal";
            fatalMessage = `warehouse ${warehouseId} did not reach RUNNING (now ${final})`;
            isEnvironmental = true; // DELETED/DELETING or timeout is environmental
            environmentalCause = "unavailable";
          }
        }
      } catch (err) {
        if (err instanceof WarehouseWaitTimeoutError) {
          // The wait limit ran out with the warehouse still not RUNNING. This is
          // environmental: the has-types gate falls back to committed types or
          // fails with this detail.
          decision = "degradeAll";
          isEnvironmental = true;
          environmentalCause = "unavailable";
          environmentalDetail = describeWaitTimeout(err, waitTimeoutMs);
        } else if (err instanceof WarehouseStatusTimeoutError) {
          // The warehouse API itself didn't answer in time: same handling.
          decision = "degradeAll";
          isEnvironmental = true;
          environmentalCause = "unavailable";
          environmentalDetail = describeStatusTimeout(err);
        } else if (isConnectivityError(err)) {
          // Warehouse unreachable (transient outage): degrade rather than fail —
          // never fail a build on a blip. Still environmental, so the caller's
          // has-types gate decides warn-and-fall-back (committed types present)
          // vs crash (fresh checkout with nothing to fall back to).
          decision = "degradeAll";
          isEnvironmental = true;
          environmentalCause = "unreachable";
        } else {
          const classification = classifyBlockingFailure(err);
          if (classification === "deterministic") {
            decision = "fatal";
            fatalMessage = `warehouse ${warehouseId}: ${getErrorDiagnostic(err)}`;
          } else {
            decision = "degradeAll";
            isEnvironmental = true;
            environmentalCause = classifyEnvironmentalCause(err);
          }
        }
      }
    }

    if (mode === "blocking" && decision !== "proceed" && isEnvironmental) {
      hadEnvironmentalFailure = true;
    }

    if (decision !== "proceed") {
      // degradeAll or fatal: skip DESCRIBE entirely. Every uncached query gets a
      // degraded schema (reused cache or `unknown`); fatal additionally records
      // a fatalError per query so the caller fails the build after writing. Only
      // deterministic fatals are recorded; environmental degradations go silent
      // so the has-types gate can decide.
      const kind =
        decision === "fatal" && !isEnvironmental ? "fatal" : "connectivity";
      for (const { index, queryName, sql, sqlHash } of uncachedQueries) {
        freshResults.push({
          index,
          schema: {
            name: queryName,
            ...degradedType(cache, queryName, sql, sqlHash),
          },
        });
        if (decision === "fatal" && !isEnvironmental) {
          // Only deterministic fatals record an error; environmental failures
          // degrade silently for the has-types gate.
          fatalErrors.push({ name: queryName, message: fatalMessage });
          logEntries.push({
            queryName,
            status: "MISS",
            kind,
            error: { message: fatalMessage },
          });
        } else {
          logEntries.push({ queryName, status: "MISS", kind });
        }
      }
    } else {
      let completed = 0;
      const total = uncachedQueries.length;
      spinner.start(
        `Describing ${total} ${total === 1 ? "query" : "queries"} (0/${total})`,
      );

      // Shared across this run's DESCRIBE QUERY calls: discover the warehouse's
      // result format once, then reuse it.
      const describeFormat: DescribeFormatMemo = {};

      const describeOne = async ({
        index,
        queryName,
        sql,
        sqlHash,
        cleanedSql,
      }: (typeof uncachedQueries)[number]): Promise<DescribeResult> => {
        // describeAdaptive negotiates the result format with the warehouse
        // (JSON_ARRAY for standard DBSQL, ARROW_STREAM for Reyden) and returns
        // an already-normalized response, so the state classification below
        // reads it directly.
        const result = await describeAdaptive(
          client,
          `DESCRIBE QUERY ${cleanedSql}`,
          warehouseId,
          describeFormat,
        );

        completed++;
        spinner.update(
          `Describing ${total} ${total === 1 ? "query" : "queries"} (${completed}/${total})`,
        );

        logger.debug(
          "DESCRIBE result for %s: state=%s, rows=%d, hasAttachment=%s",
          queryName,
          result.status.state,
          result.result?.dataArray?.length ?? 0,
          !!result.result?.attachment,
        );

        if (result.status.state === "FAILED") {
          const sqlError =
            result.status.error?.message || "Query execution failed";
          // The warehouse ran DESCRIBE and the statement failed: a missing grant
          // degrades like a 401/403; anything else is a genuine SQL error.
          if (isPermissionDeniedStatement(result.status.error)) {
            return {
              status: "denied",
              index,
              schema: {
                name: queryName,
                ...degradedType(cache, queryName, sql, sqlHash),
              },
              error: parseError(sqlError),
            };
          }
          // The failure is surfaced once, formatted, by the aggregated
          // TypegenSyntaxError (and the summary table) — don't also log the raw
          // message here or every SQL error prints twice in dev.
          const type = generateUnknownResultQuery(sql, queryName);
          return {
            status: "syntax",
            index,
            schema: { name: queryName, type, degraded: true },
            error: withIdentifierHint(parseError(sqlError), sql),
          };
        }

        if (result.status.state !== "SUCCEEDED") {
          // Non-terminal state (PENDING/RUNNING) with no result rows: the
          // warehouse is reachable but not ready (stopped, cold-starting, or
          // busy). Degrade like a transient outage — reuse the last-good cached
          // type when the SQL is unchanged, else emit `unknown`. Never "empty":
          // treating this as empty would emit `result: unknown` AND discard the
          // good cached type, silently throwing away working types.
          return {
            status: "unavailable",
            index,
            schema: {
              name: queryName,
              ...degradedType(cache, queryName, sql, sqlHash),
            },
          };
        }

        const { type, hasResults, columns } = convertToQueryType(
          result,
          sql,
          queryName,
        );
        if (!hasResults) {
          // Described, but no result columns. Emit `unknown` and retry next run;
          // do not cache (we never persist `result: unknown`).
          return {
            status: "empty",
            index,
            schema: { name: queryName, type, degraded: true },
          };
        }
        return {
          status: "ok",
          index,
          schema: { name: queryName, type, columns, sqlHash },
          cacheEntry: { hash: sqlHash, type, retry: false, columns },
        };
      };

      // Process in chunks, saving cache after each chunk
      const processBatchResults = (
        settled: PromiseSettledResult<DescribeResult>[],
        batchOffset: number,
      ) => {
        for (let i = 0; i < settled.length; i++) {
          const entry = settled[i];
          const { queryName } = uncachedQueries[batchOffset + i];

          if (entry.status === "fulfilled") {
            const res = entry.value;
            freshResults.push({ index: res.index, schema: res.schema });

            if (res.status === "ok") {
              // Only a successful describe with a result schema is cached.
              cache.queries[queryName] = res.cacheEntry;
              logEntries.push({ queryName, status: "MISS" });
            } else if (res.status === "syntax") {
              // Genuine SQL error — record it for the caller's prod/dev gate.
              // Not cached: re-described next run so a fixed query recovers.
              syntaxErrors.push({
                name: queryName,
                message: res.error.message,
              });
              logEntries.push({
                queryName,
                status: "MISS",
                kind: "syntax",
                error: res.error,
              });
            } else if (res.status === "denied") {
              if (mode === "blocking") {
                hadEnvironmentalFailure = true;
                environmentalCause = environmentalCause ?? "auth";
              }
              // One line: the warehouse message wraps after "Insufficient privileges:".
              permissionErrors.push({
                name: queryName,
                message: res.error.message.replace(/\s+/g, " "),
              });
              logEntries.push({
                queryName,
                status: "MISS",
                kind: "denied",
                error: res.error,
              });
            } else if (res.status === "empty") {
              // status === "empty": described, no columns. Soft unknown, not cached.
              logEntries.push({ queryName, status: "MISS", kind: "empty" });
            } else {
              // status === "unavailable": non-terminal DESCRIBE (warehouse
              // stopped/cold-starting/busy). Degrade like a transient outage:
              // tag OFFLINE, count as degraded, never cache.
              if (mode === "blocking") {
                hadEnvironmentalFailure = true;
                environmentalCause = environmentalCause ?? "unavailable";
              }
              logEntries.push({
                queryName,
                status: "MISS",
                kind: "connectivity",
              });
            }
          } else {
            // executeStatement rejected without a normal StatementExecution result.
            // executeStatement rejected — the statement never ran. Degrade by
            // default (connectivity, auth/permission, SDK/config); the has-types
            // gate reuses committed types, or crashes a fresh checkout with
            // nothing to fall back to. Only the deny-list below — deterministic
            // client errors — stays fatal. (Bad SQL is a *ran-and-failed*
            // statement, handled by the syntax-error branch above, not here.)
            completed++;
            spinner.update(
              `Describing ${total} ${total === 1 ? "query" : "queries"} (${completed}/${total})`,
            );

            const { sql, sqlHash, index } = uncachedQueries[batchOffset + i];
            const reason = getErrorDiagnostic(entry.reason);
            const error = parseError(reason);
            const priorEntry = cache.queries[queryName];
            const canReusePrior =
              priorEntry?.hash === sqlHash && !priorEntry.retry;
            const degraded = degradedType(cache, queryName, sql, sqlHash);
            freshResults.push({
              index,
              schema: { name: queryName, ...degraded },
            });

            if (classifyBlockingFailure(entry.reason) === "deterministic") {
              // Deny-list: a bad/typo'd warehouse id (404) or a malformed
              // request (400) is a config error — surface it so users fix it.
              fatalErrors.push({ name: queryName, message: error.message });
              logEntries.push({
                queryName,
                status: "MISS",
                kind: "fatal",
                error,
              });
              continue;
            }

            // Not on the deny-list: degrade so the has-types gate can reuse
            // committed types, exactly as the preflight branch above does. This
            // covers connectivity blips and build-time auth/permission gaps (the
            // build runs as a different principal than the app's runtime
            // on-behalf-of user), which must not fail a deploy when committed
            // types exist.
            if (mode === "blocking") {
              hadEnvironmentalFailure = true;
              environmentalCause =
                environmentalCause ?? classifyEnvironmentalCause(entry.reason);
            }

            logger.warn(
              "DESCRIBE degraded for %s (%s): %s — %s",
              queryName,
              classifyEnvironmentalCause(entry.reason),
              reason,
              canReusePrior
                ? "reusing last cached type"
                : "emitting unknown (no matching cache)",
            );
            logEntries.push({
              queryName,
              status: "MISS",
              kind: "connectivity",
              error,
            });
          }
        }
      };

      if (uncachedQueries.length > concurrency) {
        for (let b = 0; b < uncachedQueries.length; b += concurrency) {
          const batch = uncachedQueries.slice(b, b + concurrency);
          const batchResults = await Promise.allSettled(batch.map(describeOne));
          processBatchResults(batchResults, b);
          await saveCache(cache);
        }
      } else {
        const settled = await Promise.allSettled(
          uncachedQueries.map(describeOne),
        );
        processBatchResults(settled, 0);
        await saveCache(cache);
      }

      spinner.stop("");
    }
  }

  const elapsed = ((performance.now() - startTime) / 1000).toFixed(2);

  // Print formatted table
  if (logEntries.length > 0) {
    const maxNameLen = Math.max(...logEntries.map((e) => e.queryName.length));
    const separator = pc.dim("─".repeat(50));
    console.log("");
    console.log(
      `  ${pc.bold("Typegen Queries")} ${pc.dim(`(${logEntries.length})`)}`,
    );
    console.log(`  ${separator}`);
    for (const entry of logEntries) {
      let tag: string;
      switch (entry.kind) {
        case "syntax":
          tag = pc.bold(pc.red("SQL ERR"));
          break;
        case "connectivity":
          tag = pc.bold(pc.yellow("OFFLINE"));
          break;
        case "denied":
          tag = pc.bold(pc.yellow("DENIED "));
          break;
        case "empty":
          tag = pc.dim("EMPTY  ");
          break;
        case "fatal":
          tag = pc.bold(pc.red("FATAL "));
          break;
        default:
          tag =
            entry.status === "HIT"
              ? `cache ${pc.bold(pc.green("HIT  "))}`
              : `cache ${pc.bold(pc.yellow("MISS "))}`;
      }
      const rawName = entry.queryName.padEnd(maxNameLen);
      // Only genuine SQL errors are struck through. Connectivity/denied/empty kept
      // a usable type (reused or unknown), so they read as degraded, not broken.
      const name =
        entry.kind === "syntax" || entry.kind === "fatal"
          ? pc.dim(pc.strikethrough(rawName))
          : rawName;
      const errorCode = entry.error?.message.match(/\[([^\]]+)\]/)?.[1];
      const reason = errorCode ? `  ${pc.dim(errorCode)}` : "";
      console.log(`  ${tag}  ${name}${reason}`);
    }
    const newCount = logEntries.filter(
      (e) => e.status === "MISS" && !e.kind,
    ).length;
    const cacheCount = logEntries.filter((e) => e.status === "HIT").length;
    const syntaxCount = logEntries.filter((e) => e.kind === "syntax").length;
    const offlineCount = logEntries.filter(
      (e) => e.kind === "connectivity",
    ).length;
    const deniedCount = logEntries.filter((e) => e.kind === "denied").length;
    const emptyCount = logEntries.filter((e) => e.kind === "empty").length;
    const fatalCount = logEntries.filter((e) => e.kind === "fatal").length;
    console.log(`  ${separator}`);
    const parts = [`${newCount} new`, `${cacheCount} from cache`];
    if (syntaxCount > 0)
      parts.push(
        `${syntaxCount} SQL ${syntaxCount === 1 ? "error" : "errors"}`,
      );
    if (offlineCount > 0) parts.push(`${offlineCount} degraded`);
    if (deniedCount > 0) parts.push(`${deniedCount} denied`);
    if (emptyCount > 0) parts.push(`${emptyCount} empty`);
    if (fatalCount > 0)
      parts.push(
        `${fatalCount} fatal ${fatalCount === 1 ? "error" : "errors"}`,
      );
    console.log(`  ${parts.join(", ")}. ${pc.dim(`${elapsed}s`)}`);
    console.log("");
  }

  // Merge and sort by original file index for deterministic output
  const schemas = [...cachedResults, ...freshResults]
    .sort((a, b) => a.index - b.index)
    .map((r) => r.schema);

  return {
    schemas,
    syntaxErrors,
    fatalErrors,
    permissionErrors,
    hadEnvironmentalFailure,
    environmentalCause: hadEnvironmentalFailure
      ? environmentalCause
      : undefined,
    environmentalDetail: hadEnvironmentalFailure
      ? environmentalDetail
      : undefined,
  };
}

/**
 * Normalize query name by removing the .obo extension
 * @param queryName - the query name to normalize
 * @returns the normalized query name
 */
function normalizeQueryName(fileName: string): string {
  return fileName.replace(/\.obo$/, "");
}

/**
 * Normalize SQL type name by removing parameters/generics
 * Examples:
 *   DECIMAL(38,6) -> DECIMAL
 *   ARRAY<STRING> -> ARRAY
 *   MAP<STRING,INT> -> MAP
 *   STRUCT<name:STRING> -> STRUCT
 *   INTERVAL DAY TO SECOND -> INTERVAL
 *   GEOGRAPHY(4326) -> GEOGRAPHY
 */
export function normalizeTypeName(typeName: string): string {
  return typeName
    .replace(/\(.*\)$/, "") // remove (p, s) eg: DECIMAL(38,6) -> DECIMAL
    .replace(/<.*>$/, "") // remove <T> eg: ARRAY<STRING> -> ARRAY
    .split(" ")[0]; // take first word eg: INTERVAL DAY TO SECOND -> INTERVAL
}

/** Type Map for Databricks data types to JavaScript types */
const typeMap: Record<string, string> = {
  // string types
  STRING: "string",
  BINARY: "string",
  // boolean
  BOOLEAN: "boolean",
  // numeric types
  TINYINT: "number",
  SMALLINT: "number",
  INT: "number",
  BIGINT: "number",
  FLOAT: "number",
  DOUBLE: "number",
  DECIMAL: "number",
  // date/time types
  DATE: "string",
  TIMESTAMP: "string",
  TIMESTAMP_NTZ: "string",
  INTERVAL: "string",
  // complex types
  ARRAY: "unknown[]",
  MAP: "Record<string, unknown>",
  STRUCT: "Record<string, unknown>",
  OBJECT: "Record<string, unknown>",
  VARIANT: "unknown",
  // spatial types
  GEOGRAPHY: "unknown",
  GEOMETRY: "unknown",
  // null type
  VOID: "null",
};
