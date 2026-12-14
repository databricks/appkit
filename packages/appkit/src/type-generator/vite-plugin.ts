import { existsSync } from "node:fs";
import path from "node:path";

import type { Plugin } from "vite";

import { METRIC_CONFIG_FILE } from "../../../shared/src/schemas/metric-fqn";
import { createLogger } from "../logging/logger";
import {
  DATABASE_OPERATIONS_TYPES_FILE,
  DATABASE_TYPES_FILE,
  DatabaseTypegenError,
  generateDatabaseOperations,
  generateDatabaseTypes,
} from "./database";
import {
  ANALYTICS_TYPES_FILE,
  generateFromEntryPoint,
  TYPES_DIR,
  TypegenFatalError,
  TypegenSyntaxError,
} from "./index";
import type { PreflightMode } from "./preflight";
import { createTypegenWorkspaceClient } from "./typegen-client";
import {
  getWarehouseState,
  startWarehouse,
  waitUntilRunning,
} from "./warehouse-status";

const logger = createLogger("type-generator:vite-plugin");

/**
 * How long the DEV background watcher waits for a STARTING warehouse to reach
 * RUNNING before giving up. Short relative to the CLI's preflight budget: this
 * is a best-effort "regenerate once the warehouse warms up" convenience, not a
 * gate, so we'd rather stop polling than hold a detached task open for minutes.
 */
const DEV_WAREHOUSE_WATCH_MAX_MS = 60_000;

/**
 * Options for the AppKit types plugin.
 */
interface AppKitTypesPluginOptions {
  /* Path to the output d.ts file (relative to client folder). */
  outFile?: string;
  /**
   * Path to the metric registry `.ts` file (relative to client folder).
   * Defaults to a sibling of `outFile`, computed by the generator. The
   * generated source carries both the `declare module` augmentation and the
   * runtime `metricViewsMetadata` const, so it is a real `.ts`, not a `.d.ts`.
   */
  mvOutFile?: string;
  /**
   * Folders to watch for changes. Defaults to `config/queries` and
   * `config/metric-views`. When overridden, include a `queries` folder and/or a
   * `metric-views` folder — they are resolved by their trailing path segment.
   * Database schema and operation sources are watched independently.
   */
  watchFolders?: string[];
}

/**
 * Vite plugin to generate types for AppKit queries.
 * Calls generateFromEntryPoint under the hood.
 * @param options - Options to override default values.
 * @returns Vite plugin to generate types for AppKit queries.
 */
