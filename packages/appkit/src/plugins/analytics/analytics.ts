import type express from "express";
import {
  type AgentToolDefinition,
  type AnalyticsSseMessage,
  type AnalyticsResultMessage,
  type IAppRouter,
  makeResultMessage,
  type PluginExecuteConfig,
  type SQLTypeMarker,
  type StreamExecutionSettings,
  type ToolProvider,
} from "shared";
import { z } from "zod";

import { SQLWarehouseConnector } from "../../connectors";
import {
  DEFAULT_WAREHOUSE_STARTUP_TIMEOUT_MS,
  type WarehouseStatusUpdate,
} from "../../connectors/sql-warehouse/client";
import {
  getCallerContext,
  getCurrentPrincipalKey,
  getWorkspaceClient,
} from "../../context";
import { runOutsideCallerScope } from "../../context/execution-context";
import { isDevOboFallback } from "../../context/request-scope";
import { buildToolkitEntries } from "../../core/agent/build-toolkit";
import {
  defineTool,
  executeFromRegistry,
  type ToolRegistry,
  toolsFromRegistry,
} from "../../core/agent/tools/define-tool";
import { toOutputJSONSchema } from "../../core/agent/tools/json-schema";
import { assertReadOnlySql } from "../../core/agent/tools/sql-policy";
import {
  AppKitError,
  AuthenticationError,
  ExecutionError,
  IdentityExpiredError,
} from "../../errors";
import { createLogger } from "../../logging/logger";
import { Plugin, toPlugin } from "../../plugin";
import { defineManifest } from "../../registry";
import { getWarehouseId } from "../../resources";
import { queryDefaults } from "./defaults";
import manifest from "./manifest.json";
import {
  buildMetricSql,
  composeMetricCacheKey,
  deriveMetricExecutorKey,
  loadMetricMetadata,
  loadMetricRegistry,
  METRIC_METADATA_FILE,
  selectMetricMetadata,
  validateMetricRequest,
} from "./metric";
import { QueryProcessor } from "./query";
import { buildQueryTools } from "./query-tools";
import {
  ArrowCapabilityMemo,
  type ArrowDeliveryOut,
  deliverArrowBytesWithFallback,
  deliverJsonResult,
  type QueryExecutor,
} from "./result-delivery";
import {
  type AnalyticsQueryResponse,
  type AnalyticsStreamMessage,
  type IAnalyticsConfig,
  type IAnalyticsQueryRequest,
  type MetricRegistration,
  normalizeAnalyticsFormat,
  type WarehouseStatus,
} from "./types";

const logger = createLogger("analytics");

/**
 * Bridges a callback-emitting async function into an async iterable.
 *
 * `start(emit)` runs concurrently; every value passed to `emit` is yielded
 * in order. The iterable completes when `start`'s promise resolves and
 * re-throws (after draining) if it rejects. Lets a callback-based progress
 * API (e.g. SQL warehouse readiness) be consumed with `for await`.
 */
async function* streamCallbacks<T>(
  start: (emit: (value: T) => void) => Promise<void>,
): AsyncGenerator<T, void, unknown> {
  const queue: T[] = [];
  let wake: (() => void) | null = null;
  let settled = false;
  let error: unknown = null;

  const notify = (): void => {
    wake?.();
    wake = null;
  };

  // The .then(_, err => ...) chain converts a rejection into a resolved
  // promise; the consumer surfaces `error` after draining the queue.
  void start((value) => {
    queue.push(value);
    notify();
  }).then(
    () => {
      settled = true;
      notify();
    },
    (err) => {
      error = err;
      settled = true;
      notify();
    },
  );

  while (!settled || queue.length > 0) {
    while (queue.length > 0) yield queue.shift() as T;
    if (settled) break;
    await new Promise<void>((resolve) => {
      wake = resolve;
    });
  }
  if (error) throw error;
}

export class AnalyticsPlugin extends Plugin implements ToolProvider {
  /** Plugin manifest declaring metadata and resource requirements */
  static manifest = defineManifest<"analytics">(manifest);

  protected static description = "Analytics plugin for data analysis";
  declare protected config: IAnalyticsConfig;

  // analytics services
  private SQLClient: SQLWarehouseConnector;
  private queryProcessor: QueryProcessor;
  private queryTools: ToolRegistry = {};

  /**
   * In-process memo of which arrow delivery mode each warehouse supports
   * (keyed by warehouse id). A standard warehouse rejects `INLINE+ARROW_STREAM`
   * on every query, so once learned we skip that doomed probe; Reyden stays
   * `"inline"`. Capability is a property of the warehouse, not the user, so it
   * is not user-scoped. Bounded by the number of distinct warehouses a process
   * talks to (effectively one).
   */
  private _arrowCapability = new ArrowCapabilityMemo();

  constructor(config: IAnalyticsConfig) {
    super(config);
    this.config = config;
    this.queryProcessor = new QueryProcessor();

    this.SQLClient = new SQLWarehouseConnector({
      timeout: config.timeout,
      telemetry: config.telemetry,
    });
  }

  injectRoutes(router: IAppRouter) {
    this.route<AnalyticsQueryResponse>(router, {
      name: "query",
      method: "post",
      path: "/query/:query_key",
      handler: async (req: express.Request, res: express.Response) => {
        await this._handleQueryRoute(req, res);
      },
    });

    // Metric-view route. Registered parallel to `/query`
    // measures a registered UC Metric View over the same SSE envelope.
    this.route(router, {
      name: "metric",
      method: "post",
      path: "/metric/:key",
      handler: async (req: express.Request, res: express.Response) => {
        await this._handleMetricRoute(req, res);
      },
    });

    // Column-names fallback for very wide Arrow schemas whose names don't fit
    // in the `X-Appkit-Arrow-Columns` response header.
    // The client hits this with the statement id from `X-Appkit-Arrow-Columns-Ref`.
    this.route(router, {
      name: "arrow-columns",
      method: "get",
      path: "/columns/:statementId",
      handler: async (req: express.Request, res: express.Response) => {
        await this._handleColumnsRoute(req, res);
      },
    });
  }

