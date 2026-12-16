import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";

import dotenv from "dotenv";
import pc from "picocolors";

import { METRIC_METADATA_FILE } from "../../../shared/src/schemas/metric-metadata-bundle";
import { QUERY_METADATA_FILE } from "../../../shared/src/schemas/query-metadata-bundle";
import { createLogger } from "../logging/logger";
import type { WorkspaceClient } from "../workspace-client";
import {
  isRevivableMetricCacheEntry,
  loadCache,
  type MetricCacheEntry,
  metricCacheHash,
  saveCache,
} from "./cache";
import {
  classifyBlockingFailure,
  classifyEnvironmentalCause,
  getErrorDiagnostic,
  isConnectivityError,
} from "./errors";
import {
  migrateProjectConfig,
  removeOldGeneratedTypes,
  resolveProjectRoot,
} from "./migration";
import { readMetricConfig, resolveMetricConfig } from "./mv-registry/config";
import { createWorkspaceDescribeFetcher } from "./mv-registry/describe";
import {
  buildMetricMetadataBundle,
  generateMetricTypeDeclarations,
} from "./mv-registry/render-types";
import { emptyMetricSchema, syncMetrics } from "./mv-registry/sync";
import type {
  DescribeFetcher,
  MetricColumnMetadata,
  MetricLane,
  MetricSchema,
  MetricSyncFailure,
  MetricSyncResult,
} from "./mv-registry/types";
import { decidePreflight, type PreflightMode } from "./preflight";
import { generateQueriesFromDescribe } from "./query-registry";
import {
  buildQueryMetadataBundle,
  generateQueryTypeDeclarations,
} from "./render-query-types";
import { generateServingTypes as generateServingTypesImpl } from "./serving/generator";
import { createTypegenWorkspaceClient } from "./typegen-client";
import type { QueryFatalError, QuerySchema, QuerySyntaxError } from "./types";
import {
  describeStatusTimeout,
  describeWaitTimeout,
  getWarehouseState,
  remainingWaitMs,
  resolveWarehouseWaitTimeoutMs,
  startWarehouse,
  statusRequestTimeoutMs,
  WAREHOUSE_UNAVAILABLE_CODE,
  WAREHOUSE_WAIT_TIMEOUT_ENV,
  type WarehouseState,
  WarehouseStatusTimeoutError,
  WarehouseWaitTimeoutError,
  waitUntilRunning,
} from "./warehouse-status";

dotenv.config();

const logger = createLogger("type-generator");

function determineWarningMessage(
  cause: "auth" | "unreachable" | "unavailable" | "denied",
  warehouseId: string,
  detail?: string,
  keptFiles: string[] = [],
): string {
  const causeLabel =
    cause === "auth"
      ? "auth blocked"
      : cause === "unreachable"
        ? "warehouse unreachable"
        : "warehouse unavailable";
  // Use a stable prefix for greppability and CI log matching.
  const base =
    cause === "denied"
      ? `AppKit typegen: using committed types — warehouse ${warehouseId} denied DESCRIBE: the build identity lacks a Unity Catalog grant; grant it or regenerate the types as a user with access`
      : `AppKit typegen: using committed types — warehouse ${warehouseId} ${causeLabel}; please check warehouse status and retry`;
  if (!detail) return base;
  const kept =
    keptFiles.length > 0 ? `; kept existing ${keptFiles.join(", ")}` : "";
  return `${base} (${detail}${kept})`;
}

type TypegenFailure = QuerySyntaxError | QueryFatalError;

function plural(count: number, singular: string, pluralForm = `${singular}s`) {
  return count === 1 ? singular : pluralForm;
}

function isQueryDegraded(schema: QuerySchema): boolean {
  return schema.degraded === true;
}

function hasAnyDegradedMetrics(schemas: MetricSchema[]): boolean {
  return schemas.some((s) => s.degraded === true);
}

function formatFailureRows(
  label: string,
  queries: TypegenFailure[],
  color: (value: string) => string,
) {
  if (queries.length === 0) return [];

  // Group by message so a shared failure — e.g. a warehouse-level fatal that
  // hits every query identically — prints once instead of repeating per row.
  const byMessage = new Map<string, string[]>();
  for (const { name, message } of queries) {
    const names = byMessage.get(message);
    if (names) names.push(name);
    else byMessage.set(message, [name]);
  }

  const maxNameLen = Math.max(...queries.map((query) => query.name.length));
  const tag = color(label.padEnd(7));
  const rows: string[] = [];
  for (const [message, names] of byMessage) {
    if (names.length === 1) {
      rows.push(
        `  ${tag}  ${pc.bold(names[0].padEnd(maxNameLen))}  ${pc.dim(message)}`,
      );
      continue;
    }
    // Shared message → print it once, then list the affected query names.
    rows.push(
      `  ${tag}  ${pc.dim(message)} ${pc.dim(`(${names.length} ${plural(names.length, "query", "queries")})`)}`,
    );
    rows.push(
      `           ${names.map((name) => pc.bold(name)).join(pc.dim(", "))}`,
    );
  }
  return rows;
}

