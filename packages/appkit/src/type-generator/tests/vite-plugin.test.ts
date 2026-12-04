import { EventEmitter } from "node:events";
import path from "node:path";

import type { Plugin, ViteDevServer } from "vite";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import type { WarehouseState } from "../warehouse-status";

const mocks = vi.hoisted(() => ({
  existsSync: vi.fn((_file: unknown) => true),
  generateDatabaseTypes: vi.fn(),
  generateDatabaseOperations: vi.fn(),
  generateFromEntryPoint: vi.fn(),
  getWarehouseState: vi.fn(),
  startWarehouse: vi.fn(),
  waitUntilRunning: vi.fn(),
  loggerError: vi.fn(),
}));

vi.mock("node:fs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:fs")>()),
  existsSync: mocks.existsSync,
}));

vi.mock("../../logging/logger", () => ({
  createLogger: () => ({
    debug: vi.fn(),
    error: mocks.loggerError,
  }),
}));

vi.mock("../database", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../database")>();
  return {
    ...actual,
    generateDatabaseTypes: mocks.generateDatabaseTypes,
    generateDatabaseOperations: mocks.generateDatabaseOperations,
  };
});

// Mock the module vite-plugin.ts pulls generateFromEntryPoint from. The error
// classes are imported for `instanceof` checks in the catch block, so they must
// remain real constructors — only the warehouse-touching entry point is spied.
vi.mock("../index", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../index")>();
  return {
    ...actual,
    generateFromEntryPoint: mocks.generateFromEntryPoint,
  };
});

// Mock the warehouse-status helpers so the background watch is fully driven by
// the test (no real WorkspaceClient / SDK calls).
vi.mock("../warehouse-status", () => ({
  getWarehouseState: mocks.getWarehouseState,
  startWarehouse: mocks.startWarehouse,
  waitUntilRunning: mocks.waitUntilRunning,
}));

// armWarehouseWatch constructs a client via createWorkspaceClient(). Stub the
// wrapper so that factory is inert in unit tests.
vi.mock("../../workspace-client", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../workspace-client")>();
  return {
    ...actual,
    createWorkspaceClient: () => ({}),
  };
});

const { appKitTypesPlugin } = await import("../vite-plugin");
// Real constant values: the "../index" mock spreads the actual module, so these
// are the genuine defaults the plugin resolves outFile from.
const { ANALYTICS_TYPES_FILE, TYPES_DIR } = await import("../index");
const { DatabaseTypegenError } = await import("../database");

beforeEach(() => {
  mocks.existsSync.mockReturnValue(true);
  mocks.generateDatabaseTypes.mockReset();
  mocks.generateDatabaseTypes.mockResolvedValue(undefined);
  mocks.generateDatabaseOperations.mockReset();
  mocks.generateDatabaseOperations.mockResolvedValue(undefined);
});

// The plugin hooks are loosely typed on Vite's Plugin; cast to the shapes we
// actually drive so we can call them directly without a Vite build.
type ConfigResolvedHook = (config: { root: string }) => void;
type BuildStartHook = () => unknown;
type ConfigureServerHook = (server: ViteDevServer) => void;

function getHook<T>(
  plugin: Plugin,
  name: "configResolved" | "buildStart" | "configureServer",
): T {
  const hook = plugin[name];
  if (typeof hook !== "function") {
    throw new Error(`expected ${name} to be a function hook`);
  }
  return hook as T;
}

/**
 * A deferred promise whose settlement the test controls — used to hold a
 * generateFromEntryPoint call "in flight" while a second trigger arrives, so we
 * can observe single-flight coalescing deterministically.
 */
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

/** Construct the plugin and drive configResolved so outFile/watchFolders set. */
function makeConfiguredPlugin() {
  const plugin = appKitTypesPlugin();
  const configResolved = getHook<ConfigResolvedHook>(plugin, "configResolved");
  // configResolved derives outFile/watchFolders from config.root; a client
  // sub-folder mirrors the real layout (projectRoot = config.root/..).
  configResolved({ root: path.join(process.cwd(), "client") });
  return plugin;
}

/** Drive configResolved + buildStart so generate() runs to the spy. */
async function runPlugin() {
  const plugin = makeConfiguredPlugin();
  const buildStart = getHook<BuildStartHook>(plugin, "buildStart");
  await buildStart();
}

/**
 * Minimal ViteDevServer stand-in: a chokidar-like `watcher` (EventEmitter with
 * a no-op `add`) plus an `httpServer` EventEmitter so the close-cleanup hook can
 * register. Returns the doubles so tests can emit "change"/"close".
 */
