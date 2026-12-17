import type express from "express";
import type { JSONSchema7 } from "json-schema";

import type { StreamConfig } from "./execute";
import type {
  DiscoveryDescriptor,
  PluginManifest as GeneratedPluginManifest,
  PluginScaffoldingRules,
  ResourceFieldEntry,
} from "./schemas/manifest";

// Re-export the canonical schema-derived types as the shared definitions.
// Sourced from `./schemas/manifest` (the Zod canonical) so `DiscoveryDescriptor`
// stays the discriminated union shape rather than the free-form predecessor.
export type { ResourceFieldEntry, DiscoveryDescriptor, PluginScaffoldingRules };
// Re-export the naming helpers so `shared` consumers import them from here.
export { camelToKebab, kebabToCamel } from "./naming";

export function hasConflictingPostgresPlugins(
  names: ReadonlySet<string>,
): boolean {
  return names.has("database") && names.has("lakebase");
}

export function assertSinglePostgresPlugin(names: ReadonlySet<string>): void {
  if (hasConflictingPostgresPlugins(names)) {
    throw new Error(
      "Choose one Postgres plugin: database and lakebase share the same resource.",
    );
  }
}

/** Base plugin interface. */
export interface BasePlugin {
  name: string;

  /**
   * Cancel in-flight work (abort signals, SSE streams). Runs in the first
   * phase of graceful shutdown, BEFORE any plugin's `shutdown()` hook —
   * so it must not tear down shared resources (e.g. connection pools)
   * that other plugins' hooks may still need. Put teardown in `shutdown()`.
   */
  abortActiveOperations?(): void;

  /**
   * Optional graceful-shutdown hook.
   *
   * Invoked by AppKit's core lifecycle manager during graceful shutdown
   * (SIGTERM/SIGINT), after `abortActiveOperations()` has run. Use it to
   * drain in-flight work or release resources. Each plugin's hook is bounded
   * by a per-plugin timeout and runs concurrently with other plugins' hooks;
   * errors are logged and never abort the shutdown.
   */
  shutdown?(): Promise<void> | void;

  setup(): Promise<void>;

  injectRoutes(router: express.Router): void;

  getEndpoints(): PluginEndpointMap;

  getSkipBodyParsingPaths?(): ReadonlySet<string>;

  exports?(): unknown;

  clientConfig?(): Record<string, unknown>;

  /** Vite plugins added to the dev server (development only). Typed loosely so `shared` doesn't depend on `vite`. */
  vitePlugins?(): unknown[];

  /**
   * Binds runtime dependencies (telemetry, cache, plugin context) after the
   * plugin has been constructed. Called by the AppKit core before `setup()`.
   */
  attachContext?(deps: {
    context?: unknown;
    telemetryConfig?: TelemetryOptions;
  }): void;
}

/** Base configuration interface for AppKit plugins */
export interface BasePluginConfig {
  name?: string;
  host?: string;

  [key: string]: unknown;

  /*
   * Telemetry configuration
   * @default true for all telemetry types
   */
  telemetry?: TelemetryOptions;

  /**
   * SSE stream configuration for this plugin's `executeStream()` calls (buffer
   * sizes, `maxEventSize`, TTL, heartbeat). Sets the plugin's StreamManager
   * defaults; a per-call `stream` config still overrides these. Use it to raise
   * `maxEventSize` above the 5 MiB default when a stream emits larger events.
   */
  streamConfig?: StreamConfig;
}

export type TelemetryOptions =
  | boolean
  | {
      traces?: boolean;
      metrics?: boolean;
      logs?: boolean;
    };

export interface PluginConfig {
  config?: unknown;
  plugin: PluginConstructor;
}

export type PluginPhase = "core" | "normal" | "deferred";

/**
 * Plugin constructor with required manifest declaration.
 * All plugins must declare a manifest with their metadata and resource requirements.
 */
export type PluginConstructor<
  C = BasePluginConfig,
  I extends BasePlugin = BasePlugin,
> = (new (config: C) => I) & {
  DEFAULT_CONFIG?: Record<string, unknown>;
  phase?: PluginPhase;
  /**
   * Static manifest declaring plugin metadata and resource requirements.
   * Required for all plugins.
   */
  manifest: PluginManifest;
  /**
   * Optional runtime resource requirements based on config.
   * Use this when resource requirements depend on plugin configuration.
   */
  getResourceRequirements?(config: C): ResourceRequirement[];
};