  /**
   * Column-names fallback endpoint. Re-derives the real column names from the
   * statement's result manifest (stateless — no server cache), for the client
   * to relabel a positional Arrow schema when the names were too large for the
   * response header.
   */
  async _handleColumnsRoute(
    req: express.Request,
    res: express.Response,
  ): Promise<void> {
    const { statementId } = req.params;
    const columns = await this._resolveColumnNames(req, statementId);
    if (columns && columns.length > 0) {
      res.setHeader("Cache-Control", "no-store");
      res.json({ columns });
      return;
    }
    res.status(404).json({
      error: "Column names unavailable",
      plugin: this.name,
    });
  }

  /**
   * Resolve a statement's real column names, trying the user's identity first
   * (required for `.obo.sql` statements, which the service principal cannot
   * `getStatement`) then falling back to the service principal (for
   * SP-executed statements). Returns undefined if neither identity can read it,
   * so the client falls back to the raw positional Arrow schema names.
   */
  private async _resolveColumnNames(
    req: express.Request,
    statementId: string,
  ): Promise<string[] | undefined> {
    const attempts: Array<() => Promise<string[] | undefined>> = [
      () => this._asUserScoped(req)._getColumnNames(statementId),
      () => this._getColumnNames(statementId),
    ];
    for (const attempt of attempts) {
      try {
        const columns = await attempt();
        if (columns && columns.length > 0) return columns;
      } catch (error) {
        logger.debug(
          "Arrow column-names lookup attempt failed for %s: %O",
          statementId,
          error,
        );
      }
    }
    return undefined;
  }

  /**
   * Fetch column names in the current execution context. Proxied by `asUser`,
   * so `getWorkspaceClient()` resolves to the user's client when invoked via
   * `asUser(req)` and the service principal's otherwise.
   */
  async _getColumnNames(statementId: string): Promise<string[] | undefined> {
    return this.SQLClient.getColumnNames(getWorkspaceClient(), statementId);
  }

  /**
   * Read a finished cache entry with the same key the inner `execute` /
   * `getOrExecute` write uses.
   *
   * Invoke this on the request executor (`_asUserScoped(req)` for `.obo.sql`),
   * not on the unscoped plugin: `generateKey` prefixes `getCurrentPrincipalKey()`,
   * which is the caller only inside that executor. `cache.get` does not see
   * in-flight deduped executions; those stay misses and still run readiness.
   */
  private async _readCachedExecution<T>(
    cacheKey: (string | number | object)[] | undefined,
    executorKey: string,
  ): Promise<T | null> {
    const enabled =
      this.config.cache?.enabled ?? queryDefaults.cache?.enabled ?? false;
    if (!enabled || !cacheKey || cacheKey.length === 0) return null;
    return this.cache.get<T>(this.cache.generateKey(cacheKey, executorKey));
  }

  /**
   * Handle SQL query execution requests.
   * When called via asUser(req), uses the user's Databricks credentials.
   */
  async _handleQueryRoute(
    req: express.Request,
    res: express.Response,
  ): Promise<void> {
    const { query_key } = req.params;
    const { parameters, format: rawFormat = "JSON_ARRAY" } =
      req.body as IAnalyticsQueryRequest;

    if (
      rawFormat !== "JSON_ARRAY" &&
      rawFormat !== "ARROW_STREAM" &&
      rawFormat !== "JSON" &&
      rawFormat !== "ARROW"
    ) {
      res.status(400).json({
        error: `Invalid format: ${String(rawFormat)}. Expected "JSON_ARRAY" or "ARROW_STREAM".`,
      });
      return;
    }

    const format = normalizeAnalyticsFormat(rawFormat);

    // Request-scoped logging with WideEvent tracking
    logger.debug(req, "Executing query: %s (format=%s)", query_key, format);

    const event = logger.event(req);
    event?.setComponent("analytics", "executeQuery").setContext("analytics", {
      query_key,
      format,
      parameter_count: parameters ? Object.keys(parameters).length : 0,
      plugin: this.name,
    });

    if (!query_key) {
      res.status(400).json({ error: "query_key is required" });
      return;
    }

    const queryResult = await this.app.getAppQuery(
      query_key,
      req,
      this.devFileReader,
    );

    if (!queryResult) {
      res.status(404).json({ error: "Query not found" });
      return;
    }

    const { query, isAsUser } = queryResult;

    // ARROW_STREAM streams the raw Arrow IPC bytes back as the HTTP response
    // body — no SSE, no server-side stash, no second /arrow-result request.
    // INLINE attachments are piped straight through (the bytes are already in
    // hand from executeStatement); a warehouse that refuses INLINE falls back
    // to EXTERNAL_LINKS and streams those chunks. JSON keeps the SSE path
    // below (it carries warehouse-readiness progress + cached rows).
    if (format === "ARROW_STREAM") {
      await this._handleArrowStreamQuery(
        req,
        res,
        query_key,
        query,
        isAsUser,
        parameters,
      );
      return;
    }

    // get execution context - user-scoped if .obo.sql, otherwise service principal
    const executor = isAsUser ? this._asUserScoped(req) : this;
    const executorKey = isAsUser ? this.resolveUserId(req) : "global";

    // Outer stream: no cache/retry — `executeStream` would otherwise wrap the
    // generator factory and cache the generator object itself. Telemetry +
    // user-scoped trace context still apply.
    const streamExecutionSettings: StreamExecutionSettings = {
      default: {
        cache: { enabled: false },
        retry: { enabled: false },
      },
    };

    const startupTimeoutMs =
      this.config.warehouseStartupTimeoutMs ??
      DEFAULT_WAREHOUSE_STARTUP_TIMEOUT_MS;
    const autoStartWarehouse = this.config.autoStartWarehouse ?? true;

    const self = this;

    await executor.executeStream(
      res,
      async function* (
        signal,
      ): AsyncGenerator<AnalyticsStreamMessage, void, unknown> {
        // Same cacheKey array and executorKey as the inner `execute` below.
        // A hit returns before readiness so a STOPPED warehouse is not started.
        const cached = await executor._readCachedExecution<AnalyticsSseMessage>(
          cacheConfig.cacheKey,
          executorKey,
        );
        if (cached !== null) {
          yield cached as AnalyticsStreamMessage;
          return;
        }

        const workspaceClient = getWorkspaceClient();
        const warehouseId = await getWarehouseId();

        // Stream warehouse-readiness updates as SSE events, then run SQL.
        const readinessUpdates = streamCallbacks<WarehouseStatusUpdate>(
          (emit) =>
            self.SQLClient.ensureWarehouseRunning(
              workspaceClient,
              warehouseId,
              {
                signal,
                timeoutMs: startupTimeoutMs,
                autoStart: autoStartWarehouse,
                onStatus: emit,
              },
            ),
        );
        for await (const update of readinessUpdates) {
          yield {
            type: "warehouse_status",
            status: {
              state: update.state as WarehouseStatus["state"],
              elapsedMs: update.elapsedMs,
            },
          };
        }

        yield await self._executeNamedQueryJson(
          executor,
          query_key,
          query,
          parameters,
          executorKey,
          format,
        );
      },
      streamExecutionSettings,
      executorKey,
    );
  }