function makeFakeServer() {
  const watcher = Object.assign(new EventEmitter(), { add: vi.fn() });
  const httpServer = new EventEmitter();
  const server = { watcher, httpServer } as unknown as ViteDevServer;
  return { server, watcher, httpServer };
}

/**
 * Settle the microtask queue so awaited generate/watch chains progress. The
 * background watch threads several awaits (getWarehouseState → waitUntilRunning
 * → runGenerate → generateOnce → generateFromEntryPoint), so drain generously.
 */
async function flush() {
  for (let i = 0; i < 12; i++) {
    await Promise.resolve();
  }
}

describe("appKitTypesPlugin — generation mode", () => {
  const savedNodeEnv = process.env.NODE_ENV;
  const savedWarehouseId = process.env.DATABRICKS_WAREHOUSE_ID;

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.generateFromEntryPoint.mockResolvedValue(undefined);
    // Default the warehouse watch to a no-op so tests that don't exercise it
    // aren't perturbed by a background regenerate. DELETED is the only state the
    // watch leaves alone (it can't be started and blocking would be fatal), so
    // it never starts/waits/regenerates — unlike RUNNING, which now describes in
    // the background.
    mocks.getWarehouseState.mockResolvedValue("DELETED" as WarehouseState);
    mocks.startWarehouse.mockResolvedValue(undefined);
    mocks.waitUntilRunning.mockResolvedValue("RUNNING" as WarehouseState);
    // Default to the established warehouse-backed generation path.
    process.env.DATABRICKS_WAREHOUSE_ID = "wh-test";
  });

  afterEach(() => {
    if (savedNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = savedNodeEnv;

    if (savedWarehouseId === undefined)
      delete process.env.DATABRICKS_WAREHOUSE_ID;
    else process.env.DATABRICKS_WAREHOUSE_ID = savedWarehouseId;
  });

  test('foreground passes mode: "non-blocking" when NODE_ENV is not production', async () => {
    process.env.NODE_ENV = "development";

    await runPlugin();

    // Dev foreground degrades instantly: it never blocks and never describes.
    // (The warehouse watch is a DELETED no-op here, so there's no background
    // regenerate — exactly one foreground call.)
    expect(mocks.generateFromEntryPoint).toHaveBeenCalledTimes(1);
    expect(mocks.generateFromEntryPoint).toHaveBeenCalledWith(
      expect.objectContaining({ mode: "non-blocking" }),
    );
  });

  test('passes mode: "blocking" when NODE_ENV is production', async () => {
    process.env.NODE_ENV = "production";

    await runPlugin();

    expect(mocks.generateFromEntryPoint).toHaveBeenCalledTimes(1);
    expect(mocks.generateFromEntryPoint).toHaveBeenCalledWith(
      expect.objectContaining({ mode: "blocking" }),
    );
  });

  test("runs warehouse-independent generation when warehouse ID is absent", async () => {
    delete process.env.DATABRICKS_WAREHOUSE_ID;

    await runPlugin();
    await flush();

    expect(mocks.generateDatabaseTypes).toHaveBeenCalledWith({
      schemaFile: path.join(process.cwd(), "config", "database", "schema.ts"),
      outFile: path.join(
        process.cwd(),
        "shared",
        "appkit-types",
        "database.d.ts",
      ),
    });
    expect(mocks.generateFromEntryPoint).not.toHaveBeenCalled();
  });

  test("activates a database-only project without a warehouse", () => {
    delete process.env.DATABRICKS_WAREHOUSE_ID;
    mocks.existsSync.mockImplementation((file) =>
      String(file).endsWith(path.join("config", "database", "schema.ts")),
    );
    const apply = appKitTypesPlugin().apply;
    expect(typeof apply).toBe("function");
    expect((apply as (config: unknown, env: unknown) => boolean)({}, {})).toBe(
      true,
    );
  });

  test("does not run warehouse typegen for a database-only project", async () => {
    mocks.existsSync.mockImplementation((file) =>
      String(file).endsWith(path.join("config", "database", "schema.ts")),
    );

    await runPlugin();
    await flush();

    expect(mocks.generateDatabaseTypes).toHaveBeenCalledTimes(1);
    expect(mocks.generateFromEntryPoint).not.toHaveBeenCalled();
    expect(mocks.getWarehouseState).not.toHaveBeenCalled();
  });

  test("activates to neutralize an existing database declaration", () => {
    delete process.env.DATABRICKS_WAREHOUSE_ID;
    mocks.existsSync.mockImplementation((file) =>
      String(file).endsWith(path.join("appkit-types", "database.d.ts")),
    );
    const apply = appKitTypesPlugin().apply;
    expect(typeof apply).toBe("function");
    expect((apply as (config: unknown, env: unknown) => boolean)({}, {})).toBe(
      true,
    );
  });

  test("logs DatabaseTypegenError message-only in development", async () => {
    process.env.NODE_ENV = "development";
    mocks.generateDatabaseTypes.mockRejectedValueOnce(
      new DatabaseTypegenError("Database schema generation failed"),
    );

    await runPlugin();
    await flush();

    expect(mocks.loggerError).toHaveBeenCalledWith(
      "%s",
      "Database schema generation failed",
    );
    expect(mocks.loggerError).not.toHaveBeenCalledWith(
      expect.stringContaining("%O"),
      expect.anything(),
    );
  });

  test("rejects DatabaseTypegenError message-only in production", async () => {
    process.env.NODE_ENV = "production";
    const error = new DatabaseTypegenError("Database schema generation failed");
    mocks.generateDatabaseTypes.mockRejectedValueOnce(error);

    const plugin = makeConfiguredPlugin();
    await expect(getHook<BuildStartHook>(plugin, "buildStart")()).rejects.toBe(
      error,
    );
    expect(error.stack).toBe(error.message);
  });
});