function formatTypegenFailureMessage(options: {
  syntaxErrors: QuerySyntaxError[];
  fatalErrors?: QueryFatalError[];
  warehouseId?: string;
  title: string;
  causes: string[];
  nextStep: string;
  /** Replaces the default "N queries could not be described" summary lines. */
  summary?: string[];
}) {
  const { syntaxErrors, fatalErrors = [], warehouseId, title } = options;
  const total = syntaxErrors.length + fatalErrors.length;
  const separator = pc.dim("─".repeat(60));
  const warehouse = warehouseId
    ? ` against ${pc.dim(`warehouse ${warehouseId}`)}`
    : "";
  const summary = options.summary ?? [
    `${title}: ${total} ${plural(total, "query", "queries")} could not be described${warehouse}.`,
    `AppKit wrote generated types with ${pc.bold("result: unknown")} for the failed ${plural(total, "query", "queries")}.`,
  ];

  return [
    `  ${pc.bold(pc.red("Type generation failed"))}`,
    `  ${separator}`,
    ...summary.map((line) => `  ${line}`),
    "",
    ...formatFailureRows("SQL ERR", syntaxErrors, pc.red),
    ...(syntaxErrors.length > 0 && fatalErrors.length > 0 ? [""] : []),
    ...formatFailureRows("FATAL", fatalErrors, pc.red),
    "",
    `  ${pc.bold("Common causes")}`,
    ...options.causes.map((cause) => `  - ${cause}`),
    "",
    `  ${pc.bold("Next step")}`,
    `  ${options.nextStep}`,
  ].join("\n");
}

/**
 * Thrown when one or more queries fail `DESCRIBE QUERY` against a *reachable*
 * warehouse — i.e. genuine SQL errors (bad table, syntax, incompatible type),
 * as opposed to a connectivity failure (warehouse unreachable), which degrades
 * silently. Whether this is fatal is the caller's decision: the Vite plugin and
 * CLI fail the build in production and warn-only in development.
 */
export class TypegenSyntaxError extends Error {
  readonly queries: QuerySyntaxError[];
  readonly fatalQueries: QueryFatalError[];

  constructor(
    queries: QuerySyntaxError[],
    warehouseId?: string,
    fatalQueries: QueryFatalError[] = [],
  ) {
    super(
      formatTypegenFailureMessage({
        syntaxErrors: queries,
        fatalErrors: fatalQueries,
        warehouseId,
        title: "DESCRIBE QUERY failed",
        causes: [
          "SQL syntax errors",
          "missing tables or views",
          "warehouse format incompatibilities",
        ],
        nextStep: warehouseId
          ? `Run each SQL ERR query directly in a Databricks SQL editor against warehouse ${pc.bold(warehouseId)}.`
          : "Run each SQL ERR query directly in a Databricks SQL editor.",
      }),
    );
    this.name = "TypegenSyntaxError";
    this.queries = queries;
    this.fatalQueries = fatalQueries;
  }
}

/**
 * Thrown when DESCRIBE QUERY could not be requested because of a non-SQL fatal
 * setup/request problem, such as missing permissions, invalid warehouse IDs, or
 * malformed SDK configuration. Like TypegenSyntaxError, this is thrown only
 * after the declaration file has been written with `result: unknown` entries.
 *
 * Also thrown, with `code: "warehouse_unavailable"`, when `--wait` ran out of
 * time waiting for the warehouse and there are no committed types to keep (see
 * {@link warehouseUnavailableError}).
 */
export class TypegenFatalError extends Error {
  readonly queries: QueryFatalError[];
  /** Machine-readable reason, when there is one (e.g. `warehouse_unavailable`). */
  readonly code?: string;

  constructor(
    queries: QueryFatalError[],
    warehouseId?: string,
    format?: {
      code?: string;
      summary: string[];
      causes: string[];
      nextStep: string;
    },
  ) {
    super(
      formatTypegenFailureMessage({
        syntaxErrors: [],
        fatalErrors: queries,
        warehouseId,
        title: "DESCRIBE QUERY could not be requested",
        summary: format?.summary,
        causes: format?.causes ?? [
          "missing warehouse permissions",
          "invalid warehouse ID",
          "authentication failure",
          "SDK configuration errors",
        ],
        nextStep:
          format?.nextStep ??
          (warehouseId
            ? `Verify access to warehouse ${pc.bold(warehouseId)} and rerun type generation.`
            : "Verify warehouse access and rerun type generation."),
      }),
    );
    this.name = "TypegenFatalError";
    this.queries = queries;
    this.code = format?.code;
  }
}

/**
 * The `--wait` failure for a warehouse that didn't reach RUNNING within the
 * wait limit when no committed types exist to fall back on.
 */
function warehouseUnavailableError(
  warehouseId: string,
  detail: string,
  missingFiles: string[],
  skippedFiles: string[],
): TypegenFatalError {
  return new TypegenFatalError(
    [
      {
        name: "type-generator",
        message: `${detail}; no committed types to fall back on (missing: ${missingFiles.join(", ")})`,
      },
    ],
    warehouseId,
    {
      code: WAREHOUSE_UNAVAILABLE_CODE,
      summary: [
        `Warehouse ${pc.bold(warehouseId)} was not ready in time, and there are no committed types to use instead.`,
        `Not written: ${skippedFiles.join(", ")}.`,
      ],
      causes: [
        "the warehouse is still starting (slow cold start, capacity, or a stuck start)",
        "the warehouse was stopped and did not finish starting within the limit",
      ],
      nextStep: `Check warehouse ${pc.bold(warehouseId)} in the Databricks UI and rerun. If it just needs longer, raise the limit with --wait-timeout <seconds> or ${WAREHOUSE_WAIT_TIMEOUT_ENV}. To build without the warehouse, run 'npx @databricks/appkit generate-types --wait' where it is reachable and commit the generated type files.`,
    },
  );
}