  private async _executeNamedQueryJson(
    executor: AnalyticsPlugin,
    queryKey: string,
    query: string,
    parameters: Record<string, SQLTypeMarker | null | undefined> | undefined,
    executorKey: string,
    format: string,
    signal?: AbortSignal,
  ): Promise<AnalyticsResultMessage> {
    const hashedQuery = this.queryProcessor.hashQuery(query);

    const cacheConfig = {
      ...queryDefaults.cache,
      cacheKey: [
        "analytics:query",
        queryKey,
        JSON.stringify(parameters),
        format,
        hashedQuery,
        executorKey,
      ],
    };

    // Cache/retry/timeout are scoped to the SQL execution itself (inner
    // `execute`) so the warehouse-readiness phase isn't subject to retries
    // and the generator value never leaks into the cache.
    const sqlConfig: PluginExecuteConfig = {
      ...queryDefaults,
      cache: cacheConfig,
    };

    // `execute()` reduces a thrown error to `{ status, message }`,
    // dropping the rich fields (`errorCode`, `clientMessage`) the
    // fallback's `ExecutionError`s carry. Capture the original here so
    // we can re-throw it intact — the SSE error path
    // (`StreamManager`) reads `errorCode`/`clientMessage` off it.
    let originalError: unknown;
    const sqlResult = await executor.execute(
      async (sig) => {
        try {
          const processedParams = await this.queryProcessor.processQueryParams(
            query,
            parameters,
          );
          // JSON_ARRAY path: tries INLINE + JSON_ARRAY and, if the
          // warehouse only accepts ARROW_STREAM for INLINE, retries as
          // ARROW_STREAM and decodes server-side — returning the SSE
          // `result` message with plain rows. (ARROW_STREAM requests are
          // handled earlier via `_handleArrowStreamQuery`.) Numeric and
          // BOOLEAN cells are coerced to match the generated query types.
          // shortcut: a caller abort can cancel shared cache work; pass caller signals into Plugin.execute when supported.
          return await this._executeJsonArrayPath(
            executor,
            query,
            processedParams,
            signal && sig ? AbortSignal.any([signal, sig]) : (signal ?? sig),
            { coerceScalars: true },
          );
        } catch (err) {
          originalError = err;
          throw err;
        }
      },
      { default: sqlConfig },
      executorKey,
    );

    if (!sqlResult.ok) {
      const msg = sqlResult.message;
      const lower = msg.toLowerCase();
      if (
        lower.includes("operation was aborted") ||
        lower.includes("the request was aborted") ||
        lower.includes("statement was canceled")
      ) {
        const err = new DOMException(
          lower.includes("canceled") ? msg : "The operation was aborted.",
          "AbortError",
        );
        throw err;
      }
      // Re-throw the original error so its structured `errorCode` (e.g.
      // RESULT_TOO_LARGE_FOR_JSON_FALLBACK) and sanitized `clientMessage`
      // survive to the SSE error payload. Fall back to a generic
      // statement failure only if the original wasn't an AppKitError.
      if (originalError instanceof AppKitError) {
        throw originalError;
      }
      const inner = msg.startsWith("Statement failed: ")
        ? msg.slice("Statement failed: ".length)
        : msg;
      throw ExecutionError.statementFailed(inner);
    }

    return sqlResult.data as AnalyticsResultMessage;
  }