describe("appKitTypesPlugin — single-flight generate", () => {
  const savedNodeEnv = process.env.NODE_ENV;
  const savedWarehouseId = process.env.DATABRICKS_WAREHOUSE_ID;

  beforeEach(() => {
    vi.clearAllMocks();
    // Watch is a no-op here (DELETED leaves the degraded types alone) so it can't
    // add stray generate calls — RUNNING would now describe in the background.
    mocks.getWarehouseState.mockResolvedValue("DELETED" as WarehouseState);
    mocks.startWarehouse.mockResolvedValue(undefined);
    mocks.waitUntilRunning.mockResolvedValue("RUNNING" as WarehouseState);
    process.env.NODE_ENV = "development";
    process.env.DATABRICKS_WAREHOUSE_ID = "wh-test";
  });

  afterEach(() => {
    if (savedNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = savedNodeEnv;

    if (savedWarehouseId === undefined)
      delete process.env.DATABRICKS_WAREHOUSE_ID;
    else process.env.DATABRICKS_WAREHOUSE_ID = savedWarehouseId;
  });

  test("coalesces overlapping triggers into one in-flight + one trailing run", async () => {
    // First generate hangs on a deferred; while it's in flight we fire two more
    // triggers. They must NOT start concurrently — they collapse into a single
    // trailing run after the first settles.
    const first = deferred();
    const second = deferred();
    mocks.generateFromEntryPoint
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);

    const plugin = makeConfiguredPlugin();
    const { server, watcher } = makeFakeServer();
    const configureServer = getHook<ConfigureServerHook>(
      plugin,
      "configureServer",
    );
    const buildStart = getHook<BuildStartHook>(plugin, "buildStart");

    configureServer(server);

    // Trigger 1: the initial build. Starts generate #1 (now in flight).
    await buildStart();
    await flush();
    expect(mocks.generateFromEntryPoint).toHaveBeenCalledTimes(1);

    const sqlFile = path.join(process.cwd(), "config", "queries", "q.sql");
    // Triggers 2 and 3 arrive while #1 is still in flight: no new run starts.
    watcher.emit("change", sqlFile);
    watcher.emit("change", sqlFile);
    await flush();
    expect(mocks.generateFromEntryPoint).toHaveBeenCalledTimes(1);

    // Settle #1 → exactly ONE trailing run fires for the coalesced triggers.
    first.resolve();
    await flush();
    expect(mocks.generateFromEntryPoint).toHaveBeenCalledTimes(2);

    // Settle the trailing run; no further runs queued.
    second.resolve();
    await flush();
    expect(mocks.generateFromEntryPoint).toHaveBeenCalledTimes(2);
  });

  test("a trigger after the previous run settled starts a fresh run", async () => {
    mocks.generateFromEntryPoint.mockResolvedValue(undefined);

    const plugin = makeConfiguredPlugin();
    const { server, watcher } = makeFakeServer();
    getHook<ConfigureServerHook>(plugin, "configureServer")(server);
    const buildStart = getHook<BuildStartHook>(plugin, "buildStart");

    await buildStart();
    await flush();
    expect(mocks.generateFromEntryPoint).toHaveBeenCalledTimes(1);

    // Nothing in flight now: a later .sql change runs generate again.
    watcher.emit(
      "change",
      path.join(process.cwd(), "config", "queries", "q.sql"),
    );
    await flush();
    expect(mocks.generateFromEntryPoint).toHaveBeenCalledTimes(2);
  });

  test("a definitions.json change in the metric-views folder triggers a regeneration like a .sql edit", async () => {
    mocks.generateFromEntryPoint.mockResolvedValue(undefined);

    const plugin = makeConfiguredPlugin();
    const { server, watcher } = makeFakeServer();
    getHook<ConfigureServerHook>(plugin, "configureServer")(server);
    const buildStart = getHook<BuildStartHook>(plugin, "buildStart");

    await buildStart();
    await flush();
    expect(mocks.generateFromEntryPoint).toHaveBeenCalledTimes(1);

    // The metric-view config rides the exact same watcher → single-flight
    // regenerate flow as a .sql edit (no separate machinery).
    watcher.emit(
      "change",
      path.join(process.cwd(), "config", "metric-views", "definitions.json"),
    );
    await flush();
    expect(mocks.generateFromEntryPoint).toHaveBeenCalledTimes(2);
  });

  test("an unrelated file change does not trigger a regeneration", async () => {
    mocks.generateFromEntryPoint.mockResolvedValue(undefined);

    const plugin = makeConfiguredPlugin();
    const { server, watcher } = makeFakeServer();
    getHook<ConfigureServerHook>(plugin, "configureServer")(server);
    const buildStart = getHook<BuildStartHook>(plugin, "buildStart");

    await buildStart();
    await flush();
    expect(mocks.generateFromEntryPoint).toHaveBeenCalledTimes(1);

    // Inside the watched folder, but neither .sql nor the metric config.
    watcher.emit(
      "change",
      path.join(process.cwd(), "config", "queries", "foo.txt"),
    );
    await flush();
    expect(mocks.generateFromEntryPoint).toHaveBeenCalledTimes(1);
  });

  test.each(["add", "change", "unlink"])(
    "%s of a SQL query regenerates types and arms the warehouse watch",
    async (event) => {
      mocks.generateFromEntryPoint.mockResolvedValue(undefined);
      const plugin = makeConfiguredPlugin();
      const { server, watcher } = makeFakeServer();
      getHook<ConfigureServerHook>(plugin, "configureServer")(server);

      watcher.emit(
        event,
        path.join(process.cwd(), "config", "queries", "q.sql"),
      );
      await flush();

      expect(mocks.generateFromEntryPoint).toHaveBeenCalledTimes(1);
      expect(mocks.generateFromEntryPoint).toHaveBeenCalledWith(
        expect.objectContaining({ mode: "non-blocking" }),
      );
      expect(mocks.getWarehouseState).toHaveBeenCalledTimes(1);
    },
  );

  test.each(["add", "change", "unlink"])(
    "%s of the metric-view definitions regenerates types and arms the warehouse watch",
    async (event) => {
      mocks.generateFromEntryPoint.mockResolvedValue(undefined);
      const plugin = makeConfiguredPlugin();
      const { server, watcher } = makeFakeServer();
      getHook<ConfigureServerHook>(plugin, "configureServer")(server);

      watcher.emit(
        event,
        path.join(process.cwd(), "config", "metric-views", "definitions.json"),
      );
      await flush();

      expect(mocks.generateFromEntryPoint).toHaveBeenCalledTimes(1);
      expect(mocks.generateFromEntryPoint).toHaveBeenCalledWith(
        expect.objectContaining({ mode: "non-blocking" }),
      );
      expect(mocks.getWarehouseState).toHaveBeenCalledTimes(1);
    },
  );

  test.each(["add", "change", "unlink"])(
    "%s of unrelated files in watched folders does not regenerate types",
    async (event) => {
      const plugin = makeConfiguredPlugin();
      const { server, watcher } = makeFakeServer();
      getHook<ConfigureServerHook>(plugin, "configureServer")(server);

      for (const file of [
        path.join(process.cwd(), "config", "queries", "notes.txt"),
        path.join(process.cwd(), "config", "queries", "definitions.json"),
        path.join(process.cwd(), "config", "queries-old", "q.sql"),
        path.join(
          process.cwd(),
          "config",
          "metric-views",
          "nested",
          "definitions.json",
        ),
      ]) {
        watcher.emit(event, file);
      }
      await flush();

      expect(mocks.generateFromEntryPoint).not.toHaveBeenCalled();
      expect(mocks.getWarehouseState).not.toHaveBeenCalled();
    },
  );

  test.each(["add", "change", "unlink"])(
    "%s on the exact database schema regenerates without arming the warehouse",
    async (event) => {
      mocks.generateFromEntryPoint.mockResolvedValue(undefined);
      const plugin = makeConfiguredPlugin();
      const { server, watcher } = makeFakeServer();
      getHook<ConfigureServerHook>(plugin, "configureServer")(server);

      watcher.emit(
        event,
        path.join(process.cwd(), "config", "database", "schema.ts"),
      );
      await flush();

      // Database sources ride the same single-flight generate as `.sql` edits,
      // but a schema edit tells us nothing about the warehouse, so the one-shot
      // blocking re-describe is not armed for it.
      expect(mocks.generateDatabaseTypes).toHaveBeenCalledTimes(1);
      expect(mocks.getWarehouseState).not.toHaveBeenCalled();
    },
  );

  test("regenerates when an imported database source changes", async () => {
    mocks.generateFromEntryPoint.mockResolvedValue(undefined);
    const plugin = makeConfiguredPlugin();
    const { server, watcher } = makeFakeServer();
    getHook<ConfigureServerHook>(plugin, "configureServer")(server);

    watcher.emit(
      "change",
      path.join(process.cwd(), "config", "database", "tables", "notes.ts"),
    );
    await flush();

    expect(mocks.generateDatabaseTypes).toHaveBeenCalledTimes(1);
    expect(mocks.getWarehouseState).not.toHaveBeenCalled();
  });

  test.each(["add", "change", "unlink"])(
    "%s on shared operation schemas and policies regenerates contracts",
    async (event) => {
      const plugin = makeConfiguredPlugin();
      const { server, watcher } = makeFakeServer();
      getHook<ConfigureServerHook>(plugin, "configureServer")(server);
      watcher.emit(
        event,
        path.join(process.cwd(), "server", "database", "rows.ts"),
      );
      await flush();
      expect(mocks.generateDatabaseOperations).toHaveBeenCalledTimes(1);
      watcher.emit(
        event,
        path.join(process.cwd(), "server", "database", "policies.ts"),
      );
      await flush();
      expect(mocks.generateDatabaseOperations).toHaveBeenCalledTimes(2);
    },
  );

  test("ignores generated database outputs, non-source files, and prefix-collision siblings", async () => {
    mocks.generateFromEntryPoint.mockResolvedValue(undefined);
    const plugin = makeConfiguredPlugin();
    const { server, watcher } = makeFakeServer();
    getHook<ConfigureServerHook>(plugin, "configureServer")(server);

    for (const file of [
      path.join(process.cwd(), "config", "database-copy", "schema.ts"),
      path.join(process.cwd(), "config", "database", "README.md"),
      path.join(process.cwd(), "other", "database", "schema.ts"),
      path.join(process.cwd(), "server", "database-copy", "rows.ts"),
      path.join(process.cwd(), "server", "database", "routes.gen.ts"),
      path.join(process.cwd(), "server", "database", "types.d.ts"),
    ]) {
      watcher.emit("change", file);
    }
    await flush();

    expect(mocks.generateDatabaseTypes).not.toHaveBeenCalled();
    expect(mocks.generateFromEntryPoint).not.toHaveBeenCalled();
  });

  test("a definitions.json OUTSIDE the metric-views folder does NOT regenerate; one inside does (directory match, not bare basename)", async () => {
    mocks.generateFromEntryPoint.mockResolvedValue(undefined);

    const plugin = makeConfiguredPlugin();
    const { server, watcher } = makeFakeServer();
    getHook<ConfigureServerHook>(plugin, "configureServer")(server);
    const buildStart = getHook<BuildStartHook>(plugin, "buildStart");

    await buildStart();
    await flush();
    expect(mocks.generateFromEntryPoint).toHaveBeenCalledTimes(1);

    // Same basename "definitions.json" but under config/queries/, not the
    // metric-views folder — the directory-scoped check must not fire for it.
    watcher.emit(
      "change",
      path.join(process.cwd(), "config", "queries", "definitions.json"),
    );
    await flush();
    expect(mocks.generateFromEntryPoint).toHaveBeenCalledTimes(1);

    // The real config file (inside config/metric-views/) still triggers.
    watcher.emit(
      "change",
      path.join(process.cwd(), "config", "metric-views", "definitions.json"),
    );
    await flush();
    expect(mocks.generateFromEntryPoint).toHaveBeenCalledTimes(2);
  });
});