/**
 * Status-only probe for the metric-view gate in {@link generateFromEntryPoint}
 *
 * Uses {@link getWarehouseState} (`warehouses.get`) —
 * a read-only GET that can never start the warehouse
 *
 * Takes the lazy client *getter* so the probe also absorbs client construction failure.
 * A connectivity blip returns `undefined`, which the gate reads as transient not-running;
 * a deterministic failure (auth, bad id) is re-thrown so the gate can classify it
 * fatal rather than silently degrading.
 */
async function probeWarehouseState(
  getClient: () => WorkspaceClient,
  warehouseId: string,
): Promise<WarehouseState | undefined> {
  try {
    return await getWarehouseState(getClient(), warehouseId);
  } catch (err) {
    // Connectivity blip → undefined (gate degrades, retries next pass). A
    // deterministic failure (auth, bad warehouse id, client construction) must
    // not masquerade as not-running — re-throw so the gate pins it fatal, the
    // same split the query path's preflight makes.
    if (isConnectivityError(err)) return undefined;
    throw err;
  }
}

/**
 * Entry point for generating type declarations from all imported files
 * @param options - the options for the generation
 * @param options.entryPoint - the entry point file
 * @param options.outFile - the output file
 * @param options.noCache - skip the typegen cache entirely: every query is
 *   re-described, and the metric path ignores its cached schemas (every
 *   configured key becomes describe-needed) and overwrites the cache's
 *   `metrics` section with this pass's results.
 * @param options.mode - preflight policy (see {@link PreflightMode}), default
 *   `"non-blocking"`. For queries, `"non-blocking"` never touches the
 *   warehouse. For metric views it makes one status-only probe and DESCRIBEs
 *   only when the warehouse is already RUNNING, otherwise emits permissive
 *   degraded types immediately. `"blocking"` waits for / starts the warehouse
 *   first, failing the build only for a deleted/deleting one.
 * @param options.waitTimeoutMs - `"blocking"` only: the limit, in milliseconds,
 *   on waiting for the warehouse to reach RUNNING. One budget covers the whole
 *   run (queries and metric views). Defaults to `APPKIT_TYPEGEN_WAIT_TIMEOUT`
 *   (seconds), else 5 minutes. When it runs out, committed types are kept with
 *   a warning, or — when there are none — the run throws a
 *   {@link TypegenFatalError} naming the warehouse, its state and the limit.
 * @param options.metricViewsFolder - folder that holds `definitions.json`
 *   (`<root>/config/metric-views`). Optional and independent of `queryFolder`:
 *   metric-view types generate whenever this folder holds a config, even if the
 *   app has no `config/queries`. When omitted it defaults to a sibling
 *   `metric-views` directory of `queryFolder` (so query-only callers keep
 *   working); when neither is given, the metric path is skipped.
 * @param options.mvOutFile - optional output file for the MetricRegistry
 *   augmentation. Defaults to a sibling `metric-views.ts` file under the same
 *   directory as `outFile`. Skipped entirely if `definitions.json` is absent.
 * @param options.metricFetcher - optional DescribeFetcher used by
 *   {@link syncMetrics} (tests inject a mock; production lazily builds a
 *   default WorkspaceClient-backed one). An injected fetcher always runs: it
 *   hits no warehouse, so it bypasses both the non-blocking gate and the
 *   blocking preflight.
 */