  /**
   * Handle metric-view execution requests (`POST /api/analytics/metric/:key`).
   *
   * Mirrors {@link _handleQueryRoute}'s JSON SSE path: the outer
   * `executeStream` disables cache/retry and streams warehouse-readiness
   * (`warehouse_status`) events, then the inner `execute` builds the metric SQL
   * and delivers rows through {@link deliverJsonResult} as a `result` message.
   * The `originalError` re-throw discipline preserves each error's structured
   * `errorCode`/`clientMessage` for the SSE error payload.
   *
   * Lane dispatch is driven by the registration: an SP-lane metric runs as the
   * app service principal (shared cache); an OBO-lane metric runs
   * on-behalf-of the requesting user via `asUser(req)` (per-user cache keyed by
   * a hash of the user identity).
   */
  async _handleMetricRoute(
    req: express.Request,
    res: express.Response,
  ): Promise<void> {
    const { key } = req.params;

    logger.debug(req, "Executing metric: %s", key);

    const event = logger.event(req);
    event?.setComponent("analytics", "executeMetric").setContext("analytics", {
      metric_key: key,
      plugin: this.name,
    });

    if (!key) {
      res.status(400).json({ error: "metric key is required" });
      return;
    }

    // Resolve the registry from disk: read + parse `definitions.json` once per
    // request (no memoization). Reads through the plugin's shared `this.app`
    // (the base `Plugin`'s `AppManager`) from `config/metric-views/` under the
    // process cwd, so this is dev-tunnel aware and inherits the traversal
    // guard — the same mechanism as the sibling `.sql` query path.
    let registry: Record<string, MetricRegistration>;
    try {
      registry = await loadMetricRegistry(this.app, req, this.devFileReader);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      logger.warn(req, "Failed to load metric registry: %s", reason);
      event?.setContext("analytics", {
        metric_registry_load_error: reason,
      });
      res.status(503).json({
        error: "Metric registry not available",
        code: "METRIC_REGISTRY_LOAD_FAILED",
      });
      return;
    }

    // Own-property lookup: never resolve `key` to an inherited `Object.prototype` member.
    const registration = Object.hasOwn(registry, key)
      ? registry[key]
      : undefined;
    if (!registration) {
      // Don't echo the user-supplied `key` back in the public response.
      event?.setContext("analytics", { unknown_metric_key: key });
      res.status(404).json({ error: "Metric not found" });
      return;
    }

    // Validate the body on the canonical error path.
    // `validateMetricRequest` throws a `ValidationError` (400) whose message names only field paths, never raw values.
    let request: ReturnType<typeof validateMetricRequest>;
    try {
      request = validateMetricRequest(req.body ?? {});
    } catch (err) {
      if (err instanceof AppKitError) {
        res.status(err.statusCode).json({ error: err.message, code: err.code });
        return;
      }
      event?.setContext("analytics", {
        unexpected_error: err instanceof Error ? err.message : String(err),
        metric_key: key,
      });
      logger.warn(
        req,
        "Unexpected throw during metric request validation for %s: %s",
        key,
        err instanceof Error ? err.message : String(err),
      );
      res.status(400).json({ error: "Invalid request body" });
      return;
    }

    // Lane dispatch. The lane comes from the registration (the entry's
    // `executor` in definitions.json), NOT a URL segment or `.obo.sql`
    // filename: an OBO-lane metric runs on-behalf-of the requesting user
    // (per-user cache via `asUser(req)`), an SP-lane metric as the app service
    // principal (shared cache).
    let executor: AnalyticsPlugin;
    let executorKey: string;
    try {
      const isObo = registration.lane === "obo";
      executor = isObo ? this._asUserScoped(req) : this;
      executorKey = deriveMetricExecutorKey({
        lane: registration.lane,
        userIdentity: isObo ? this.resolveUserId(req) : undefined,
      });
    } catch (err) {
      if (err instanceof AppKitError) {
        res.status(err.statusCode).json({ error: err.message, code: err.code });
        return;
      }
      throw err;
    }

    const injectedMetadata = this.config.metricViewsMetadata;
    const allMetadata =
      injectedMetadata ??
      (await loadMetricMetadata(this.app, req, this.devFileReader));

    if (allMetadata !== undefined && !Object.hasOwn(allMetadata, key)) {
      if (injectedMetadata !== undefined) {
        logger.warn(
          req,
          "No display metadata for metric key %s in the injected metricViewsMetadata",
          key,
        );
      } else {
        logger.warn(
          req,
          "No display metadata for metric key %s — regenerate types to refresh %s",
          key,
          METRIC_METADATA_FILE,
        );
      }
    }

    // Computed here, outside the cached execute below, so a cache hit still
    // serves the current metadata. Absent config → `undefined` → the `result`
    // message omits the field (envelope-identical to `/query`).
    const metadata = selectMetricMetadata(
      allMetadata,
      key,
      request.measures,
      request.dimensions,
    );

    // Cache key. Composed over the canonicalized args (sorted measures/
    // dimensions, stable-sorted predicates, grain, timeDimension, limit, orderBy) plus
    // the `executorKey` — `"sp"` shares the cache across all users, a per-user
    // identity hash isolates OBO callers.
    const cacheConfig = {
      ...queryDefaults.cache,
      cacheKey: composeMetricCacheKey({
        metricKey: key,
        source: registration.source,
        measures: request.measures,
        dimensions: request.dimensions,
        timeGrain: request.timeGrain,
        timeDimension: request.timeDimension,
        filter: request.filter,
        format: "JSON_ARRAY",
        executorKey,
        limit: request.limit,
        orderBy: request.orderBy,
      }),
    };

    // Cache/retry/timeout scoped to the SQL execution itself (inner `execute`)
    // so the warehouse-readiness phase isn't retried and the generator value
    // never leaks into the cache.
    const sqlConfig: PluginExecuteConfig = {
      ...queryDefaults,
      cache: cacheConfig,
    };

    // Outer stream: no cache/retry — `executeStream` would otherwise wrap the
    // generator factory and cache the generator object itself. Telemetry +
    // trace context still apply.
    const streamExecutionSettings: StreamExecutionSettings = {
      default: {
        cache: { enabled: false },
        retry: { enabled: false },
      },
    };

    const startupTimeoutMs =
      this.config.warehouseStartupTimeoutMs ??
      DEFAULT_WAREHOUSE_STARTUP_TIMEOUT_MS;
    const autoStartWarehouse = this.config.autoStartWarehouse ?? true;

    const self = this;
    const withMetadata = (
      message: AnalyticsSseMessage,
    ): AnalyticsStreamMessage =>
      (metadata !== undefined
        ? { ...message, metadata }
        : message) as AnalyticsStreamMessage;

    await executor.executeStream(
      res,
      async function* (
        signal,
      ): AsyncGenerator<AnalyticsStreamMessage, void, unknown> {
        // Same composed cache key and executorKey as the inner `execute`.
        // A hit still stamps the current metadata, and does not start the warehouse.
        const cached = await executor._readCachedExecution<AnalyticsSseMessage>(
          cacheConfig.cacheKey,
          executorKey,
        );
        if (cached !== null) {
          yield withMetadata(cached);
          return;
        }

        const workspaceClient = getWorkspaceClient();
        const warehouseId = await getWarehouseId();

        // Stream warehouse-readiness updates as SSE events, then run SQL.
        const readinessUpdates = streamCallbacks<WarehouseStatusUpdate>(
          (emit) =>
            self.SQLClient.ensureWarehouseRunning(
              workspaceClient,
              warehouseId,
              {
                signal,
                timeoutMs: startupTimeoutMs,
                autoStart: autoStartWarehouse,
                onStatus: emit,
              },
            ),
        );
        for await (const update of readinessUpdates) {
          yield {
            type: "warehouse_status",
            status: {
              state: update.state as WarehouseStatus["state"],
              elapsedMs: update.elapsedMs,
            },
          };
        }

        // `execute()` reduces a thrown error to `{ status, message }`,
        // dropping the rich fields (`errorCode`, `clientMessage`). Capture the
        // original here so we can re-throw it intact — the SSE error path
        // (`StreamManager`) reads `errorCode`/`clientMessage` off it.
        let originalError: unknown;
        const sqlResult = await executor.execute(
          async (sig) => {
            try {
              const { statement, parameters } = buildMetricSql(
                registration,
                request,
              );
              const processedParams =
                await self.queryProcessor.processQueryParams(
                  statement,
                  Object.keys(parameters).length > 0 ? parameters : undefined,
                );
              // Reuse the query route's JSON delivery: INLINE JSON_ARRAY with
              // an ARROW_STREAM-inline fallback, returning plain rows in a
              // `result` message — byte-identical envelope to `/query`.
              return await self._executeJsonArrayPath(
                executor,
                statement,
                processedParams,
                sig,
              );
            } catch (err) {
              originalError = err;
              throw err;
            }
          },
          { default: sqlConfig },
          executorKey,
        );

        if (!sqlResult.ok) {
          const msg = sqlResult.message;
          const lower = msg.toLowerCase();
          if (
            lower.includes("operation was aborted") ||
            lower.includes("the request was aborted") ||
            lower.includes("statement was canceled")
          ) {
            const err = new DOMException(
              lower.includes("canceled") ? msg : "The operation was aborted.",
              "AbortError",
            );
            throw err;
          }
          // Re-throw the original error so its structured `errorCode` and
          // sanitized `clientMessage` survive to the SSE error payload. Fall
          // back to a generic statement failure only if it wasn't an
          // AppKitError.
          if (originalError instanceof AppKitError) {
            throw originalError;
          }
          const inner = msg.startsWith("Statement failed: ")
            ? msg.slice("Statement failed: ".length)
            : msg;
          throw ExecutionError.statementFailed(inner);
        }

        // Stamp the metadata onto the (possibly cached) result message; the
        // cached message never carries it.
        yield withMetadata(sqlResult.data as AnalyticsSseMessage);
      },
      streamExecutionSettings,
      executorKey,
    );
  }