describe("appKitTypesPlugin — metric option plumbing", () => {
  const savedNodeEnv = process.env.NODE_ENV;
  const savedWarehouseId = process.env.DATABRICKS_WAREHOUSE_ID;

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.generateFromEntryPoint.mockResolvedValue(undefined);
    // Keep the warehouse watch inert (DELETED no-ops) so only the foreground
    // generate's arguments are asserted.
    mocks.getWarehouseState.mockResolvedValue("DELETED" as WarehouseState);
    mocks.startWarehouse.mockResolvedValue(undefined);
    mocks.waitUntilRunning.mockResolvedValue("RUNNING" as WarehouseState);
    process.env.NODE_ENV = "development";
    process.env.DATABRICKS_WAREHOUSE_ID = "wh-test";
  });

  afterEach(() => {
    if (savedNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = savedNodeEnv;

    if (savedWarehouseId === undefined)
      delete process.env.DATABRICKS_WAREHOUSE_ID;
    else process.env.DATABRICKS_WAREHOUSE_ID = savedWarehouseId;
  });

  test("passes an unset metric out file through as undefined so the generator defaults it to a sibling of outFile", async () => {
    await runPlugin();
    await flush();

    // configResolved resolves only outFile (and an explicitly-provided metric
    // path) against projectRoot (config.root/..). An unset metric option stays
    // undefined so generateFromEntryPoint computes its sibling-of-outFile
    // default — identical final path in the all-defaults case, since the
    // default outFile below lives in shared/<TYPES_DIR>/.
    expect(mocks.generateFromEntryPoint).toHaveBeenCalledWith(
      expect.objectContaining({
        outFile: path.resolve(
          process.cwd(),
          `shared/${TYPES_DIR}/${ANALYTICS_TYPES_FILE}`,
        ),
        // Both config folders are threaded explicitly (not inferred from
        // watchFolders ordering): queries + the sibling metric-views dir.
        queryFolder: path.join(process.cwd(), "config", "queries"),
        metricViewsFolder: path.join(process.cwd(), "config", "metric-views"),
        mvOutFile: undefined,
      }),
    );
  });

  test("a custom mvOutFile reaches generateFromEntryPoint", async () => {
    const plugin = appKitTypesPlugin({
      mvOutFile: "custom/types/metric-views.ts",
    });
    getHook<ConfigResolvedHook>(
      plugin,
      "configResolved",
    )({
      root: path.join(process.cwd(), "client"),
    });
    await getHook<BuildStartHook>(plugin, "buildStart")();
    await flush();

    expect(mocks.generateFromEntryPoint).toHaveBeenCalledWith(
      expect.objectContaining({
        mvOutFile: path.resolve(process.cwd(), "custom/types/metric-views.ts"),
      }),
    );
  });

  // A `.d.ts` mvOutFile was rejected while the metric artifact carried a
  // runtime const (illegal in an ambient declaration file). The const now ships
  // as a JSON bundle, so a declaration-only path is the normal case.
  test("accepts a .d.ts custom mvOutFile", () => {
    const plugin = appKitTypesPlugin({
      mvOutFile: "custom/types/metric-views.d.ts",
    });
    const configResolved = getHook<ConfigResolvedHook>(
      plugin,
      "configResolved",
    );
    expect(() =>
      configResolved({ root: path.join(process.cwd(), "client") }),
    ).not.toThrow();
  });
});

