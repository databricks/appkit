import { hasConflictingPostgresPlugins } from "shared";
import type {
  AppKitApi,
  BasePlugin,
  CacheConfig,
  InputPluginMap,
  OptionalConfigPluginDef,
  PluginConstructor,
  PluginData,
} from "shared";

import { version as productVersion } from "../../package.json";
import { CacheManager } from "../cache";
import { ServiceContext } from "../context";
import { createRequestScope } from "../context/request-scope";
import {
  assertPluginExecution,
  getPluginResourceTypes,
  guardPluginApi,
} from "../context/resource-capabilities";
import { scopeApi } from "../context/scoped-api";
import {
  isInternalTelemetryEnabled,
  TelemetryReporter,
} from "../internal-telemetry";
import { createLogger } from "../logging/logger";
import { uiVariants } from "../plugins/ui-variants";
import { ResourceRegistry, ResourceType } from "../registry";
import { getConfiguredWarehouseId } from "../resources/warehouse";
import type { TelemetryConfig } from "../telemetry";
import { TelemetryManager } from "../telemetry";
import { isPlainObject } from "../utils/is-plain-object";
import type { WorkspaceClient } from "../workspace-client";
import { LifecycleManager } from "./lifecycle-manager";
import { isToolProvider, PluginContext } from "./plugin-context";

const logger = createLogger("appkit");

/**
 * Internal teardown entry for the test harness (see `createTestApp`).
 * Symbol-keyed so it cannot collide with — or be shadowed by — a plugin
 * manifest name, and so it stays off the public `PluginMap` surface.
 * @internal
 */
export const disposeApp = Symbol("appkit.internal.dispose");

export class AppKit<TPlugins extends InputPluginMap> {
  #pluginInstances: Record<string, BasePlugin> = {};
  #setupPromises: Promise<void>[] = [];
  #context: PluginContext;
  /** Owns the shutdown sequence; assigned once every plugin has started. */
  #lifecycle: LifecycleManager | undefined;