export function appKitTypesPlugin(options?: AppKitTypesPluginOptions): Plugin {
  let outFile: string;
  let mvOutFile: string | undefined;
  let watchFolders: string[];
  // The queries + metric-views config folders, resolved in `configResolved`.
  // Passed explicitly into generateFromEntryPoint so neither is inferred from
  // `watchFolders` ordering (which used to assume queries was `watchFolders[0]`).
  let queryFolder: string | undefined;
  let metricViewsFolder: string | undefined;
  let appRoot: string;
  let databaseFolder: string;
  let serverDatabaseFolder: string;

  // Single-flight state for runGenerate(). `inFlight` is the promise of the
  // currently-running drain (null when idle); `queued` records that a trigger
  // arrived while a run was active so exactly ONE trailing run fires afterwards
  // (latest-wins — coalesces any number of overlapping triggers into a single
  // rerun). `queued` is read/cleared synchronously inside the drain loop so a
  // trigger landing in any window is caught before the drain exits.
  //
  // `pendingMode` is the mode the next generate should run in (latest-wins, like
  // `queued`): the foreground build runs non-blocking in dev (instant degrade)
  // while the background warehouse watch runs blocking (real DESCRIBEs). A
  // blocking watch trigger that lands while a non-blocking foreground run is in
  // flight therefore still describes when its trailing run fires.
  let inFlight: Promise<void> | null = null;
  let queued = false;
  let pendingMode: PreflightMode = "non-blocking";

  // The currently-armed DEV background warehouse watch, if any. Aborting it
  // stops a pending waitUntilRunning (server shutdown, or a newer arm replacing
  // an older one).
  let watchController: AbortController | null = null;

  /**
   * Generate types once in the given preflight {@link PreflightMode}. Never
   * throws in dev (logs instead); in production it rethrows so the build fails.
   * This is the un-guarded core — callers should go through {@link runGenerate}
   * so concurrent triggers can't race-write the .d.ts.
   *
   * @param mode - preflight policy for this run. The foreground build passes a
   *   NODE_ENV-derived mode (blocking in production, non-blocking in dev so it
   *   degrades instantly); the background warehouse watch passes "blocking" so
   *   its regenerate actually DESCRIBEs and lands real (non-degraded) types.
   */
  async function generateOnce(mode: PreflightMode) {
    try {
      const warehouseId = process.env.DATABRICKS_WAREHOUSE_ID || "";

      if (!warehouseId) {
        logger.debug("Warehouse ID not found. Skipping type generation.");
      } else if (hasAnalyticsSources()) {
        await generateFromEntryPoint({
          outFile,
          queryFolder,
          metricViewsFolder,
          warehouseId,
          noCache: false,
          mode,
          mvOutFile,
        });
      }

      // Database declarations need no warehouse. Generating them last keeps the
      // query and metric-view outputs independent of a schema failure.
      await generateDatabase();
    } catch (error) {
      // TypegenSyntaxError / TypegenFatalError carry a complete, actionable
      // report in their message. Their stack frames and attached query arrays
      // point into appkit internals and only add noise, so surface just the
      // message — both when failing the prod build and when logging in dev.
      const isTypegenError =
        error instanceof TypegenSyntaxError ||
        error instanceof TypegenFatalError ||
        error instanceof DatabaseTypegenError;

      // throw in production to fail the build
      if (process.env.NODE_ENV === "production") {
        if (isTypegenError) error.stack = error.message;
        throw error;
      }

      if (isTypegenError) {
        logger.error("%s", error.message);
      } else {
        logger.error("Error generating types: %O", error);
      }
    }
  }

  /**
   * Schema declarations, then operation contracts. Both always run, so a
   * schema failure also neutralizes the operations; the first failure wins.
   * A production build is strict: an operation without authorization fails it.
   */
  async function generateDatabase(): Promise<void> {
    const typesDir = path.dirname(outFile);
    const failures: unknown[] = [];
    for (const step of [
      () =>
        generateDatabaseTypes({
          schemaFile: path.join(databaseFolder, "schema.ts"),
          outFile: path.join(typesDir, DATABASE_TYPES_FILE),
        }),
      () =>
        generateDatabaseOperations({
          appRoot,
          outFile: path.join(typesDir, DATABASE_OPERATIONS_TYPES_FILE),
          strict: process.env.NODE_ENV === "production",
        }),
    ]) {
      try {
        await step();
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length > 0) throw failures[0];
  }

  /**
   * Whether this project has anything for the warehouse-backed passes to read.
   * A database-only project activates the plugin without them, so the query and
   * metric-view work — and the warehouse it would warm up — must stay dormant.
   */
  function hasAnalyticsSources(): boolean {
    return (
      (queryFolder !== undefined && existsSync(queryFolder)) ||
      (metricViewsFolder !== undefined && existsSync(metricViewsFolder))
    );
  }

  /**
   * Single-flight wrapper around {@link generateOnce}. The initial build, the
   * .sql watcher, and the DEV warehouse watch all route through here so they can
   * never run typegen concurrently (which would race-write the .d.ts).
   *
   * If a run is already in flight, this does NOT start a second one — it records
   * the requested mode and sets a trailing flag so exactly one more run fires
   * after the current finishes, coalescing any number of overlapping triggers
   * (latest-wins, including the mode: a blocking watch trigger that arrives mid
   * non-blocking foreground run still describes when its trailing run fires).
   *
   * @param mode - preflight policy for this run. Recorded into `pendingMode`,
   *   which the drain reads for each generate (latest trigger wins).
   * @returns A promise that resolves when this trigger's work (including any
   *   trailing run it scheduled) has completed.
   */
  function runGenerate(mode: PreflightMode): Promise<void> {
    pendingMode = mode;

    if (inFlight) {
      // A run is active: remember that another trigger arrived and ride out the
      // current run. One trailing run then covers all coalesced triggers and
      // runs in the latest requested mode (recorded above).
      queued = true;
      return inFlight;
    }

    // Drain in a loop rather than recursing after a single queued-check: a
    // trigger can land in the window between generateOnce() resolving and the
    // check, so we re-test `queued` until it's clear. Critically, `inFlight` is
    // cleared synchronously in the SAME tick as the final `queued === false`
    // observation — never deferred to a .finally microtask — so there's no
    // window where a trigger sees `inFlight` set but the drain has already
    // decided to exit. The guard stays held for the whole drain, so concurrent
    // triggers only ever set the flag; they never start a parallel generate.
    const drain = async (): Promise<void> => {
      while (true) {
        queued = false;
        // Snapshot the mode synchronously alongside clearing `queued` so a
        // trigger landing during this generate is observed (via `queued`) on the
        // next loop with its own mode, not silently dropped.
        const runMode = pendingMode;
        await generateOnce(runMode);
        // Synchronous check + clear, atomic w.r.t. other (synchronous) callers.
        if (!queued) {
          inFlight = null;
          return;
        }
      }
    };

    inFlight = drain();
    return inFlight;
  }

  /**
   * DEV-only: get the warehouse to RUNNING in the background and regenerate with
   * real (non-degraded) types once it is — without blocking dev startup. The
   * foreground build only ever degrades in dev (instant `unknown`/cached types),
   * so this is what lands actual DESCRIBE results in the editor for EVERY
   * reachable warehouse state, not just one that happens to already be warm.
   *
   * Post-probe behaviour by state:
   *  - RUNNING → describe right away (the dev foreground degraded, so a running
   *    warehouse would otherwise never get real types). `waitUntilRunning`
   *    returns immediately for an already-running warehouse, then the blocking
   *    regenerate fires.
   *  - STARTING → it's already coming up; just wait for RUNNING, then describe.
   *  - STOPPED / STOPPING → kick off a start, wait for RUNNING, then describe.
   *  - DELETED / DELETING → return (a deleted warehouse can't be started, and
   *    blocking typegen would treat it as fatal); leave the degraded types.
   *
   * No-op in production or without a warehouse id. Replaces any previously-armed
   * watch (aborting it first). Fully self-contained: it never throws into the
   * caller and never re-arms itself. The whole lifecycle is abortable via the
   * shared {@link watchController} — its signal is threaded into
   * `waitUntilRunning`, so a dev-server shutdown cancels a pending wait — and the
   * regenerate routes through {@link runGenerate} so it can't race-write the
   * .d.ts with the foreground degrade or a `.sql` re-trigger.
   *
   * The regenerate runs in "blocking" mode (not the foreground's non-blocking)
   * so it actually DESCRIBEs the now-RUNNING warehouse and lands real types —
   * the whole point of warming the warehouse in the background.
   */
  function armWarehouseWatch(): void {
    if (process.env.NODE_ENV === "production") return;
    if (!hasAnalyticsSources()) return;

    const warehouseId = process.env.DATABRICKS_WAREHOUSE_ID || "";
    if (!warehouseId) return;

    // Supersede any in-flight watch so we never run two concurrently.
    watchController?.abort();
    const controller = new AbortController();
    watchController = controller;
    const { signal } = controller;

    void (async () => {
      try {
        const client = createTypegenWorkspaceClient();
        const state = await getWarehouseState(client, warehouseId);
        // Closed or superseded while the status request was in flight.
        if (signal.aborted) return;

        // A deleted/deleting warehouse can't be started and blocking typegen
        // would treat it as fatal — leave the degraded types and stop. Every
        // other state (including RUNNING) proceeds to wait-then-describe so the
        // dev editor gets real types, not just the foreground's degraded ones.
        if (state === "DELETED" || state === "DELETING") {
          return;
        }

        // Stopped/stopping won't reach RUNNING on its own — nudge it. RUNNING and
        // STARTING need no start (RUNNING is already up; STARTING is coming up),
        // so don't issue a redundant one. A failed start is non-fatal: give up
        // silently rather than throw out of the detached task (the developer
        // still has degraded/cached types).
        let startedByUs = false;
        if (state === "STOPPED" || state === "STOPPING") {
          try {
            logger.debug("Warehouse is %s; starting it.", state);
            await startWarehouse(client, warehouseId);
            startedByUs = true;
          } catch {
            return;
          }
        }

        // Wait for RUNNING. For an already-RUNNING warehouse this returns on the
        // first poll; for STARTING/STOPPED it polls (abortably) until the
        // warehouse warms up, a terminal state, or the deadline.
        const final = await waitUntilRunning(client, warehouseId, {
          maxMs: DEV_WAREHOUSE_WATCH_MAX_MS,
          signal,
          // We just issued the start, so the first poll(s) often still report
          // STOPPED/STOPPING before the start propagates. Poll through those
          // instead of bailing, or the regenerate would never fire. When we
          // didn't start it (RUNNING/STARTING branch), keep the default terminal
          // states.
          treatStoppedAsTransient: startedByUs,
        });

        if (final === "RUNNING" && !signal.aborted) {
          logger.debug("Warehouse is RUNNING; regenerating types.");
          // Blocking: the warehouse is RUNNING now, so describe it and emit real
          // (non-degraded) types — unlike the foreground dev run, which degraded.
          // Routed through the single-flight guard so it coalesces with the
          // foreground degrade / any `.sql` re-trigger instead of racing them.
          await runGenerate("blocking");
        }
      } catch {
        // Detached background task: any failure (timeout, abort, connectivity,
        // auth) is non-fatal — the developer still has degraded/cached types.
      }
    })();
  }

  return {
    name: "appkit-types",

    apply() {
      const warehouseId = process.env.DATABRICKS_WAREHOUSE_ID || "";
      const typesDir = path.dirname(
        path.resolve(
          process.cwd(),
          options?.outFile ?? `shared/${TYPES_DIR}/${ANALYTICS_TYPES_FILE}`,
        ),
      );
      // A declared schema or operation needs no warehouse, and an
      // already-generated output must still be neutralized after its source
      // is deleted.
      const hasDatabase = [
        path.join(process.cwd(), "config", "database", "schema.ts"),
        path.join(process.cwd(), "server", "database", "routes"),
        path.join(process.cwd(), "server", "database", "routes.gen.ts"),
        path.join(typesDir, DATABASE_TYPES_FILE),
        path.join(typesDir, DATABASE_OPERATIONS_TYPES_FILE),
      ].some((file) => existsSync(file));

      if (!warehouseId && !hasDatabase) {
        logger.debug("Warehouse ID not found. Skipping type generation.");
        return false;
      }

      // Run when either config surface exists. Metric-view types are
      // independent of `.sql` queries, so a metric-only project (a
      // `config/metric-views/` with no `config/queries/`) must still activate
      // the plugin.
      const hasQueries = existsSync(
        path.join(process.cwd(), "config", "queries"),
      );
      const hasMetricViews = existsSync(
        path.join(process.cwd(), "config", "metric-views"),
      );
      if (!hasQueries && !hasMetricViews && !hasDatabase) {
        return false;
      }

      return true;
    },

    configResolved(config) {
      const projectRoot = path.resolve(config.root, "..");
      outFile = path.resolve(
        projectRoot,
        options?.outFile ?? `shared/${TYPES_DIR}/${ANALYTICS_TYPES_FILE}`,
      );
      // The metric out-path resolves against projectRoot only when explicitly
      // provided; an unset option passes through as undefined so the generator
      // computes its sibling-of-outFile default. In the all-defaults case the
      // final path is identical (the default outFile above lives in
      // shared/<TYPES_DIR>/), and a customized outFile now keeps its metric
      // sibling next to it instead of pinning it under shared/.
      mvOutFile =
        options?.mvOutFile !== undefined
          ? path.resolve(projectRoot, options.mvOutFile)
          : undefined;

      const defaultQueryFolder = path.join(process.cwd(), "config", "queries");
      const defaultMetricViewsFolder = path.join(
        process.cwd(),
        "config",
        "metric-views",
      );
      appRoot = process.cwd();
      databaseFolder = path.join(appRoot, "config", "database");
      serverDatabaseFolder = path.join(appRoot, "server", "database");
      watchFolders = options?.watchFolders ?? [
        defaultQueryFolder,
        defaultMetricViewsFolder,
      ];

      // Resolve the two config folders explicitly rather than assuming a
      // position in `watchFolders`. With a custom `watchFolders`, match by the
      // trailing segment; otherwise use the computed defaults.
      if (options?.watchFolders) {
        queryFolder = watchFolders.find((f) => path.basename(f) === "queries");
        metricViewsFolder = watchFolders.find(
          (f) => path.basename(f) === "metric-views",
        );
      } else {
        queryFolder = defaultQueryFolder;
        metricViewsFolder = defaultMetricViewsFolder;
      }
    },

    buildStart() {
      // Production: block the build on this generate (and surface failures).
      // The watch is a dev-only no-op, so just run typegen.
      if (process.env.NODE_ENV === "production") {
        return runGenerate("blocking");
      }

      // Dev: don't block startup waiting on typegen. The foreground generate runs
      // non-blocking — it skips the warehouse entirely and writes degraded
      // (cached/`unknown`) types instantly. Then arm the warehouse watch so the
      // warehouse gets a one-shot BLOCKING regenerate (real types) in the
      // background for EVERY reachable state: RUNNING describes right away, while
      // STARTING/STOPPED are waited (and started) until they reach RUNNING.
      void runGenerate("non-blocking");
      armWarehouseWatch();
    },

    configureServer(server) {
      server.watcher.add(watchFolders);
      server.watcher.add([databaseFolder, serverDatabaseFolder]);

      // A path-segment match, so `queries-old/` is not inside `queries/`.
      const isInside = (folder: string, file: string): boolean => {
        const relative = path.relative(folder, path.resolve(file));
        return !relative.startsWith("..") && !path.isAbsolute(relative);
      };

      // Shared schemas and policies commonly live beside routes/. Generated
      // outputs must not trigger their own generation again.
      const isDatabaseSource = (changedFile: string): boolean => {
        const normalizedFile = path.resolve(changedFile);
        return (
          /\.(?:[cm]?ts|tsx)$/.test(normalizedFile) &&
          !/\.(?:gen|d)\.[cm]?tsx?$/.test(normalizedFile) &&
          [databaseFolder, serverDatabaseFolder].some((folder) =>
            isInside(folder, normalizedFile),
          )
        );
      };

      const onSourceChange = (changedFile: string) => {
        if (isDatabaseSource(changedFile)) {
          void runGenerate("non-blocking");
          return;
        }

        const isWatchedFile = watchFolders.some((folder) =>
          isInside(folder, changedFile),
        );

        // The metric config is `definitions.json` — a far more generic name
        // than the old `metric-views.json`. Match it by DIRECTORY, not bare
        // basename: only a `definitions.json` sitting directly in the
        // metric-views folder is the config (a `definitions.json` elsewhere in
        // a watched tree must not trigger a regenerate).
        const isMetricConfig =
          metricViewsFolder !== undefined &&
          path.basename(changedFile) === METRIC_CONFIG_FILE &&
          path.dirname(path.resolve(changedFile)) ===
            path.resolve(metricViewsFolder);

        if (isWatchedFile && (changedFile.endsWith(".sql") || isMetricConfig)) {
          // Route through the single-flight runner (was fire-and-forget
          // generate(), which could race the initial build / watch). This is a
          // dev-only hook, so degrade instantly (non-blocking), then re-arm the
          // warehouse watch so the changed query or metric-view source is
          // re-described in the background against the running warehouse (or
          // once a still-starting one warms up), landing fresh
          // blocking-described types.
          void runGenerate("non-blocking");
          armWarehouseWatch();
        }
      };
      server.watcher.on("change", onSourceChange);
      server.watcher.on("add", onSourceChange);
      server.watcher.on("unlink", onSourceChange);

      // Tear down any pending warehouse watch when the dev server closes so a
      // long backoff can't keep the process alive after shutdown.
      server.httpServer?.once("close", () => {
        watchController?.abort();
      });
    },
  };
}