/**
 * Manifest declaration for plugins.
 * Extends the schema-derived PluginManifest with a generic name parameter
 * and uses JSONSchema7 for config.schema (the schema-inferred ConfigSchema
 * is too restrictive for plugin consumers).
 *
 * @see {@link GeneratedPluginManifest} — Zod-inferred base from `schemas/manifest`
 * @see `packages/appkit/src/registry/types.ts` `PluginManifest` — strict appkit narrowing (enum types)
 */
export interface PluginManifest<TName extends string = string> extends Omit<
  GeneratedPluginManifest,
  | "name"
  | "config"
  | "$schema"
  | "resources"
  | "displayName"
  | "description"
  | "author"
  | "version"
  | "repository"
  | "keywords"
  | "license"
  | "onSetupMessage"
  | "hidden"
  | "devOnly"
  | "stability"
  | "deprecated"
> {
  name: TName;
  resources: {
    required: Omit<ResourceRequirement, "required">[];
    optional: Omit<ResourceRequirement, "required">[];
  };
  config?: {
    schema: JSONSchema7;
  };
  /** Human-readable display name for UI and CLI */
  displayName: string;
  /** Brief description of what the plugin does */
  description: string;
  /** Author name or organization */
  author?: string;
  /** Plugin version (semver format) */
  version?: string;
  /** URL to the plugin's source repository */
  repository?: string;
  /** Keywords for plugin discovery */
  keywords?: string[];
  /** SPDX license identifier */
  license?: string;
  /** Message displayed to the user after project initialization. Use this to inform about manual setup steps (e.g. environment variables, resource provisioning). */
  onSetupMessage?: string;
  /** When true, this plugin is excluded from the template plugins manifest (appkit.plugins.json) during sync. */
  hidden?: boolean;
  /** When true, this plugin is only registered when NODE_ENV === "development". In any other environment createApp skips it entirely (not constructed, no routes, resources not validated). Use for dev-only tooling that must never run in a deployed app. */
  devOnly?: boolean;
  /** Plugin stability level. Beta plugins may have breaking API changes between minor releases but are on a path to GA. GA (general availability) plugins follow semver strictly. */
  stability?: "beta" | "ga";
  /** When true, the plugin is deprecated. It still ships and functions, but tooling (e.g. `appkit plugin list`) may hide or flag it. The recommended replacement is noted in the plugin description. */
  deprecated?: boolean;
}

/**
 * Resource requirement with runtime fields added beyond the schema definition.
 * - `fields` is made required (schema has it optional, but registry always populates it)
 * - `required` boolean tracks whether the resource is mandatory at runtime
 *
 * Defined as a flat structural shape rather than narrowing the schema-derived
 * discriminated union. Per-type permission tightness is enforced by the
 * Zod parse at validation time; expressing it in the consumer-facing
 * `ResourceRequirement` would force every plugin to thread the variant type
 * through `getResourceRequirements()` for no runtime benefit.
 *
 * @see `packages/shared/src/schemas/manifest.ts` `resourceRequirementSchema` — Zod discriminated union
 * @see `packages/appkit/src/registry/types.ts` `ResourceRequirement` — strict appkit narrowing (enum types)
 */
export interface ResourceRequirement {
  type: string;
  alias: string;
  resourceKey: string;
  description: string;
  permission: string;
  fields: Record<string, ResourceFieldEntry>;
  required: boolean;
}

export type ConfigFor<T> = T extends { DEFAULT_CONFIG: infer D }
  ? D
  : T extends new (...args: any[]) => { config: infer C }
    ? C
    : BasePluginConfig;

// Optional config plugin definition (used internally)
export type OptionalConfigPluginDef<P extends PluginConstructor> = {
  plugin: P;
  config?: Partial<ConfigFor<P>>;
};

// Input plugin map type (used internally by AppKit)
export type InputPluginMap = {
  [key: string]: OptionalConfigPluginDef<PluginConstructor> | undefined;
};

// AppKit with plugins - extracts instances from plugin map
export type AppKitWithPlugins<T extends InputPluginMap> = {
  [K in keyof T]: T[K] extends {
    plugin: PluginConstructor<BasePluginConfig, infer I>;
  }
    ? I
    : never;
};