describe("appKitTypesPlugin — background warehouse watch", () => {
  const savedNodeEnv = process.env.NODE_ENV;
  const savedWarehouseId = process.env.DATABRICKS_WAREHOUSE_ID;

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.generateFromEntryPoint.mockResolvedValue(undefined);
    mocks.startWarehouse.mockResolvedValue(undefined);
    process.env.DATABRICKS_WAREHOUSE_ID = "wh-test";
  });

  afterEach(() => {
    if (savedNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = savedNodeEnv;

    if (savedWarehouseId === undefined)
      delete process.env.DATABRICKS_WAREHOUSE_ID;
    else process.env.DATABRICKS_WAREHOUSE_ID = savedWarehouseId;
  });

  test("STOPPED → starts the warehouse, then RUNNING regenerates in dev", async () => {
    process.env.NODE_ENV = "development";
    // Warehouse is stopped; the watch must kick off a start, then the poller
    // sees it reach RUNNING.
    mocks.getWarehouseState.mockResolvedValue("STOPPED" as WarehouseState);
    mocks.waitUntilRunning.mockResolvedValue("RUNNING" as WarehouseState);

    await runPlugin();
    await flush();

    // A stopped warehouse is nudged to start before we wait on it.
    expect(mocks.startWarehouse).toHaveBeenCalledTimes(1);
    expect(mocks.waitUntilRunning).toHaveBeenCalledTimes(1);
    // Because WE issued the start, the wait must poll through a stale post-start
    // STOPPED/STOPPING reading instead of bailing — assert the flag is set.
    expect(mocks.waitUntilRunning).toHaveBeenCalledWith(
      expect.anything(),
      "wh-test",
      expect.objectContaining({ treatStoppedAsTransient: true }),
    );
    // Call 1: initial buildStart generate. Call 2: the watch's regenerate once
    // the warehouse reached RUNNING.
    expect(mocks.generateFromEntryPoint).toHaveBeenCalledTimes(2);
    // Foreground (dev) degrades instantly; the background watch regenerate must
    // DESCRIBE the now-RUNNING warehouse, so it runs blocking.
    expect(mocks.generateFromEntryPoint).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ mode: "non-blocking" }),
    );
    expect(mocks.generateFromEntryPoint).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ mode: "blocking" }),
    );
  });

  test("STARTING → waits without starting, then RUNNING regenerates in dev", async () => {
    process.env.NODE_ENV = "development";
    // Warehouse is cold-starting, then warms up to RUNNING.
    mocks.getWarehouseState.mockResolvedValue("STARTING" as WarehouseState);
    mocks.waitUntilRunning.mockResolvedValue("RUNNING" as WarehouseState);

    await runPlugin();
    await flush();

    // Already coming up: no redundant start, just wait + regenerate.
    expect(mocks.startWarehouse).not.toHaveBeenCalled();
    // We didn't start it, so the wait keeps the default terminal states (a
    // STOPPED reading here would be a real stop, not a stale pre-start blip).
    expect(mocks.waitUntilRunning).toHaveBeenCalledTimes(1);
    expect(mocks.waitUntilRunning).toHaveBeenCalledWith(
      expect.anything(),
      "wh-test",
      expect.objectContaining({ treatStoppedAsTransient: false }),
    );
    expect(mocks.generateFromEntryPoint).toHaveBeenCalledTimes(2);
    // Foreground (dev) degrades instantly; the background watch regenerate runs
    // blocking so it describes the now-RUNNING warehouse.
    expect(mocks.generateFromEntryPoint).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ mode: "non-blocking" }),
    );
    expect(mocks.generateFromEntryPoint).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ mode: "blocking" }),
    );
  });

  test("RUNNING → describes in the background after the dev foreground degrade", async () => {
    // Phase 3 regression fix: in dev the foreground only degrades, so a RUNNING
    // warehouse must still get REAL types from a background describe — it must
    // NOT be skipped just because it's already warm.
    process.env.NODE_ENV = "development";
    mocks.getWarehouseState.mockResolvedValue("RUNNING" as WarehouseState);
    mocks.waitUntilRunning.mockResolvedValue("RUNNING" as WarehouseState);

    await runPlugin();
    await flush();

    // Already RUNNING: no start. The wait is still issued (it returns on the
    // first poll for a running warehouse), and we didn't start it, so the
    // default terminal states apply.
    expect(mocks.startWarehouse).not.toHaveBeenCalled();
    expect(mocks.waitUntilRunning).toHaveBeenCalledTimes(1);
    expect(mocks.waitUntilRunning).toHaveBeenCalledWith(
      expect.anything(),
      "wh-test",
      expect.objectContaining({ treatStoppedAsTransient: false }),
    );
    // Call 1: initial buildStart foreground (degraded). Call 2: the background
    // regenerate that DESCRIBEs the running warehouse and lands real types.
    expect(mocks.generateFromEntryPoint).toHaveBeenCalledTimes(2);
    expect(mocks.generateFromEntryPoint).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ mode: "non-blocking" }),
    );
    expect(mocks.generateFromEntryPoint).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ mode: "blocking" }),
    );
  });

  test("DELETED → leaves degraded types, no start/wait/regenerate, no crash", async () => {
    process.env.NODE_ENV = "development";
    // A deleted warehouse can't be started and blocking typegen would treat it
    // as fatal, so the watch must leave the foreground's degraded types in place.
    mocks.getWarehouseState.mockResolvedValue("DELETED" as WarehouseState);

    await expect(runPlugin()).resolves.toBeUndefined();
    await flush();

    expect(mocks.startWarehouse).not.toHaveBeenCalled();
    expect(mocks.waitUntilRunning).not.toHaveBeenCalled();
    // Only the initial (degraded) foreground generate ran; nothing threw.
    expect(mocks.generateFromEntryPoint).toHaveBeenCalledTimes(1);
  });

  test("DELETING → leaves degraded types, no start/wait/regenerate", async () => {
    process.env.NODE_ENV = "development";
    mocks.getWarehouseState.mockResolvedValue("DELETING" as WarehouseState);

    await runPlugin();
    await flush();

    expect(mocks.startWarehouse).not.toHaveBeenCalled();
    expect(mocks.waitUntilRunning).not.toHaveBeenCalled();
    expect(mocks.generateFromEntryPoint).toHaveBeenCalledTimes(1);
  });

  test("background regenerate errors are swallowed (no crash), degraded remains", async () => {
    // Even when the warehouse is RUNNING and the blocking regenerate THROWS
    // (e.g. DESCRIBE surfaced a syntax/fatal error), nothing escapes into dev
    // startup: in dev generateOnce catches+logs the throw (and the detached
    // IIFE's catch is a further backstop), so the process never crashes and the
    // degraded types written by the foreground remain.
    process.env.NODE_ENV = "development";
    mocks.getWarehouseState.mockResolvedValue("RUNNING" as WarehouseState);
    mocks.waitUntilRunning.mockResolvedValue("RUNNING" as WarehouseState);
    // First call = foreground (degraded) succeeds; second = background blocking
    // describe rejects.
    mocks.generateFromEntryPoint
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("warehouse exploded"));

    await expect(runPlugin()).resolves.toBeUndefined();
    await flush();

    // The background regenerate was attempted (2 calls) but its rejection never
    // escaped into the caller.
    expect(mocks.generateFromEntryPoint).toHaveBeenCalledTimes(2);
  });

  test("no watch in production (armWarehouseWatch no-ops)", async () => {
    process.env.NODE_ENV = "production";
    // Even if the warehouse were STOPPED, production must not arm the watch.
    mocks.getWarehouseState.mockResolvedValue("STOPPED" as WarehouseState);
    mocks.waitUntilRunning.mockResolvedValue("RUNNING" as WarehouseState);

    await runPlugin();
    await flush();

    expect(mocks.getWarehouseState).not.toHaveBeenCalled();
    expect(mocks.startWarehouse).not.toHaveBeenCalled();
    expect(mocks.waitUntilRunning).not.toHaveBeenCalled();
    // Only the blocking initial build runs.
    expect(mocks.generateFromEntryPoint).toHaveBeenCalledTimes(1);
  });

  test("aborts the armed watch when the dev server closes", async () => {
    process.env.NODE_ENV = "development";
    mocks.getWarehouseState.mockResolvedValue("STARTING" as WarehouseState);

    // Capture the signal handed to waitUntilRunning so we can assert the close
    // hook aborts it. Keep the wait pending until then.
    let capturedSignal: AbortSignal | undefined;
    const wait = deferred();
    mocks.waitUntilRunning.mockImplementation(
      (_client, _id, opts: { signal?: AbortSignal }) => {
        capturedSignal = opts.signal;
        return wait.promise.then(() => "RUNNING" as WarehouseState);
      },
    );

    const plugin = makeConfiguredPlugin();
    const { server, httpServer } = makeFakeServer();
    getHook<ConfigureServerHook>(plugin, "configureServer")(server);
    const buildStart = getHook<BuildStartHook>(plugin, "buildStart");

    await buildStart();
    await flush();

    expect(capturedSignal).toBeDefined();
    expect(capturedSignal?.aborted).toBe(false);

    // Dev server shutdown must abort the pending warehouse wait.
    httpServer.emit("close");
    expect(capturedSignal?.aborted).toBe(true);

    // Let the (now-aborted) wait settle; the IIFE swallows it and skips the
    // regenerate because the signal is aborted.
    wait.resolve();
    await flush();
    expect(mocks.generateFromEntryPoint).toHaveBeenCalledTimes(1);
  });

  test("does not start a stopped warehouse when the dev server closed during the status check", async () => {
    process.env.NODE_ENV = "development";
    const status = deferred();
    mocks.getWarehouseState.mockReturnValue(
      status.promise.then(() => "STOPPED" as WarehouseState),
    );

    const plugin = makeConfiguredPlugin();
    const { server, watcher, httpServer } = makeFakeServer();
    getHook<ConfigureServerHook>(plugin, "configureServer")(server);

    watcher.emit("add", path.join(process.cwd(), "config", "queries", "q.sql"));
    await flush();
    expect(mocks.getWarehouseState).toHaveBeenCalledTimes(1);

    // Starting a warehouse costs money; nobody is waiting for types anymore.
    httpServer.emit("close");
    status.resolve();
    await flush();

    expect(mocks.startWarehouse).not.toHaveBeenCalled();
    expect(mocks.waitUntilRunning).not.toHaveBeenCalled();
  });
});