  /**
   * JSON_ARRAY SSE path. Delegates the disposition/format fallback to
   * {@link deliverJsonResult} (INLINE JSON_ARRAY → on `needs-arrow-inline`,
   * INLINE ARROW_STREAM decoded to rows) and wraps the rows in a `result`
   * message. External links are never used for the JSON fallback.
   */
  private async _executeJsonArrayPath(
    executor: AnalyticsPlugin,
    query: string,
    processedParams:
      | Record<string, SQLTypeMarker | null | undefined>
      | undefined,
    signal?: AbortSignal,
    options?: { coerceScalars?: boolean },
  ): Promise<AnalyticsSseMessage> {
    const result = await deliverJsonResult(
      executor,
      query,
      processedParams,
      signal,
      options,
    );
    return makeResultMessage(result.data, {
      status: result.status,
      statement_id: result.statement_id,
    });
  }

  /**
   * Attach the real column names so the client can relabel the positional
   * Arrow schema (Databricks encodes ARROW_STREAM columns as col_0, …).
   *
   * Small schemas ride `X-Appkit-Arrow-Columns` directly. A very wide schema
   * whose URL-encoded names would blow the HTTP header size limit instead
   * advertises the statement id in `X-Appkit-Arrow-Columns-Ref`, and the
   * client fetches the names from `GET /columns/:statementId`.
   */
  private _setArrowColumnsHeader(
    res: express.Response,
    columnsRef: ArrowDeliveryOut,
  ): void {
    const names = columnsRef.columnNames;
    if (!names || names.length === 0) return;

    const encoded = encodeURIComponent(JSON.stringify(names));
    if (encoded.length <= MAX_ARROW_COLUMNS_HEADER_BYTES) {
      res.setHeader("X-Appkit-Arrow-Columns", encoded);
      return;
    }
    if (columnsRef.statementId) {
      res.setHeader("X-Appkit-Arrow-Columns-Ref", columnsRef.statementId);
    } else {
      logger.warn(
        "Arrow column names exceed the header limit and no statement id is available for the fallback endpoint; client will fall back to the raw schema names",
      );
    }
  }