export async function generateFromEntryPoint(options: {
  outFile: string;
  queryFolder?: string;
  metricViewsFolder?: string;
  warehouseId: string;
  noCache?: boolean;
  mode?: PreflightMode;
  waitTimeoutMs?: number;
  mvOutFile?: string;
  metricFetcher?: DescribeFetcher;
}) {
  const {
    outFile,
    queryFolder,
    warehouseId,
    noCache,
    mode = "non-blocking",
    mvOutFile,
    metricFetcher,
  } = options;

  // Metric config lives in `config/metric-views/`, a sibling of the queries
  // folder. Prefer the explicit option; otherwise derive the sibling of
  // `queryFolder` so callers that pass only `queryFolder` keep emitting metric
  // types. Undefined when neither is given → the metric path stays dormant.
  const metricViewsFolder =
    options.metricViewsFolder ??
    (queryFolder ? path.resolve(queryFolder, "..", "metric-views") : undefined);
  const resolvedMvFile =
    mvOutFile ?? path.join(path.dirname(outFile), METRIC_TYPES_FILE);

  const projectRoot = resolveProjectRoot(outFile);

  // One wait budget for the whole run: the metric-view preflight gets whatever
  // the query preflight left, so a stuck warehouse costs at most one limit.
  const waitTimeoutMs = resolveWarehouseWaitTimeoutMs(
    options.waitTimeoutMs,
    (raw) =>
      logger.warn(
        "Ignoring %s=%s: expected a number of seconds (>= 0). Using the default wait limit.",
        WAREHOUSE_WAIT_TIMEOUT_ENV,
        raw,
      ),
  );
  const waitDeadline = Date.now() + waitTimeoutMs;

  logger.debug("Starting type generation...");

  let queryRegistry: QuerySchema[] = [];
  let syntaxErrors: QuerySyntaxError[] = [];
  // Deterministic fatal errors only (404/400).
  let fatalErrors: QueryFatalError[] = [];
  let permissionErrors: QueryFatalError[] = [];
  let queryHadEnvironmentalFailure = false;
  let metricsHadEnvironmentalFailure = false;
  // Track the coarse cause of the environmental failure for the warning message.
  let environmentalCause: "auth" | "unreachable" | "unavailable" | undefined;
  // A more specific reason, when known (e.g. the wait limit ran out).
  let environmentalDetail: string | undefined;

  if (queryFolder) {
    const result = await generateQueriesFromDescribe(queryFolder, warehouseId, {
      noCache,
      mode,
      waitTimeoutMs,
      waitDeadline,
    });
    queryRegistry = result.schemas;
    syntaxErrors = result.syntaxErrors ?? [];
    fatalErrors = result.fatalErrors ?? [];
    permissionErrors = result.permissionErrors ?? [];
    queryHadEnvironmentalFailure = result.hadEnvironmentalFailure ?? false;
    environmentalCause =
      environmentalCause ?? result.environmentalCause ?? undefined;
    environmentalDetail = result.environmentalDetail;
  }

  const typeDeclarations = generateQueryTypeDeclarations(queryRegistry);

  // In blocking mode, never overwrite committed types with a schema explicitly
  // marked degraded. Leave the committed .d.ts as the fallback of record.
  // Non-blocking mode always writes.
  const hasAnyDegradedQuery = queryRegistry.some(isQueryDegraded);
  if (mode === "blocking" && hasAnyDegradedQuery) {
    // A degraded schema always participates in the committed-types gate. Keep
    // this invariant next to write suppression so a new producer cannot update
    // one decision without the other.
    queryHadEnvironmentalFailure = true;
    environmentalCause = environmentalCause ?? "unavailable";
  }
  const shouldWriteQueries = mode !== "blocking" || !hasAnyDegradedQuery;

  if (shouldWriteQueries) {
    await fs.mkdir(path.dirname(outFile), { recursive: true });
    await fs.writeFile(outFile, typeDeclarations, "utf-8");
    if (queryFolder && existsSync(queryFolder)) {
      await fs.writeFile(
        path.join(queryFolder, QUERY_METADATA_FILE),
        `${JSON.stringify(buildQueryMetadataBundle(queryRegistry), null, 2)}\n`,
        "utf-8",
      );
    }
  }

  // Metric-view types: emit whenever a metric-views folder is resolved (gated
  // on the metric config's own dir, NOT the queries folder — an app can declare
  // metric views without any `.sql` queries). `syncMetricViewsTypes` still
  // returns `noConfig` when the folder holds no `definitions.json`.
  if (metricViewsFolder) {
    let mvResult: SyncMetricViewsTypesResult;
    try {
      mvResult = await syncMetricViewsTypes({
        metricViewsFolder,
        warehouseId,
        metricOutFile: resolvedMvFile,
        cache: !noCache,
        metricFetcher,
        mode,
        waitTimeoutMs,
        waitDeadline,
        // In blocking mode, never overwrite committed metric types with a
        // degraded result — including on runs that go on to throw, so a failing
        // build leaves the committed type file intact. Non-blocking always writes.
        suppressDegradedWrite: mode === "blocking",
      });
    } catch (configError) {
      // syncMetricViewsTypes only throws for a malformed definitions.json — re-throw as a message-only TypegenFatalError.
      throw new TypegenFatalError(
        [
          {
            name: "config/metric-views/definitions.json",
            message: getErrorDiagnostic(configError),
          },
        ],
        warehouseId,
      );
    }

    // Deleted/deleting-warehouse fatal preflight (blocking mode only);
    // empty (no-op) when definitions.json is absent or in non-blocking mode.
    // Only deterministic fatals are recorded in fatalErrors.
    for (const fe of mvResult.fatalErrors) {
      fatalErrors.push(fe);
    }

    metricsHadEnvironmentalFailure =
      (mvResult.hadEnvironmentalFailure ?? false) ||
      (mode === "blocking" && hasAnyDegradedMetrics(mvResult.schemas));
    environmentalCause =
      environmentalCause ?? mvResult.environmentalCause ?? undefined;
    environmentalDetail = environmentalDetail ?? mvResult.environmentalDetail;

    // Blocking (`--wait` / prod Vite) escalates only deterministic per-key
    // DESCRIBE failures. Transient connectivity failures are already recorded
    // as environmental by syncMetricViewsTypes and fall through to the
    // committed-types gate below.
    if (mode === "blocking") {
      for (const failure of mvResult.failures) {
        if (failure.transient) continue;
        fatalErrors.push({
          name: failure.key,
          message: `metric view ${failure.key} (${failure.source}) could not be described: ${failure.reason}`,
        });
      }
    }
  }

  await removeOldGeneratedTypes(projectRoot, "appKitTypes.d.ts");
  await migrateProjectConfig(projectRoot);

  // Deterministic failures (SQL syntax errors or 404/400 HTTP) always crash regardless of mode.
  if (syntaxErrors.length > 0) {
    throw new TypegenSyntaxError(syntaxErrors, warehouseId, fatalErrors);
  }
  if (fatalErrors.length > 0) {
    throw new TypegenFatalError(fatalErrors, warehouseId);
  }

  if (
    mode === "blocking" &&
    (queryHadEnvironmentalFailure || metricsHadEnvironmentalFailure)
  ) {
    const missingCommittedTypes: string[] = [];
    if (queryHadEnvironmentalFailure && !existsSync(outFile)) {
      missingCommittedTypes.push(path.basename(outFile));
    }
    if (metricsHadEnvironmentalFailure && !existsSync(resolvedMvFile)) {
      missingCommittedTypes.push(path.basename(resolvedMvFile));
    }

    // The artifacts this run did not (re)write because their path could not
    // reach the warehouse. Others (e.g. analytics.d.ts in a run where only the
    // metric views timed out) were written as usual.
    const skippedFiles: string[] = [];
    if (queryHadEnvironmentalFailure) skippedFiles.push(path.basename(outFile));
    if (metricsHadEnvironmentalFailure) {
      skippedFiles.push(path.basename(resolvedMvFile));
    }

    if (missingCommittedTypes.length === 0) {
      // Committed types present: emit loud warning and exit 0.
      const warningMessage = determineWarningMessage(
        !environmentalDetail &&
          permissionErrors.length > 0 &&
          (environmentalCause ?? "auth") === "auth"
          ? "denied"
          : (environmentalCause ?? "unavailable"),
        warehouseId,
        environmentalDetail ??
          (permissionErrors.length > 0
            ? permissionErrors
                .map(({ name, message }) => `${name}: ${message}`)
                .join("; ")
            : undefined),
        skippedFiles,
      );
      logger.warn(warningMessage);
    } else {
      if (
        queryHadEnvironmentalFailure &&
        !existsSync(outFile) &&
        permissionErrors.length > 0
      ) {
        const count = permissionErrors.length;
        throw new TypegenFatalError(permissionErrors, warehouseId, {
          summary: [
            `The build identity lacks a Unity Catalog grant needed to describe ${count} ${plural(count, "query", "queries")} on warehouse ${pc.bold(warehouseId)}, and there are no committed types to use instead.`,
            `Not written: ${skippedFiles.join(", ")}.`,
          ],
          causes: [
            "the build runs as the app's service principal, which lacks SELECT, USE SCHEMA or USE CATALOG on a table a query reads (.obo.sql queries read as the viewer at runtime)",
          ],
          nextStep:
            "Grant the build identity the privilege named above, or run 'npx @databricks/appkit generate-types --wait' as a user who can read those tables and commit the generated type files.",
        });
      }
      if (environmentalDetail) {
        throw warehouseUnavailableError(
          warehouseId,
          environmentalDetail,
          missingCommittedTypes,
          skippedFiles,
        );
      }
      throw new TypegenFatalError(
        [
          {
            name: "type-generator",
            message: `Warehouse ${warehouseId} could not provide schemas and the required committed type ${plural(missingCommittedTypes.length, "artifact is", "artifacts are")} missing: ${missingCommittedTypes.join(", ")}. Run 'npx @databricks/appkit generate-types --wait' locally and commit the generated type files.`,
          },
        ],
        warehouseId,
      );
    }
  }

  logger.debug("Type generation complete!");
}

