import {
  fromJsonSchema,
  type StandardSchemaWithJSON,
} from "@modelcontextprotocol/server";
import type { Request } from "express";
import {
  SCOPE_BY_TYPE,
  type SQLBooleanMarker,
  type SQLNumberMarker,
  type ToolAnnotations,
  type ToolProvider,
  userApiScopeSchema,
} from "shared";
import type { z } from "zod";

import {
  normalizeIdentityError,
  runOutsideCallerScope,
} from "../../context/execution-context";
import { getPluginResourceTypes } from "../../context/resource-capabilities";
import { AuthenticationError } from "../../errors";
import { IdentityExpiredError } from "../../errors/identity-expired";
import { createLogger } from "../../logging/logger";
import { requiresApproval } from "../../plugins/agents/approval";
import type { analyticsQueryToolSchema } from "../../plugins/analytics/analytics";
import type { lakebaseQueryToolSchema } from "../../plugins/lakebase/lakebase";
import type { PluginContext } from "../plugin-context";
import { keepEveryToolkitTool } from "./build-toolkit";
import { createPluginsProxy } from "./plugins-map";
import { getRequiredScopes } from "./scope-error";
import { resolveToolkitFromProvider } from "./toolkit-resolver";
import {
  normalizeOutputJSONSchema,
  rebaseOutputJSONSchema,
} from "./tools/json-schema";
import {
  captureToolInputError,
  toolInputError,
} from "./tools/tool-input-error";
import type { QueryToolsOptions, ToolkitEntry } from "./types";