  /**
   * ARROW_STREAM query handler: stream the raw Arrow IPC bytes back as the
   * HTTP response body — no SSE, no server-side stash, no second
   * `/arrow-result` request.
   *
   * The first chunk is pulled before headers are sent so a failure still
   * yields a clean JSON error; once bytes are in flight a mid-stream failure
   * can only abort the socket. Warehouse readiness is awaited only when the
   * inline result is not already cached (no SSE progress on this path) — a
   * no-op for a warm warehouse, a blocking wait on a cold start. Runs under
   * the user's context for `.obo.sql` queries.
   */
  private async _handleArrowStreamQuery(
    req: express.Request,
    res: express.Response,
    query_key: string,
    query: string,
    isAsUser: boolean,
    parameters: IAnalyticsQueryRequest["parameters"],
  ): Promise<void> {
    const executor = isAsUser ? this._asUserScoped(req) : this;
    const executorKey = isAsUser ? this.resolveUserId(req) : "global";
    const abortController = new AbortController();
    const onClose = () => abortController.abort();
    res.on("close", onClose);
    const signal = abortController.signal;

    // Fail-fast: bound the wait for the first byte (warehouse readiness +
    // execute + first chunk) so a stuck/overloaded warehouse returns a clear
    // 503 instead of hanging until the client gives up. Cleared once the
    // first chunk arrives — a legitimately long stream is never interrupted.
    const firstByteTimeoutMs =
      this.config.arrowFirstByteTimeoutMs ??
      DEFAULT_ARROW_FIRST_BYTE_TIMEOUT_MS;
    let timedOut = false;
    const failFast = setTimeout(() => {
      timedOut = true;
      abortController.abort();
    }, firstByteTimeoutMs);

    try {
      const processedParams = await this.queryProcessor.processQueryParams(
        query,
        parameters,
      );

      const warehouseId = await getWarehouseId();

      // Populated by `deliverArrowBytesWithFallback` from the result manifest
      // before the first chunk is yielded, so the header below carries the
      // real names.
      const columnsRef: ArrowDeliveryOut = {};
      const bytes = deliverArrowBytesWithFallback(
        this._arrowCachingExecutor(
          executor,
          query_key,
          query,
          parameters,
          executorKey,
          signal,
        ),
        this.SQLClient,
        query,
        processedParams,
        columnsRef,
        signal,
        {
          capabilityHint: this._arrowCapability.get(warehouseId),
          onCapabilityResolved: (capability) =>
            this._arrowCapability.set(warehouseId, capability),
        },
      );
      const first = await bytes.next();
      // First byte in hand — stop the fail-fast clock.
      clearTimeout(failFast);

      res.setHeader("Content-Type", "application/vnd.apache.arrow.stream");
      res.setHeader("Cache-Control", "no-store");
      this._setArrowColumnsHeader(res, columnsRef);

      if (!first.done) {
        await writeChunk(res, first.value);
        for await (const buf of bytes) {
          await writeChunk(res, buf);
        }
      }
      res.end();
    } catch (error) {
      clearTimeout(failFast);
      // Fail-fast timeout: the warehouse never produced a first byte. This also
      // aborts the signal, so it must be handled before the generic
      // `signal.aborted` branch below. Headers aren't sent yet (we time out
      // before the first chunk), so a clean 503 is still possible.
      if (timedOut) {
        logger.warn(
          "Arrow query timed out before first byte after %dms",
          firstByteTimeoutMs,
        );
        res.status(503).json({
          error:
            "The SQL warehouse is starting or overloaded and did not respond in time. Please retry.",
          errorCode: "WAREHOUSE_UNAVAILABLE",
          plugin: this.name,
        });
        return;
      }
      // Client disconnect / unmount aborts the signal (see `onClose`). That's
      // routine UI behavior, not a server error — tear down quietly whether it
      // fires before or after headers. Checked before the headersSent branch so
      // a mid-stream disconnect doesn't spam ERROR logs / alerting.
      if (signal.aborted) {
        if (res.headersSent) res.destroy();
        else res.end();
        return;
      }
      if (res.headersSent) {
        logger.error("Arrow query stream failed mid-flight: %O", error);
        res.destroy(error instanceof Error ? error : new Error(String(error)));
        return;
      }
      logger.error("Arrow query error: %O", error);
      // Do not echo upstream / SDK error text — it can include statement
      // fragments and correlation ids. Keep the structured code so the
      // client can branch (e.g. RESULT_TOO_LARGE_FOR_JSON_FALLBACK,
      // ARROW_DELIVERY_UNSUPPORTED, IDENTITY_EXPIRED).
      const errorCode =
        error instanceof IdentityExpiredError
          ? error.code
          : error instanceof ExecutionError
            ? error.errorCode
            : undefined;
      res.status(error instanceof AppKitError ? error.statusCode : 500).json({
        // `clientMessage` is the sanitized, actionable text (e.g. "Re-run with
        // JSON_ARRAY" for ARROW_DELIVERY_UNSUPPORTED); it never carries raw
        // warehouse/SDK strings. Fall back to a generic message otherwise.
        error:
          error instanceof AppKitError
            ? error.clientMessage
            : "Unable to execute query",
        errorCode,
        plugin: this.name,
      });
    } finally {
      res.off("close", onClose);
    }
  }

  /**
   * Await SQL warehouse readiness for the direct-binary Arrow path. There is no
   * SSE progress channel here — readiness is simply awaited, bounded by the
   * caller's abort signal / fail-fast timeout. Invoked via the request executor
   * (`asUser(req)` for `.obo.sql`) so `getWorkspaceClient()` resolves in the
   * correct identity context rather than defaulting to the service principal.
   */
  async _ensureArrowWarehouseReady(signal: AbortSignal): Promise<void> {
    const workspaceClient = getWorkspaceClient();
    const warehouseId = await getWarehouseId();
    const startupTimeoutMs =
      this.config.warehouseStartupTimeoutMs ??
      DEFAULT_WAREHOUSE_STARTUP_TIMEOUT_MS;
    const autoStart = this.config.autoStartWarehouse ?? true;
    await this.SQLClient.ensureWarehouseRunning(workspaceClient, warehouseId, {
      signal,
      timeoutMs: startupTimeoutMs,
      autoStart,
      onStatus: () => {},
    });
  }