/**
 * Result of a {@link syncMetricViewsTypes} run, returned to the caller (the CLI
 * directly, or {@link generateFromEntryPoint} which delegates to it) so it can
 * report what happened and decide its exit code.
 */
export interface SyncMetricViewsTypesResult {
  metricOutFile?: string;
  schemas: MetricSchema[];
  failures: MetricSyncFailure[];
  /**
   * `true` when no `definitions.json` was found in the metric-views folder, so
   * nothing was synced.
   */
  noConfig: boolean;
  /**
   * Per-key fatal preflight errors (empty except in the `blocking`-mode
   * deleted/deleting-warehouse and deterministic-preflight-failure cases).
   * {@link generateFromEntryPoint} surfaces these by throwing
   * {@link TypegenFatalError}; when the run also degraded, `suppressDegradedWrite`
   * means no artifact was written and the committed types stand. A `"describe-now"`
   * run sets no blocking preflight, so for that mode this is always empty.
   * ONLY contains deterministic failures (404/400).
   */
  fatalErrors: Array<{ name: string; message: string }>;
  /**
   * `true` when an environmental failure occurred in blocking mode (auth, connectivity,
   * DELETED/DELETING, wait-timeout, or other unrecognized failures). Used by
   * {@link generateFromEntryPoint} to decide whether to apply the has-types gate.
   * Does not directly cause a throw — the gate decides that. Always false in
   * non-blocking or describe-now mode.
   */
  hadEnvironmentalFailure?: boolean;
  /**
   * Coarse cause label for the environmental failure, one of "auth" (401/403),
   * "unreachable" (connectivity), or "unavailable" (other). Only set when
   * hadEnvironmentalFailure is true; used by the warning message.
   */
  environmentalCause?: "auth" | "unreachable" | "unavailable";
  /** Specific reason for the environmental failure (e.g. wait limit reached). */
  environmentalDetail?: string;
}

/**
 * Unified metric-view type-generation pipeline behind {@link
 * generateFromEntryPoint}'s metric section (which forwards its
 * `"non-blocking"`/`"blocking"` mode). Also directly callable with the default
 * `"describe-now"` mode for a focused, always-converge metric refresh.
 *
 *
 * @param options.metricViewsFolder - folder that holds `definitions.json` (`<root>/config/metric-views`).
 * @param options.warehouseId - SQL warehouse used for `DESCRIBE TABLE EXTENDED`.
 * @param options.metricOutFile - output path for the MetricRegistry `.ts` (the
 *   generated source carries both the `declare module` augmentation and the
 *   runtime `metricViewsMetadata` const).
 * @param options.cache - cache toggle, default ON. Only `cache === false` disables it (so `undefined`/`true` keep caching).
 * @param options.metricFetcher - optional injected {@link DescribeFetcher}
 * @param options.mode - preflight/gate policy, default `"describe-now"`. When set to `"blocking"`,
 *   metric-view `.ts` writes are suppressed if any metric is degraded (to preserve committed files).
 * @param options.waitTimeoutMs - `"blocking"` only: limit on waiting for the
 *   warehouse to reach RUNNING (see {@link generateFromEntryPoint}).
 * @param options.suppressDegradedWrite - when true (only in `mode === "blocking"` context), skip
 *   the metricOutFile write if any metric schema has `degraded === true`. Used to prevent
 *   overwriting committed type files with degraded types in blocking mode.
 */