/** The result of an MCP `tools/call`, and of a `ctx.plugins` call. */
export type CallToolResult = {
  content: { type: "text"; text: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

/**
 * Named analytics queries, keyed by query name. AppKit's type generator fills
 * it in (`declare module "@databricks/appkit"`) from `config/queries/`.
 */
export interface QueryRegistry {
  [key: string]: {
    name: string;
    parameters: Record<string, unknown>;
    result: unknown[];
  };
}

/** One toolkit tool of a plugin, called from a tool's `ctx.plugins`. */
export type ToolMethod<A = Record<string, unknown>> = (
  args: A,
) => Promise<CallToolResult>;

type LiteralKeys<T> = keyof {
  [K in keyof T as string extends K ? never : K]: T[K];
};

/** A named query tool takes each parameter as the JSON value its SQL type accepts. */
type QueryToolArgs<P> = {
  [K in keyof P]: P[K] extends SQLBooleanMarker
    ? boolean
    : P[K] extends SQLNumberMarker
      ? number
      : string;
};

type NamedQueryMethods = [LiteralKeys<QueryRegistry>] extends [never]
  ? { [name: `query.${string}`]: ToolMethod }
  : {
      [K in LiteralKeys<QueryRegistry> as `query.${K & string}`]: ToolMethod<
        QueryToolArgs<QueryRegistry[K]["parameters"]>
      >;
    };

/**
 * `ctx.plugins`: each registered plugin's toolkit tools, keyed by their exact
 * local names. Files and Genie tools are keyed by volume and space, which the
 * plugins' config doesn't carry as types, so they take untyped arguments.
 */
export type ToolPlugins = Readonly<
  Record<string, Readonly<Record<string, ToolMethod>>>
> & {
  readonly analytics: Readonly<
    {
      query: ToolMethod<z.input<typeof analyticsQueryToolSchema>>;
    } & NamedQueryMethods
  >;
  readonly lakebase: Readonly<{
    query: ToolMethod<z.input<typeof lakebaseQueryToolSchema>>;
  }>;
  readonly files: Readonly<Record<string, ToolMethod>>;
  readonly genie: Readonly<Record<string, ToolMethod>>;
};

/** The calling tool, as `ctx.plugins` needs it. */
export interface ToolPluginsCaller {
  /** The calling tool's name, for error messages. */
  label: string;
  /**
   * Whether the calling tool may call write tools: it is itself one the agents
   * approval gate stops for (a mutating `effect`), so no write runs unapproved.
   */
  writes: boolean;
  /** Whether the calling tool is read-only (`effect: "read"`), so it may call only read-only tools. */
  readOnly: boolean;
  /** The identity the calling tool runs as. */
  runAs: "user" | "app";
  /** Runs a call in the scope the calling tool started in. */
  run: <T>(fn: () => T) => T;
}

type Logger = ReturnType<typeof createLogger>;

const toolsLogger = createLogger("tools");
const knownScopes: ReadonlySet<string> = new Set(userApiScopeSchema.options);

/** Scope names from a missing-scope error, limited to real scope names: the rest is exception text. */
function missingScopes(error: unknown, declared: string[]): string[] {
  const named = (getRequiredScopes(error) ?? "")
    .split(/[\s,]+/)
    // Scope names are short; skipping long pieces keeps the trim below from going quadratic on caller text.
    .filter((piece) => piece.length <= 64)
    .map((piece) => piece.replace(/[.;:]+$/, ""));
  return [
    ...new Set(
      named.filter(
        (scope) => knownScopes.has(scope) || declared.includes(scope),
      ),
    ),
  ];
}

/** User API scopes a plugin's tools need when run as the caller. */
export function pluginScopes(provider: ToolProvider): string[] {
  const manifest = (
    provider.constructor as { manifest?: { scopes?: string[] } }
  ).manifest;
  // Required and bound optional resources only: an unset optional resource needs no scope.
  const resourceScopes = getPluginResourceTypes(provider).flatMap((type) =>
    Object.hasOwn(SCOPE_BY_TYPE, type)
      ? [SCOPE_BY_TYPE[type as keyof typeof SCOPE_BY_TYPE]]
      : [],
  );
  return [...new Set([...(manifest?.scopes ?? []), ...resourceScopes])];
}

export function hasQueries(provider: ToolProvider): provider is ToolProvider & {
  queries(opts?: QueryToolsOptions): Record<string, ToolkitEntry>;
} {
  return "queries" in provider && typeof provider.queries === "function";
}

/** A legacy flag saying "not read-only" wins over `effect`, as in the agents' approval gate. */
export function legacyNotReadOnly(annotations?: ToolAnnotations): boolean {
  return (
    annotations?.destructive === true ||
    (annotations?.readOnly === false &&
      (annotations.effect === undefined || annotations.effect === "read"))
  );
}

/** Read-only by `effect`, with no legacy flag saying otherwise: what mcp() serves by default and advertises as `readOnlyHint`. */
export function isReadOnly(annotations?: ToolAnnotations): boolean {
  return annotations?.effect === "read" && !legacyNotReadOnly(annotations);
}

/** Whether a tool writes: a mutating `effect` (the agents approval gate's rule) or a legacy flag saying it isn't read-only. */
function isWriteTool(annotations?: ToolAnnotations): boolean {
  return requiresApproval(annotations) || legacyNotReadOnly(annotations);
}

type JsonSchema = Record<string, unknown>;

/** Resolve a local $ref ("#", "#/$defs/...", "#/definitions/...") against the root schema. */
function resolveLocalRef(
  root: JsonSchema,
  ref: string,
): JsonSchema | undefined {
  if (ref === "#") return root;
  if (!ref.startsWith("#/$defs/") && !ref.startsWith("#/definitions/"))
    return undefined;
  let node: unknown = root;
  for (const segment of ref.slice(2).split("/")) {
    const key = decodeURIComponent(segment)
      .replaceAll("~1", "/")
      .replaceAll("~0", "~");
    if (!node || typeof node !== "object" || !Object.hasOwn(node, key))
      return undefined;
    node = (node as JsonSchema)[key];
  }
  return node && typeof node === "object" ? (node as JsonSchema) : undefined;
}

/** MCP input schemas must describe objects, including through local refs and unions. */
export function isObjectSchema(
  schema: unknown,
  root = schema as JsonSchema,
  seen = new Set<string>(),
  allowUnconstrained = false,
): boolean {
  if (schema === true) return allowUnconstrained;
  if (!schema || typeof schema !== "object" || Array.isArray(schema))
    return false;
  const node = schema as JsonSchema;
  if (node.type !== undefined && node.type !== "object") return false;
  const unions = ["anyOf", "oneOf"].flatMap((key) =>
    Array.isArray(node[key]) ? (node[key] as unknown[]) : [],
  );
  const all = Array.isArray(node.allOf) ? node.allOf : [];
  let refObject = false;
  if (typeof node.$ref === "string") {
    if (seen.has(node.$ref)) refObject = true;
    else {
      const target = resolveLocalRef(root, node.$ref);
      if (
        !target ||
        !isObjectSchema(
          target,
          root,
          new Set([...seen, node.$ref]),
          allowUnconstrained || node.type === "object",
        )
      )
        return false;
      refObject = true;
    }
  }
  const anchored =
    allowUnconstrained ||
    node.type === "object" ||
    node.properties !== undefined ||
    refObject ||
    all.some((branch) => isObjectSchema(branch, root, seen));
  const object = anchored || unions.length > 0;
  return (
    object &&
    unions.every((branch) => isObjectSchema(branch, root, seen, anchored)) &&
    all.every((branch) => isObjectSchema(branch, root, seen, true))
  );
}

/** A tool's result schema as MCP serves it, which may wrap the result. */
export interface ServedOutput {
  schema: StandardSchemaWithJSON;
  validator: StandardSchemaWithJSON;
  /** MCP structured content must be an object, so any other result is served as `{ result }`. */
  wrapped: boolean;
}

export function servedOutput(
  json: Record<string, unknown> | undefined,
): ServedOutput | undefined {
  if (!json) return undefined;
  const normalized = normalizeOutputJSONSchema(json);
  const wrapped = !isObjectSchema(normalized);
  const validator = fromJsonSchema(normalized);
  if (!wrapped) return { schema: validator, validator, wrapped };
  const { $defs, definitions, ...value } = rebaseOutputJSONSchema(normalized);
  const wire: Record<string, unknown> = {
    type: "object",
    properties: { result: value },
    required: ["result"],
    ...($defs === undefined ? {} : { $defs }),
    ...(definitions === undefined ? {} : { definitions }),
  };
  return { schema: fromJsonSchema(wire), validator, wrapped };
}

/** Run a toolkit tool as the given identity, as `mcp()` serves it. */
export function runToolkitTool(
  context: PluginContext,
  req: Request,
  provider: ToolProvider,
  pluginName: string,
  localName: string,
  runAs: "user" | "app",
  args: unknown,
  signal: AbortSignal,
  timeoutMs = 300_000,
): Promise<unknown> {
  return runAs === "user"
    ? context.executeTool(req, pluginName, localName, args, signal, timeoutMs)
    : runOutsideCallerScope(() =>
        provider.executeAgentTool(
          localName,
          args,
          AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
        ),
      );
}

/** Turn a tool run into the result `tools/call` returns: failures and bad arguments become `isError`. */
export async function toCallToolResult(
  run: () => Promise<unknown>,
  options: {
    name: string;
    scopes: string[];
    output?: ServedOutput;
    text?: (result: unknown) => string;
    req: Request;
    logger: Logger;
    rethrowIdentityExpired?: boolean;
  },
): Promise<CallToolResult> {
  const { name, output, text, logger } = options;
  try {
    // A tool that rejects its arguments still returns text (agents show it to the model);
    // it reports the failure explicitly, so over MCP it becomes isError.
    const { result, inputError } = await captureToolInputError(run);
    if (inputError !== undefined)
      return {
        isError: true,
        content: [{ type: "text", text: inputError }],
      };
    // No result (e.g. a statement without a result payload) is an empty object, as text it stays empty.
    const structured = output
      ? (JSON.parse(
          JSON.stringify(
            output.wrapped ? { result } : result === undefined ? {} : result,
          ),
        ) as Record<string, unknown>)
      : undefined;
    const value = output?.wrapped ? structured?.result : structured;
    if (output) {
      const checked = await output.validator["~standard"].validate(value);
      if (checked.issues) {
        if (typeof result === "string")
          return { isError: true, content: [{ type: "text", text: result }] };
        logger.error(
          'Tool "%s" returned output that does not match its output schema: %O',
          name,
          checked.issues,
        );
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Tool "${name}" returned output that does not match its output schema.`,
            },
          ],
        };
      }
    }
    return {
      content: [
        {
          type: "text",
          text: text
            ? text(result)
            : typeof result === "string"
              ? result
              : result === undefined
                ? ""
                : (JSON.stringify(output ? value : result) ?? ""),
        },
      ],
      ...(output ? { structuredContent: structured } : {}),
    };
  } catch (caught) {
    const error = normalizeIdentityError(caught);
    if (options.rethrowIdentityExpired && error instanceof IdentityExpiredError)
      throw error;
    return {
      isError: true,
      content: [{ type: "text", text: toolFailureMessage(error, options) }],
    };
  }
}

/** Log a failed tool call and return the message its caller gets, which hides the error's own text. */
export function toolFailureMessage(
  error: unknown,
  options: { name: string; scopes: string[]; req: Request; logger: Logger },
): string {
  const { name, scopes, req, logger } = options;
  logger.error('Tool "%s" failed: %O', name, error);
  const missing = missingScopes(error, scopes);
  return error instanceof AuthenticationError
    ? req.header("x-forwarded-access-token")
      ? `Tool "${name}" received a user token without a user ID (x-forwarded-user).`
      : `Tool "${name}" requires a user token. Declare user_api_scopes: ${scopes.join(", ") || "(none specified)"}.`
    : missing.length
      ? `Tool "${name}" requires user_api_scopes: ${missing.join(", ")}.`
      : `Tool "${name}" failed.`;
}

/**
 * Build `ctx.plugins` for one call of a tool: every registered plugin's toolkit
 * tools (`toolkit()`, else `getAgentTools()`, plus named queries), each
 * returning what `tools/call` returns for it, run as the calling tool.
 * `timeoutMs` bounds each call and `beforeCall` runs before each one (the
 * agents plugin counts it against the run's tool-call budget), as the host
 * treats its own tool calls.
 */
export function createToolPlugins(
  context: PluginContext,
  req: Request,
  signal: AbortSignal,
  caller: ToolPluginsCaller,
  options: {
    timeoutMs?: number;
    beforeCall?: () => void;
    rethrowIdentityExpired?: boolean;
  } = {},
): ToolPlugins {
  const { timeoutMs = 300_000, beforeCall, rethrowIdentityExpired } = options;
  const label = `Tool "${caller.label}": ctx.plugins`;
  const providers = new Map(
    context.getToolProviders().map(({ name, provider }) => [name, provider]),
  );
  const plugins: Record<string, unknown> = Object.create(null);
  for (const [name, provider] of providers) {
    let methods: Record<string, ToolMethod> | undefined;
    Object.defineProperty(plugins, name, {
      enumerable: true,
      get: () => {
        // Discovered in the calling tool's scope, even when first read later from another request.
        methods ??= caller.run(() => pluginMethods(name, provider));
        if (Object.keys(methods).length === 0)
          throw new Error(
            `${label} referenced plugin '${name}', which is registered but exposes no agent tools.`,
          );
        return methods;
      },
    });
  }
  const nonProviders = new Set(
    context.getPluginNames().filter((name) => !Object.hasOwn(plugins, name)),
  );
  return createPluginsProxy<ToolPlugins>(plugins, label, nonProviders);

  function pluginMethods(
    pluginName: string,
    provider: ToolProvider,
  ): Record<string, ToolMethod> {
    // Keep every tool even when a provider gives two of them one record key: methods are keyed by local name.
    const { result: toolkit } = keepEveryToolkitTool(() =>
      resolveToolkitFromProvider(pluginName, provider),
    );
    const entries = Object.values(toolkit);
    // Named queries are read from disk; a failure there must not hide the plugin's other tools.
    let queriesFailed: string | undefined;
    if (hasQueries(provider)) {
      try {
        entries.push(...Object.values(provider.queries()));
      } catch (error) {
        queriesFailed = error instanceof Error ? error.message : String(error);
        toolsLogger.warn(
          'Plugin "%s": its named queries could not be loaded: %s',
          pluginName,
          queriesFailed,
        );
      }
    }
    const methods: Record<string, ToolMethod> = Object.create(null);
    const owners = new Map<string, string>();
    for (const entry of entries) {
      if (entry.localName === "then")
        throw new Error(
          `${label}.${pluginName}: tool name "then" is reserved and cannot be called through ctx.plugins.`,
        );
      // A toolkit may include another plugin's entry; on a shared local name the plugin's own tool wins.
      if (
        owners.get(entry.localName) === pluginName &&
        entry.pluginName !== pluginName
      )
        continue;
      owners.set(entry.localName, entry.pluginName);
      // Every call is checked against the schema the tool advertises, the one MCP clients are checked against.
      // A schema that can't be compiled fails only its own tool, when it is called.
      let parameters: StandardSchemaWithJSON;
      try {
        parameters = fromJsonSchema(
          (entry.def.parameters ?? { type: "object" }) as Record<
            string,
            unknown
          >,
        );
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        methods[entry.localName] = () => {
          throw new Error(
            `${label}.${pluginName}["${entry.localName}"] has an input schema that can't be used: ${reason}`,
          );
        };
        continue;
      }
      methods[entry.localName] = (args) =>
        call(pluginName, entry, args, parameters);
    }
    return new Proxy(methods, {
      get(target, prop) {
        // A tool named "then" must not make the map a thenable that `await` would call.
        if (prop === "then") return undefined;
        if (typeof prop !== "string" || Object.hasOwn(target, prop))
          return Reflect.get(target, prop);
        // Probes from runtime tooling (JSON, inspection) are not tool lookups.
        if (["toJSON", "constructor", "toString", "valueOf"].includes(prop))
          return undefined;
        throw new Error(
          `${label}.${pluginName} has no tool "${prop}". Tools: ${Object.keys(target).join(", ") || "(none)"}.${queriesFailed ? ` Its named queries could not be loaded: ${queriesFailed}.` : ""}`,
        );
      },
    });
  }

  function call(
    pluginName: string,
    entry: ToolkitEntry,
    args: unknown,
    parameters: StandardSchemaWithJSON | undefined,
  ): Promise<CallToolResult> {
    const localName = entry.localName;
    // The entry's own plugin runs it, as in mcp(), so the checks below match the handler that runs.
    const owner = entry.pluginName;
    const provider = providers.get(owner);
    if (!provider)
      throw new Error(
        `${label}.${pluginName}["${localName}"] belongs to plugin "${owner}", which isn't registered as a tool provider.`,
      );
    const annotations = entry.annotations ?? entry.def.annotations;
    if (isWriteTool(annotations) && !caller.writes)
      throw new Error(
        `Tool "${caller.label}" can't call ctx.plugins.${pluginName}["${localName}"]: that tool writes and "${caller.label}" is not a write tool. Mark "${caller.label}" effect: "write" to call it.`,
      );
    // A read-only tool is advertised as such, so it may not run a tool that doesn't say it only reads.
    if (caller.readOnly && !isReadOnly(annotations))
      throw new Error(
        `Tool "${caller.label}" is read-only, so it can't call ctx.plugins.${pluginName}["${localName}"], which isn't marked effect: "read". Mark "${caller.label}" effect: "write" to call it.`,
      );
    // A cancelled calling tool starts no more calls, even on a provider that ignores its signal.
    signal.throwIfAborted();
    beforeCall?.();
    const options = {
      name: `${owner}.${localName}`,
      scopes: caller.runAs === "app" ? [] : pluginScopes(provider),
      output: servedOutput(
        entry.def.outputSchema as Record<string, unknown> | undefined,
      ),
      req,
      logger: toolsLogger,
      rethrowIdentityExpired,
    };
    return caller.run(async () => {
      if (parameters) {
        const checked = await parameters["~standard"].validate(args);
        if (checked.issues) {
          const message = `Invalid arguments for ${localName}: ${checked.issues
            .map((issue) => {
              const path = (issue.path ?? [])
                .map((segment) =>
                  typeof segment === "object" ? segment.key : segment,
                )
                .join(".");
              return `${path || "(root)"}: ${issue.message}`;
            })
            .join("; ")}`;
          return toCallToolResult(async () => toolInputError(message), options);
        }
      }
      // The calling tool may have been cancelled while the arguments were checked.
      signal.throwIfAborted();
      return toCallToolResult(
        () =>
          runToolkitTool(
            context,
            req,
            provider,
            owner,
            localName,
            caller.runAs,
            args,
            signal,
            timeoutMs,
          ),
        options,
      );
    });
  }
}