  /**
   * Wrap an executor so INLINE attempts are served from (and populate) the same
   * per-user TTL cache the JSON path uses — otherwise every arrow chart render
   * is a fresh warehouse execution, unlike its JSON twin. Caching is
   * deliberately scoped to inline results:
   *
   * - INLINE results are bounded (<=25 MiB) and have the same lifecycle as
   *   cached JSON rows — safe to cache, keyed by the requested format.
   * - EXTERNAL_LINKS results carry short-lived pre-signed URLs that expire in
   *   minutes; caching them would serve dead links, so those pass through
   *   uncached (only the tiny link metadata would be cached anyway).
   *
   * Uses `this.cache.getOrExecute` directly rather than `this.execute()`
   * because `execute()` reduces a thrown error to `{ ok:false, message }`,
   * dropping the `errorCode` the capability fallback classifies on. The cache
   * re-throws `AppKitError`s intact and never caches a rejection, so delivery
   * still sees the structured rejection.
   */
  private _arrowCachingExecutor(
    executor: AnalyticsPlugin,
    query_key: string,
    query: string,
    parameters: IAnalyticsQueryRequest["parameters"],
    executorKey: string,
    readySignal: AbortSignal,
  ): QueryExecutor {
    const hashedQuery = this.queryProcessor.hashQuery(query);
    const cache = this.cache;
    const enabled = this.config.cache?.enabled ?? queryDefaults.cache?.enabled;
    const ttl = this.config.cache?.ttl ?? queryDefaults.cache?.ttl;
    // One readiness wait per request. Runs on `executor` so `.obo.sql` starts
    // the warehouse as the user, matching the statement that follows.
    let readiness: Promise<void> | undefined;
    const ensureReady = () => {
      readiness ??= executor._ensureArrowWarehouseReady(readySignal);
      return readiness;
    };
    return {
      query: async (q, params, formatParameters, signal) => {
        // The getOrExecute key includes formatParameters, which this call
        // receives. EXTERNAL_LINKS (and a disabled cache) never build that
        // key — readiness still runs. A hit returns before readiness.
        const key =
          enabled && formatParameters.disposition === "INLINE"
            ? [
                "analytics:query:arrow",
                JSON.stringify(formatParameters),
                query_key,
                JSON.stringify(parameters),
                hashedQuery,
                executorKey,
              ]
            : undefined;
        if (key) {
          const cached = await cache.get(cache.generateKey(key, executorKey));
          if (cached !== null) return cached;
        }

        await ensureReady();

        if (!key) {
          return executor.query(q, params, formatParameters, signal);
        }
        // The shared signal dedupes concurrent renders (e.g. React StrictMode
        // double-mount).
        return cache.getOrExecute(
          key,
          (sharedSignal) =>
            executor.query(q, params, formatParameters, sharedSignal ?? signal),
          executorKey,
          { ttl, callerSignal: signal },
        );
      },
    };
  }

  /**
   * Execute a SQL query using the current execution context.
   *
   * When called directly: uses service principal credentials.
   * When called via asUser(req).query(...): uses user's credentials.
   *
   * @example
   * ```typescript
   * // Service principal execution
   * const result = await analytics.query("SELECT * FROM table")
   *
   * // User context execution (in route handler)
   * const result = await appkit.asUser(req).analytics.query("SELECT * FROM table")
   * ```
   */
  async query(
    query: string,
    parameters?: Record<string, SQLTypeMarker | null | undefined>,
    formatParameters?: Record<string, any>,
    signal?: AbortSignal,
  ): Promise<any> {
    const workspaceClient = getWorkspaceClient();
    const warehouseId = await getWarehouseId();

    const { statement, parameters: sqlParameters } =
      this.queryProcessor.convertToSQLParameters(query, parameters);

    const response = await this.SQLClient.executeStatement(
      workspaceClient,
      {
        statement,
        warehouseId,
        parameters: sqlParameters,
        ...formatParameters,
      },
      signal,
    );

    return response.result;
  }