export async function syncMetricViewsTypes(options: {
  metricViewsFolder: string;
  warehouseId: string;
  metricOutFile: string;
  cache?: boolean;
  metricFetcher?: DescribeFetcher;
  mode?: "describe-now" | "non-blocking" | "blocking";
  waitTimeoutMs?: number;
  /** Internal: epoch-ms deadline shared with the query wait. */
  waitDeadline?: number;
  suppressDegradedWrite?: boolean;
}): Promise<SyncMetricViewsTypesResult> {
  const {
    metricViewsFolder,
    warehouseId,
    metricOutFile,
    cache: cacheEnabled,
    metricFetcher,
    mode = "describe-now",
    suppressDegradedWrite,
  } = options;

  // Only `cache === false` disables caching; `undefined`/`true` keep it on.
  const noCache = cacheEnabled === false;
  const waitTimeoutMs = resolveWarehouseWaitTimeoutMs(options.waitTimeoutMs);

  const mvConfig = await readMetricConfig(metricViewsFolder);
  if (!mvConfig) {
    // No definitions.json — additive path stays dormant. The CLI turns this
    // into a friendly "nothing to sync" message and exits 0;
    // generateFromEntryPoint simply ignores `noConfig`.
    return { schemas: [], failures: [], fatalErrors: [], noConfig: true };
  }

  const resolution = resolveMetricConfig(mvConfig);

  const fatalErrors: Array<{ name: string; message: string }> = [];

  // Load the shared typegen cache and copy its `metrics` section into a null-prototype map.
  const cache = await loadCache();
  const mvCacheSection: Record<string, MetricCacheEntry> = Object.create(null);
  if (!noCache && cache.metrics) {
    for (const key of Object.keys(cache.metrics)) {
      mvCacheSection[key] = cache.metrics[key];
    }
  }

  // Partition BEFORE any gate/preflight decision: a hit (a structurally valid,
  // hash-matching, NON-degraded cached entry) is served from cache no matter
  // what the warehouse is doing. The cache only ever holds successful describes
  // (a degraded outcome is never persisted — see the write block below), so the
  // `degraded !== true` guard is normally moot; it also defends against a stale
  // degraded entry left by an older writer, which re-describes instead of
  // serving. Everything else (new, edited, unrevivable, or degraded) is eligible
  // for DESCRIBE, so a fully-warm pass makes zero warehouse calls and constructs
  // zero clients. Mirrors the query path: only a good result is cache-servable.
  const hitSchemas = new Map<string, MetricSchema>();
  const describeNeeded: typeof resolution.entries = [];
  for (const entry of resolution.entries) {
    const prior = mvCacheSection[entry.key];
    if (
      prior !== undefined &&
      isRevivableMetricCacheEntry(prior) &&
      prior.hash === metricCacheHash(entry.source, entry.lane) &&
      prior.schema.degraded !== true
    ) {
      hitSchemas.set(entry.key, prior.schema);
    } else {
      describeNeeded.push(entry);
    }
  }

  let mvClient: WorkspaceClient | undefined;
  const getMvClient = (): WorkspaceClient => {
    mvClient ??= createTypegenWorkspaceClient();
    return mvClient;
  };

  // Blocking-mode preflight: ensure the warehouse is running before the MV DESCRIBE
  // batch (probe → decide → wait / start+wait; only DELETED/DELETING is fatal). A connectivity blip falls through to syncMetrics, which classifies a still-not-ready warehouse as degraded; a timed-out wait skips the DESCRIBEs and degrades for the committed-types gate. Skipped for `describe-now`/`non-blocking` (only `mode === "blocking"` enters here).
  let preflightFatalMessage: string | undefined;
  let hadEnvironmentalFailure = false;
  let environmentalCause: "auth" | "unreachable" | "unavailable" | undefined;
  let environmentalDetail: string | undefined;
  if (
    mode === "blocking" &&
    metricFetcher === undefined &&
    describeNeeded.length > 0
  ) {
    try {
      const state = await getWarehouseState(getMvClient(), warehouseId, {
        timeoutMs: statusRequestTimeoutMs(
          remainingWaitMs(waitTimeoutMs, options.waitDeadline),
        ),
      });
      const decision = decidePreflight(state, mode);
      if (decision === "fatal") {
        preflightFatalMessage = `warehouse ${warehouseId} is ${state}`;
        // State-based DELETED/DELETING is environmental, not deterministic.
        hadEnvironmentalFailure = true;
        environmentalCause = "unavailable";
      } else if (decision === "startWaitProceed") {
        // treatStoppedAsTransient rides out the stale pre-start STOPPED/STOPPING
        // reading, same as the query preflight.
        await startWarehouse(getMvClient(), warehouseId, {
          timeoutMs: statusRequestTimeoutMs(
            remainingWaitMs(waitTimeoutMs, options.waitDeadline),
          ),
        });
        const settled = await waitUntilRunning(getMvClient(), warehouseId, {
          maxMs: remainingWaitMs(waitTimeoutMs, options.waitDeadline),
          treatStoppedAsTransient: true,
          lastKnownState: state,
        });
        if (settled !== "RUNNING") {
          // With treatStoppedAsTransient, a non-RUNNING resolve is exactly
          // DELETED/DELETING — the warehouse was deleted while we waited.
          preflightFatalMessage = `warehouse ${warehouseId} is ${settled}`;
          hadEnvironmentalFailure = true;
        }
      } else if (decision === "waitThenProceed") {
        const settled = await waitUntilRunning(getMvClient(), warehouseId, {
          maxMs: remainingWaitMs(waitTimeoutMs, options.waitDeadline),
          lastKnownState: state,
        });
        if (settled === "DELETED" || settled === "DELETING") {
          // Deleted mid-wait: fatal. Environmental (state-based).
          preflightFatalMessage = `warehouse ${warehouseId} is ${settled}`;
          hadEnvironmentalFailure = true;
        }
      }
    } catch (err) {
      if (err instanceof WarehouseWaitTimeoutError) {
        // Wait limit ran out: skip the DESCRIBEs (they'd only queue on the
        // still-starting warehouse) and degrade for the committed-types gate.
        preflightFatalMessage = describeWaitTimeout(err, waitTimeoutMs);
        hadEnvironmentalFailure = true;
        environmentalCause = "unavailable";
        environmentalDetail = preflightFatalMessage;
      } else if (err instanceof WarehouseStatusTimeoutError) {
        // The warehouse API itself didn't answer in time: same handling.
        preflightFatalMessage = describeStatusTimeout(err);
        hadEnvironmentalFailure = true;
        environmentalCause = "unavailable";
        environmentalDetail = preflightFatalMessage;
      } else if (!isConnectivityError(err)) {
        // Connectivity blip: fall through to syncMetrics, whose DESCRIBEs
        // degrade a not-ready / unreachable warehouse rather than throwing.
        // Deterministic failures become fatal errors; environmental failures
        // degrade for the committed-types gate.
        const classification = classifyBlockingFailure(err);
        if (classification === "deterministic") {
          preflightFatalMessage = `warehouse ${warehouseId}: ${getErrorDiagnostic(err)}`;
        } else {
          preflightFatalMessage = `warehouse ${warehouseId}: ${getErrorDiagnostic(err)}`;
          hadEnvironmentalFailure = true;
          environmentalCause = classifyEnvironmentalCause(err);
        }
      }
    }
  }

  let gateState: WarehouseState | undefined;
  let describeNow =
    metricFetcher !== undefined ||
    mode !== "non-blocking" ||
    describeNeeded.length === 0;
  if (!describeNow) {
    try {
      gateState = await probeWarehouseState(getMvClient, warehouseId);
    } catch (err) {
      preflightFatalMessage = `warehouse ${warehouseId}: ${getErrorDiagnostic(err)}`;
    }
    describeNow = gateState === "RUNNING";
  }

  let described: MetricSchema[];
  let failures: MetricSyncFailure[] = [];
  if (preflightFatalMessage !== undefined) {
    // Environmental failures degrade for the committed-types gate; deterministic
    // failures record one fatal error per key. Degraded schemas are not cached.
    described = describeNeeded.map(emptyMetricSchema);
    if (!hadEnvironmentalFailure) {
      for (const entry of describeNeeded) {
        fatalErrors.push({ name: entry.key, message: preflightFatalMessage });
      }
    }
  } else if (describeNeeded.length === 0) {
    // Nothing left to describe — every configured key was a cache hit.
    // syncMetrics would be a no-op (and building its fetcher would construct a
    // client for nothing); artifacts regenerate from cache.
    described = [];
  } else if (describeNow) {
    const fetcher =
      metricFetcher ??
      createWorkspaceDescribeFetcher(getMvClient(), warehouseId);
    ({ schemas: described, failures } = await syncMetrics(
      { entries: describeNeeded },
      fetcher,
    ));

    // Surface DESCRIBE failures loudly: a misconfigured definitions.json would
    // otherwise silently ship an empty entry that the runtime fail-closed gate
    // 503s in production. syncMetrics is log-free; this caller is the single
    // owner of failure logging.
    if (failures.length > 0) {
      for (const f of failures) {
        logger.warn(
          "metric sync failed for %s (%s): %s",
          f.key,
          f.source,
          f.reason,
        );
      }
    }

    // A rejected DESCRIBE with a connectivity signal is expected to recover on
    // a later pass. In blocking mode, route it through the same committed-types
    // gate as preflight outages instead of treating it as a configuration error.
    if (mode === "blocking" && failures.some((failure) => failure.transient)) {
      hadEnvironmentalFailure = true;
      environmentalCause = environmentalCause ?? "unreachable";
    }

    // Degraded-but-not-failed keys: the warehouse answered with a non-terminal
    // state (stopped / cold-starting), so their schemas are unknown.
    const failedKeys = new Set(failures.map((f) => f.key));
    const degradedKeys = described
      .filter((s) => s.degraded && !failedKeys.has(s.key))
      .map((s) => s.key);
    if (degradedKeys.length > 0) {
      logger.info(
        "Warehouse %s did not return schemas for %d metric view(s) (%s) — wrote degraded metric types (permissive); they will refresh once the warehouse is available.",
        warehouseId,
        degradedKeys.length,
        degradedKeys.join(", "),
      );
      hadEnvironmentalFailure = true;
      environmentalCause = environmentalCause ?? "unavailable";
    }
  } else {
    // Un-probed DESCRIBEs emit degraded schemas; cache hits remain last-known-good.
    described = describeNeeded.map(emptyMetricSchema);
    logger.info(
      "Warehouse %s is not running — wrote degraded metric types (permissive) for %d metric view(s) (%s); they will refresh once the warehouse is available.",
      warehouseId,
      describeNeeded.length,
      describeNeeded.map((e) => e.key).join(", "),
    );
    hadEnvironmentalFailure = true;
    environmentalCause = environmentalCause ?? "unavailable";
  }

  // Cache only successful schema results for describe-needed keys; remove stale cache for degraded ones.
  for (let i = 0; i < describeNeeded.length; i++) {
    // syncMetrics return one schema per entry in entry order, so described[i] always belongs to describeNeeded[i].
    const entry = describeNeeded[i];
    if (described[i].degraded === true) {
      delete mvCacheSection[entry.key];
      continue;
    }
    mvCacheSection[entry.key] = {
      hash: metricCacheHash(entry.source, entry.lane),
      schema: described[i],
      // Vestigial, mirrors the query path's only cache write (always false): a
      // persisted entry is by construction a good result, so it never needs a
      // re-describe flag. Kept for on-disk shape compatibility with existing
      // version-3 caches (isRevivableMetricCacheEntry gates on a boolean).
      retry: false,
    };
  }

  // Prune entries whose key is no longer configured
  const configuredKeys = new Set(resolution.entries.map((e) => e.key));
  let prunedCount = 0;
  for (const key of Object.keys(mvCacheSection)) {
    if (!configuredKeys.has(key)) {
      delete mvCacheSection[key];
      prunedCount++;
    }
  }

  // Save when this pass produced outcomes, bypassed the cache, or pruned.
  if (describeNeeded.length > 0 || noCache || prunedCount > 0) {
    cache.metrics = mvCacheSection;
    await saveCache(cache);
  }

  // Merge cached hits with fresh results back into config order.
  const describedByKey = new Map<string, MetricSchema>();
  for (const schema of described) {
    describedByKey.set(schema.key, schema);
  }
  const schemas = resolution.entries.map((entry) => {
    const schema = hitSchemas.get(entry.key) ?? describedByKey.get(entry.key);
    if (schema !== undefined) return schema;
    logger.warn(
      "no schema resolved for metric key %s — emitting degraded types (should not happen)",
      entry.key,
    );
    return emptyMetricSchema(entry);
  });

  // Same anti-clobber rule as the query path: when suppressDegradedWrite is set
  // (blocking mode), skip the write if any metric degraded, preserving the
  // committed metric-views.d.ts. Non-blocking mode always writes.
  const shouldWriteMetrics =
    !suppressDegradedWrite || !hasAnyDegradedMetrics(schemas);

  if (shouldWriteMetrics) {
    await fs.mkdir(path.dirname(metricOutFile), { recursive: true });
    await fs.writeFile(
      metricOutFile,
      generateMetricTypeDeclarations(schemas),
      "utf-8",
    );

    const bundlePath = path.join(metricViewsFolder, METRIC_METADATA_FILE);
    await fs.writeFile(
      bundlePath,
      `${JSON.stringify(buildMetricMetadataBundle(schemas), null, 2)}\n`,
      "utf-8",
    );
    logger.debug("Wrote metric metadata bundle to %s", bundlePath);
  }
  // Sweep the `metric-views.ts` an interim version left behind, which would
  // otherwise duplicate the augmentation the `.d.ts` emits. Skipped unless the
  // replacement was actually written, so a degraded blocking pass leaves an
  // app's only committed metric types in place.
  if (metricOutFile.endsWith(".d.ts") && existsSync(metricOutFile)) {
    const staleTs = `${metricOutFile.slice(0, -".d.ts".length)}.ts`;
    try {
      await fs.unlink(staleTs);
      logger.debug("Removed stale generated types at %s", staleTs);
    } catch {
      // No stale sibling — nothing to clean up.
    }
  }

  logger.debug(
    "Wrote MetricRegistry augmentation for %d metric(s)%s",
    schemas.length,
    failures.length > 0 ? ` (${failures.length} failure(s))` : "",
  );

  return {
    metricOutFile,
    schemas,
    failures,
    fatalErrors,
    noConfig: false,
    hadEnvironmentalFailure:
      mode === "blocking" ? hadEnvironmentalFailure : undefined,
    environmentalCause:
      mode === "blocking" && hadEnvironmentalFailure
        ? environmentalCause
        : undefined,
    environmentalDetail:
      mode === "blocking" && hadEnvironmentalFailure
        ? environmentalDetail
        : undefined,
  };
}

// Rolldown tree-shaking only preserves "own exports" (locally defined) — not re-exports.
// A local binding ensures the serving vite plugin's import keeps this in the dependency graph,
// mirroring how generateFromEntryPoint (also defined here) is preserved via the analytics vite plugin.
export const generateServingTypes = generateServingTypesImpl;

// Re-export the mv-registry types so consumers (CLI, the type-generator
// .d.ts shim in `packages/shared`) can pick them up from this entry point —
// the .d.ts shim documents these as part of the package's public surface.
export type {
  MetricColumnMetadata,
  MetricLane,
  MetricSchema,
  MetricSyncFailure,
  MetricSyncResult,
};

export const TYPES_DIR = "appkit-types";
export const ANALYTICS_TYPES_FILE = "analytics.d.ts";
export const SERVING_TYPES_FILE = "serving.d.ts";
export const METRIC_TYPES_FILE = "metric-views.d.ts";
export {
  DATABASE_OPERATIONS_TYPES_FILE,
  DATABASE_TYPES_FILE,
  DatabaseTypegenError,
  generateDatabaseOperations,
  generateDatabaseTypes,
} from "./database";