/**
 * Extracts the exports type from a plugin.
 * This is the return type of the plugin's exports() method.
 * If the plugin doesn't implement exports(), returns an empty object type.
 */
export type PluginExports<T extends BasePlugin> =
  T["exports"] extends () => infer R ? R : Record<string, never>;

/**
 * Wraps an SDK with the `asUser` method that AppKit automatically adds.
 * When `asUser(req)` is called, it returns the same SDK but scoped to the user's credentials.
 *
 * When the SDK is a function (callable export), it is returned as-is since
 * the plugin manages its own `asUser` pattern per-call.
 */
export type WithAsUser<SDK> = SDK extends (...args: any[]) => any
  ? SDK
  : SDK & {
      /**
       * @deprecated Use appkit.asUser(req) instead.
       * Execute operations using the user's identity from the request.
       * Returns a user-scoped SDK where all methods execute with the
       * user's Databricks credentials instead of the service principal.
       */
      asUser: (req: IAppRequest) => SDK;
    };

/**
 * Maps plugin names to their exported types (with asUser automatically added).
 * Each plugin exposes its public API via the exports() method, and AppKit
 * wraps it with asUser() for user-scoped execution. Callable exports
 * (functions) are passed through without wrapping, as they manage their own
 * `asUser` pattern (e.g. files plugin).
 *
 * The key is the plugin's manifest `name`, which is camelCase by convention
 * (`appkit.aiSearch`), so it doubles as a valid JS accessor.
 */
export type PluginMap<
  U extends readonly PluginData<PluginConstructor, unknown, string>[],
> = {
  [P in U[number] as P["name"]]: WithAsUser<
    PluginExports<InstanceType<P["plugin"]>>
  >;
};

/** A scoped SDK cannot change the execution principal through chaining. */
export type ScopedExports<T> = T extends (...args: any[]) => any
  ? T
  : T extends Promise<infer R>
    ? Promise<ScopedExports<R>>
    : T extends object
      ? {
          [K in keyof T as K extends `as${Capitalize<string>}`
            ? never
            : K]: ScopedExports<T[K]>;
        }
      : T;

export type ScopedPluginMap<
  U extends readonly PluginData<PluginConstructor, unknown, string>[],
> = {
  [P in U[number] as P["name"]]: ScopedExports<
    PluginExports<InstanceType<P["plugin"]>>
  >;
};

export type UserScopedApp<
  U extends readonly PluginData<PluginConstructor, unknown, string>[],
> = ScopedPluginMap<U> & {
  run<T>(fn: (kit: ScopedPluginMap<U>) => T | Promise<T>): Promise<T>;
};

/** App instance with plugin exports and an explicit caller-scoped entry point. */
export type AppKitApi<
  U extends readonly PluginData<PluginConstructor, unknown, string>[],
> = PluginMap<U> & { asUser(req: IAppRequest): UserScopedApp<U> };

/** Tuple of plugin class, config, and name. Created by `toPlugin()` and passed to `createApp()`. */
export type PluginData<T, U, N> = { plugin: T; config: U; name: N };
/** Factory function type returned by `toPlugin()`. Accepts optional config and returns a PluginData tuple. */
export type ToPlugin<T, U, N extends string> = (
  config?: U,
) => PluginData<T, U, N>;

/** Express router type for plugin route registration */
export type IAppRouter = express.Router;
export type IAppResponse = express.Response;
export type IAppRequest = express.Request;

export type HttpMethod = "get" | "post" | "put" | "delete" | "patch" | "head";

export type RouteConfig = {
  /** Unique name for this endpoint (used for frontend access) */
  name: string;
  method: HttpMethod;
  path: string;
  handler: (req: IAppRequest, res: IAppResponse) => Promise<void>;
  /** When true, the server will skip JSON body parsing for this route (e.g. file uploads). */
  skipBodyParsing?: boolean;
};

/** Map of endpoint names to their full paths for a plugin */
export type PluginEndpointMap = Record<string, string>;

/** Map of plugin names to their endpoint maps */
export type PluginEndpoints = Record<string, PluginEndpointMap>;

/** Map of plugin names to their client-exposed config */
export type PluginClientConfigs = Record<string, Record<string, unknown>>;

export interface QuerySchemas {
  [key: string]: unknown;
}