  /** Run a named analytics query as the app or, for .obo.sql, the caller. */
  async runQuery(
    queryKey: string,
    parameters?: Record<string, SQLTypeMarker | null | undefined>,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>[]> {
    return this._runQuery(queryKey, parameters, signal);
  }

  private async _runQuery(
    queryKey: string,
    parameters: Record<string, SQLTypeMarker | null | undefined> | undefined,
    signal: AbortSignal | undefined,
    expected?: { query: string; isAsUser: boolean },
  ): Promise<Record<string, unknown>[]> {
    signal?.throwIfAborted();
    const result = await this.app.getAppQuery(queryKey);
    if (!result) throw new Error(`Query not found: ${queryKey}`);
    if (expected) {
      if (
        result.query !== expected.query ||
        result.isAsUser !== expected.isAsUser
      ) {
        throw new Error(
          `Query ${queryKey} changed after tools were built; restart the app`,
        );
      }
      assertReadOnlySql(result.query);
    }
    const execute = async () => {
      if (result.isAsUser && !getCallerContext() && !isDevOboFallback()) {
        throw AuthenticationError.missingToken("user token");
      }
      const executorKey = result.isAsUser ? getCurrentPrincipalKey() : "global";
      await this.SQLClient.ensureWarehouseRunning(
        getWorkspaceClient(),
        await getWarehouseId(),
        {
          signal,
          timeoutMs:
            this.config.warehouseStartupTimeoutMs ??
            DEFAULT_WAREHOUSE_STARTUP_TIMEOUT_MS,
          autoStart: this.config.autoStartWarehouse ?? true,
          onStatus: () => {},
        },
      );
      signal?.throwIfAborted();
      const message = await this._executeNamedQueryJson(
        this,
        queryKey,
        result.query,
        parameters,
        executorKey,
        "JSON_ARRAY",
        signal,
      );
      return message.data ?? [];
    };
    return result.isAsUser ? execute() : runOutsideCallerScope(execute);
  }

  /** Expose selected read-only named queries as agent tools. */
  queries(opts?: import("../../core/agent/types").QueryToolsOptions) {
    const registry = buildQueryTools(
      this.app.queriesDir,
      opts,
      (name, params, signal, expected) =>
        this._runQuery(name, params, signal, expected),
    );
    for (const [name, entry] of Object.entries(registry)) {
      registry[name] = this.queryTools[name] ?? entry;
      this.queryTools[name] = registry[name];
    }
    return buildToolkitEntries(this.name, registry, { prefix: "" });
  }

  async shutdown(): Promise<void> {
    this.streamManager.abortAll();
  }

  private tools = {
    query: defineTool({
      description:
        "Execute a read-only SQL query against the Databricks SQL warehouse. Only SELECT, WITH, SHOW, EXPLAIN, and DESCRIBE statements are accepted; writes are rejected. Returns the query results as JSON.",
      schema: analyticsQueryToolSchema,
      outputSchema: toOutputJSONSchema(analyticsQueryToolOutput),
      annotations: {
        effect: "read",
        requiresUserContext: true,
      },
      autoInheritable: true,
      execute: (args, signal) => {
        assertReadOnlySql(args.query);
        return this.query(args.query, undefined, undefined, signal);
      },
    }),
  };

  getAgentTools(): AgentToolDefinition[] {
    return toolsFromRegistry(this.tools);
  }

  async executeAgentTool(
    name: string,
    args: unknown,
    signal?: AbortSignal,
  ): Promise<unknown> {
    return executeFromRegistry(
      name.startsWith("query.") ? this.queryTools : this.tools,
      name,
      args,
      signal,
    );
  }

  /**
   * Returns the plugin's tools as a keyed record of `ToolkitEntry` markers.
   * Called by the agents plugin (via `resolveToolkitFromProvider`) to spread
   * a filtered, renamed view of the plugin's tools into an agent's tool
   * index. Inside the function form of `AgentDefinition.tools`, callers
   * reach this method via `plugins.analytics.toolkit(opts)`.
   */
  toolkit(opts?: import("../../core/agent/types").ToolkitOptions) {
    return buildToolkitEntries(this.name, this.tools, opts);
  }

  /**
   * Returns the public exports for the analytics plugin.
   * Note: `asUser()` is automatically added by AppKit.
   */
  exports() {
    return {
      /**
       * Execute a SQL query using service principal credentials.
       */
      query: this.query,
      runQuery: this.runQuery,
    };
  }
}

/** Arguments of the analytics `query` tool. */
export const analyticsQueryToolSchema = z.object({
  query: z
    .string()
    .describe(
      "The SQL query to execute. Must be a SELECT, WITH, SHOW, EXPLAIN, or DESCRIBE statement.",
    ),
});

// What `query()` returns: the statement result, its rows as `data`.
const analyticsQueryToolOutput = z.looseObject({
  data: z.array(z.record(z.string(), z.unknown())).optional(),
  columnNames: z.array(z.string()).optional(),
  columnTypes: z.array(z.unknown()).optional(),
});

/**
 * Write one chunk to the response honoring backpressure: if the socket
 * buffer is full (`res.write` returns false), wait for `drain` before
 * resolving so a slow client can't balloon Node's internal write queue and
 * defeat the constant-memory goal of streaming.
 *
 * @internal exported for unit testing the backpressure/disconnect behavior.
 */
export function writeChunk(
  res: express.Response,
  bytes: Uint8Array,
): Promise<void> {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // If the socket is already gone, `res.write` won't return true and the
  // `drain`/`close`/`error` events have already fired — so the promise below
  // would never settle, wedging the for-await loop and the upstream reader.
  // Reject up front instead.
  if (res.destroyed || res.writableEnded) {
    return Promise.reject(
      new DOMException("The response stream closed", "AbortError"),
    );
  }
  if (res.write(buf)) return Promise.resolve();
  // Backpressured: resolve on `drain`, but also settle on `close`/`error`. A
  // client that disconnects mid-backpressure never emits `drain` on the
  // destroyed socket, so waiting on `drain` alone would wedge this promise —
  // and with it the awaiting for-await loop and the upstream Arrow reader —
  // forever. Rejecting instead unwinds the stream so its `finally` can cancel
  // the reader.
  return new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      res.off("drain", onDrain);
      res.off("close", onClose);
      res.off("error", onClose);
    };
    const onDrain = () => {
      cleanup();
      resolve();
    };
    const onClose = () => {
      cleanup();
      reject(new DOMException("The response stream closed", "AbortError"));
    };
    res.once("drain", onDrain);
    res.once("close", onClose);
    res.once("error", onClose);
  });
}

/**
 * Fail-fast ceiling on the wait for the first Arrow byte (warehouse
 * readiness + execute + first chunk). Past this a stuck/overloaded warehouse
 * yields a clear 503 instead of hanging. Override per plugin via
 * `arrowFirstByteTimeoutMs`.
 */
const DEFAULT_ARROW_FIRST_BYTE_TIMEOUT_MS = 120_000;

/**
 * Byte ceiling for the `X-Appkit-Arrow-Columns` header value. Beyond this (a
 * very wide schema) the names are served via the `/columns/:statementId`
 * fallback endpoint instead of the header. Kept well under the common ~8 KiB
 * per-header limit.
 */
const MAX_ARROW_COLUMNS_HEADER_BYTES = 6000;

/**
 * @internal
 */
export const analytics = toPlugin(AnalyticsPlugin);