  /** Execute a block or a single plugin call as the requesting user. */
  asUser(req: import("express").Request) {
    const scope = createRequestScope(
      req,
      Object.values(this.#pluginInstances).flatMap(getPluginResourceTypes),
    );
    const kit: Record<string, unknown> = Object.create(null);
    // Memoize each plugin's scoped export for the life of THIS handle only.
    // The map is created per asUser(req) call and captured solely by this
    // handle's getters, so it dies with the request and never crosses
    // principals. Repeated access (e.g. kit.analytics twice) reuses the same
    // wrapper instead of rebuilding the proxy on every read.
    const scopedExports = new Map<string, unknown>();
    for (const [name, plugin] of Object.entries(this.#pluginInstances)) {
      Object.defineProperty(kit, name, {
        enumerable: true,
        get: () => {
          if (!scopedExports.has(name)) {
            // The app-only guard runs on first access; it is deterministic per
            // (plugin, scope), so caching the result after it passes is safe,
            // and if it throws nothing is cached (stays fail-closed).
            scopedExports.set(
              name,
              scopeApi(
                scope.run(() => {
                  assertPluginExecution(plugin, true);
                  return plugin.exports?.() ?? {};
                }),
                scope,
                plugin,
              ),
            );
          }
          return scopedExports.get(name);
        },
      });
    }
    Object.defineProperty(kit, "run", {
      value: async <T>(
        fn: (kit: Record<string, unknown>) => T | Promise<T>,
      ): Promise<T> => scope.run(() => fn(kit)),
    });
    return Object.freeze(kit);
  }

  private constructor(config: { plugins: TPlugins }) {
    const { plugins, ...globalConfig } = config;

    this.#context = new PluginContext();

    const pluginEntries = Object.entries(plugins);

    const corePlugins = pluginEntries.filter(([_, p]) => {
      return (p?.plugin?.phase ?? "normal") === "core";
    });
    const normalPlugins = pluginEntries.filter(
      ([_, p]) => (p?.plugin?.phase ?? "normal") === "normal",
    );
    const deferredPlugins = pluginEntries.filter(
      ([_, p]) => (p?.plugin?.phase ?? "normal") === "deferred",
    );

    for (const [name, pluginData] of corePlugins) {
      if (pluginData) {
        this.createAndRegisterPlugin(globalConfig, name, pluginData, {
          context: this.#context,
        });
      }
    }

    for (const [name, pluginData] of normalPlugins) {
      if (pluginData) {
        this.createAndRegisterPlugin(globalConfig, name, pluginData, {
          context: this.#context,
        });
      }
    }

    for (const [name, pluginData] of deferredPlugins) {
      if (pluginData) {
        this.createAndRegisterPlugin(globalConfig, name, pluginData, {
          context: this.#context,
        });
      }
    }

    const serviceApi: Record<string, unknown> = Object.create(null);
    for (const name of Object.keys(this.#pluginInstances)) {
      Object.defineProperty(serviceApi, name, {
        enumerable: true,
        get: () => this.wrapWithAsUser(this.#pluginInstances[name]),
      });
    }
    this.#context.registerServiceApi(Object.freeze(serviceApi));
  }

  private createAndRegisterPlugin<T extends PluginConstructor>(
    config: Omit<{ plugins: TPlugins }, "plugins">,
    name: string,
    pluginData: OptionalConfigPluginDef<T>,
    extraData?: Record<string, unknown>,
  ) {
    if (name === "run" || /^as[A-Z]/.test(name)) {
      throw new Error(
        `Plugin name "${name}" is reserved for execution scoping`,
      );
    }
    const { plugin: Plugin, config: pluginConfig } = pluginData;
    const baseConfig = {
      ...config,
      ...Plugin.DEFAULT_CONFIG,
      ...pluginConfig,
      name,
      ...extraData,
    };
    const pluginInstance = new Plugin(baseConfig);

    if (typeof pluginInstance.attachContext === "function") {
      pluginInstance.attachContext({
        context: this.#context,
        telemetryConfig: baseConfig.telemetry,
      });
    }

    this.#pluginInstances[name] = pluginInstance;

    this.#context.registerPlugin(name, pluginInstance);
    if (isToolProvider(pluginInstance)) {
      this.#context.registerToolProvider(name, pluginInstance);
    }

    this.#setupPromises.push(pluginInstance.setup());

    const self = this;

    // The manifest `name` is camelCase, so it doubles as the public handle key
    // (`appkit.aiSearch`). The kebab HTTP route is derived separately.
    Object.defineProperty(this, name, {
      get() {
        const plugin = self.#pluginInstances[name];
        return self.wrapWithAsUser(plugin);
      },
      enumerable: true,
    });
  }

  /**
   * Binds all function properties in an exports object to the given context.
   * Recurses into plain objects to handle nested APIs (e.g., volume APIs).
   */
  private bindExportMethods(
    exports: Record<string, unknown>,
    context: BasePlugin,
  ) {
    for (const key in exports) {
      if (!Object.hasOwn(exports, key)) continue;
      const val = exports[key];
      if (typeof val === "function") {
        exports[key] = (val as (...args: unknown[]) => unknown).bind(context);
      } else if (isPlainObject(val)) {
        this.bindExportMethods(val as Record<string, unknown>, context);
      }
    }
  }

  /**
   * Wraps a plugin's exports with an `asUser` method that returns
   * a user-scoped version of the exports.
   *
   * When `exports()` returns a callable (function), it is returned as-is
   * since the plugin manages its own `asUser` per-call (e.g. files plugin).
   * When it returns a plain object, the standard `asUser` wrapper is added.
   *
   * This preserves the deprecated per-plugin API. Both entry points delegate
   * to the shared request scope; new code should use the app-level API.
   */
  private wrapWithAsUser<T extends BasePlugin>(plugin: T) {
    assertPluginExecution(plugin);
    // If plugin doesn't implement exports(), return empty object
    const pluginExports = plugin.exports?.() ?? {};

    // If exports is a function, the plugin manages its own asUser pattern
    if (typeof pluginExports === "function") {
      return guardPluginApi(plugin, pluginExports);
    }

    const objExports = pluginExports as Record<string, unknown>;
    this.bindExportMethods(objExports, plugin);

    // If plugin doesn't support asUser (no asUser method), return exports as-is
    if (typeof (plugin as any).asUser !== "function") {
      return guardPluginApi(plugin, objExports);
    }

    return guardPluginApi(plugin, {
      ...objExports,
      /**
       * @deprecated Use appkit.asUser(req) instead.
       * Execute operations using the user's identity from the request.
       * Returns user-scoped exports where all methods execute with the
       * user's Databricks credentials instead of the service principal.
       */
      asUser: (req: import("express").Request) =>
        (plugin as any).asUser(req).exports() as Record<string, unknown>,
    });
  }

  static async _createApp<
    T extends PluginData<PluginConstructor, unknown, string>[],
  >(
    config: {
      plugins?: T;
      telemetry?: TelemetryConfig;
      cache?: CacheConfig;
      client?: WorkspaceClient;
      onPluginsReady?: (appkit: AppKitApi<T>) => void | Promise<void>;
      disableInternalTelemetry?: boolean;
      /**
       * Skip installing the SIGTERM/SIGINT handlers. Internal, and not exposed
       * on {@link createApp}: only the test harness sets it, because it boots
       * repeatedly in one process and manages its own teardown, so
       * accumulating signal handlers would be a leak.
       */
      installSignalHandlers?: boolean;
    } = {},
  ): Promise<AppKitApi<T>> {
    if (
      hasConflictingPostgresPlugins(
        new Set(config.plugins?.map((plugin) => plugin.name)),
      )
    ) {
      logger.warn(
        "database and lakebase share the same Postgres resource. Register only database() for new apps; lakebase() is deprecated.",
      );
    }

    // Initialize core services
    TelemetryManager.initialize(config?.telemetry);
    await CacheManager.getInstance(config?.cache);

    const withDefaults = AppKit.withDefaultPlugins(config.plugins as T);
    const rawPlugins = AppKit.filterDevOnlyPlugins(withDefaults);

    // Collect manifest resources via registry
    const registry = new ResourceRegistry();
    registry.collectResources(rawPlugins);
    registry.validate();

    // Derive ServiceContext needs from what manifests declared
    const needsWarehouse = registry
      .getRequired()
      .some((r) => r.type === ResourceType.SQL_WAREHOUSE);
    await ServiceContext.initialize(
      {
        warehouseId:
          getConfiguredWarehouseId(registry.getRequired()) ?? needsWarehouse,
      },
      config?.client,
    );

    // Validate env vars
    registry.enforceValidation();

    const preparedPlugins = AppKit.preparePlugins(rawPlugins);
    const mergedConfig = {
      plugins: preparedPlugins,
    };

    const instance = new AppKit(mergedConfig);

    await Promise.all(instance.#setupPromises);

    // Build the global tracer provider now that every plugin's setup() has run
    // and contributed any span processors. Deferred to here so a single provider
    // carries all processors (OTLP + plugin-contributed); see TelemetryManager.
    TelemetryManager.start();

    await instance.#context.emitLifecycle("setup:complete");

    const app = instance as typeof instance & AppKitApi<T>;

    if (config.onPluginsReady) {
      logger.debug("Running onPluginsReady hook");
      await config.onPluginsReady(app);
      logger.debug("onPluginsReady hook completed");
    }

    if (isInternalTelemetryEnabled(config)) {
      AppKit.bootstrapInternalTelemetry();
    }

    const serverPlugin = instance.#pluginInstances.server;
    if (serverPlugin && typeof (serverPlugin as any).start === "function") {
      await (serverPlugin as any).start();
    }

    // Core owns graceful shutdown: install the signal handlers once every
    // plugin has started. Applies uniformly whether or not a server plugin
    // is present — server-less apps still get their telemetry flushed and
    // plugin shutdown() hooks run.
    instance.#lifecycle = new LifecycleManager(instance.#context);
    if (config.installSignalHandlers !== false) {
      instance.#lifecycle.installSignalHandlers();
    }

    return app;
  }

  /**
   * Internal teardown entry point for the test harness: delegates to the
   * lifecycle's non-exiting `shutdown({ exit: false })` (the phases are
   * canonical there). Not public API — AppKit does not support re-booting or
   * embedding, so real apps tear down only through the signal path. The harness
   * drops the core singletons and restores env after this resolves.
   * @internal
   */
  async [disposeApp](): Promise<void> {
    await this.#lifecycle?.shutdown({ exit: false });
  }

  private static bootstrapInternalTelemetry(): void {
    const serviceCtx = ServiceContext.get();
    const reporter = TelemetryReporter.initialize({
      workspaceId: serviceCtx.workspaceId,
      client: serviceCtx.client,
      appId: process.env.DATABRICKS_CLIENT_ID || "",
      appkitVersion: productVersion,
    });
    reporter.start();
    reporter.sendStartup().catch(() => {});
  }

  /**
   * Injects framework-owned default plugins the app author shouldn't have to
   * register by hand. Runs before {@link filterDevOnlyPlugins}, so a default
   * that is itself `devOnly` (like `ui-variants`) is present in dev and stripped
   * in prod through the exact same guard as any user plugin — never alive in a
   * deployed app.
   *
   * Currently injects the dev-only `ui-variants` recorder that backs the
   * `<Variants>` UI picker, so neither the developer nor their coding agent has
   * to remember to add it. If the app already registered it explicitly, that
   * entry wins and no duplicate is added.
   */
  private static withDefaultPlugins<
    T extends PluginData<PluginConstructor, unknown, string>[],
  >(plugins: T): T {
    const list = (plugins ?? []) as PluginData<
      PluginConstructor,
      unknown,
      string
    >[];

    const defaults: PluginData<PluginConstructor, unknown, string>[] = [
      uiVariants(),
    ];

    const missing = defaults.filter(
      (def) => !list.some((p) => p?.name === def.name),
    );

    return [...list, ...missing] as T;
  }

  /**
   * Drops plugins whose manifest declares `devOnly: true` unless
   * `NODE_ENV === "development"`. Runs before resource collection so a skipped
   * plugin is never constructed, never injects routes, and has its resource
   * requirements ignored — the framework, not the app author, enforces that
   * dev-only tooling can never run in a deployed app.
   *
   * This is the primary guard; plugins that expose a mutating dev endpoint
   * should still keep an in-handler `NODE_ENV` check as fail-safe defense
   * against being mounted through a path that bypasses this filter.
   */
  private static filterDevOnlyPlugins<
    T extends PluginData<PluginConstructor, unknown, string>[],
  >(plugins: T): T {
    if (!plugins || process.env.NODE_ENV === "development") return plugins;

    return plugins.filter((pluginData) => {
      const isDevOnly = pluginData?.plugin?.manifest?.devOnly === true;
      if (isDevOnly) {
        logger.debug(
          "Skipping dev-only plugin %s (NODE_ENV=%s)",
          pluginData?.name ?? "unknown",
          process.env.NODE_ENV ?? "<unset>",
        );
      }
      return !isDevOnly;
    }) as T;
  }

  private static preparePlugins(
    plugins: PluginData<PluginConstructor, unknown, string>[],
  ) {
    const result: InputPluginMap = {};
    for (const currentPlugin of plugins) {
      result[currentPlugin.name] = {
        plugin: currentPlugin.plugin,
        config: currentPlugin.config as Record<string, unknown>,
      };
    }
    return result;
  }
}

/**
 * Bootstraps AppKit with the provided configuration.
 *
 * Initializes telemetry, cache, and service context, then registers plugins
 * in phase order (core, normal, deferred) and awaits their setup.
 * If a `onPluginsReady` callback is provided it runs after plugin setup but
 * before the server starts, giving you access to the full appkit handle
 * for registering custom routes or performing async setup.
 * The returned object maps each plugin name to its `exports()` API,
 * with an `asUser(req)` method for user-scoped execution.
 *
 * @returns A `PluginMap` keyed by plugin name with typed exports
 *
 * @example Minimal server
 * ```ts
 * import { createApp, server } from "@databricks/appkit";
 *
 * await createApp({
 *   plugins: [server()],
 * });
 * ```
 *
 * @example Server with custom routes via onPluginsReady
 * ```ts
 * import { createApp, server, analytics } from "@databricks/appkit";
 *
 * await createApp({
 *   plugins: [server(), analytics({})],
 *   onPluginsReady(appkit) {
 *     appkit.server.extend((app) => {
 *       app.get("/custom", (_req, res) => res.json({ ok: true }));
 *     });
 *   },
 * });
 * ```
 */
export async function createApp<
  T extends PluginData<PluginConstructor, unknown, string>[],
>(
  config: {
    plugins?: T;
    telemetry?: TelemetryConfig;
    cache?: CacheConfig;
    client?: WorkspaceClient;
    /** Runs after plugin setup but **before** the server starts. */
    onPluginsReady?: (appkit: AppKitApi<T>) => void | Promise<void>;
    disableInternalTelemetry?: boolean;
  } = {},
): Promise<AppKitApi<T>> {
  return AppKit._createApp(config);
}
