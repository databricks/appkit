import {
  fromJsonSchema,
  type StandardSchemaWithJSON,
} from "@modelcontextprotocol/server";
import type { Request } from "express";
import {
  SCOPE_BY_TYPE,
  type ToolAnnotations,
  type ToolProvider,
  userApiScopeSchema,
} from "shared";

import {
  getWorkspaceClient,
  runOutsideCallerScope,
} from "../../context/execution-context";
import { createRequestScope } from "../../context/request-scope";
import { getPluginResourceTypes } from "../../context/resource-capabilities";
import { keepEveryToolkitTool } from "../../core/agent/build-toolkit";
import { createPluginsProxy } from "../../core/agent/plugins-map";
import { getRequiredScopes } from "../../core/agent/scope-error";
import { resolveToolkitFromProvider } from "../../core/agent/toolkit-resolver";
import { isFunctionTool } from "../../core/agent/tools/function-tool";
import { captureToolInputError } from "../../core/agent/tools/tool-input-error";
import {
  isToolkitEntry,
  type AgentTools,
  type PluginToolkitProvider,
  type Plugins,
  type QueryToolsOptions,
  type ToolkitEntry,
} from "../../core/agent/types";
import type { PluginContext } from "../../core/plugin-context";
import { AuthenticationError } from "../../errors";
import { createLogger } from "../../logging/logger";

const logger = createLogger("mcp");
const lakebaseReason =
  "Lakebase tools run as the App: no workspace test yet confirms that an Apps-forwarded user token can mint a Lakebase credential (AppKit doesn't map the postgres scope).";
type Identity = "user" | "app";
// The identity a toolkit() call chose, kept on the entry it returns so a copy of that entry keeps it.
const identityKey = Symbol("mcp.runAs");
type ServedEntry = ToolkitEntry & { [identityKey]?: Identity };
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

interface ServedTool {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  annotations: ReturnType<typeof mapAnnotations>;
  runAs: Identity;
  scopes: string[];
  /** Checks each result; a result that does not match is a tool error. */
  outputSchema?: StandardSchemaWithJSON;
  view?: string;
  visibility?: "app";
  run(
    req: Request,
    args: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<{
    content: { type: "text"; text: string }[];
    isError?: boolean;
    structuredContent?: Record<string, unknown>;
  }>;
}

/** A legacy flag saying "not read-only" wins over `effect`, as in the agents' approval gate. */
function legacyNotReadOnly(annotations?: ToolAnnotations): boolean {
  return (
    annotations?.destructive === true ||
    (annotations?.readOnly === false &&
      (annotations.effect === undefined || annotations.effect === "read"))
  );
}

/** Served by a toolkit without `only`: read-only by `effect`, with no legacy flag saying otherwise. */
function isReadOnly(annotations?: ToolAnnotations): boolean {
  return annotations?.effect === "read" && !legacyNotReadOnly(annotations);
}

export function mapAnnotations(annotations?: ToolAnnotations) {
  const mapped: {
    readOnlyHint?: boolean;
    destructiveHint?: boolean;
    idempotentHint?: boolean;
  } = {};
  if (legacyNotReadOnly(annotations)) {
    mapped.readOnlyHint = false;
    // readOnly: false with destructive unset is treated as destructive, MCP's own default.
    mapped.destructiveHint = annotations?.destructive !== false;
  } else if (annotations?.effect) {
    mapped.readOnlyHint = annotations.effect === "read";
    if (annotations.effect !== "read")
      mapped.destructiveHint = annotations.effect === "destructive";
  } else {
    if (annotations?.readOnly !== undefined)
      mapped.readOnlyHint = annotations.readOnly;
    if (annotations?.destructive !== undefined)
      mapped.destructiveHint = annotations.destructive;
  }
  if (annotations?.idempotent !== undefined)
    mapped.idempotentHint = annotations.idempotent;
  return mapped;
}

function pluginScopes(provider: ToolProvider): string[] {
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

function hasQueries(provider: ToolProvider): provider is ToolProvider & {
  queries(opts?: QueryToolsOptions): Record<string, ToolkitEntry>;
} {
  return "queries" in provider && typeof provider.queries === "function";
}

function checkIdentity(label: string, runAs: unknown): Identity | undefined {
  if (runAs === undefined || runAs === "user" || runAs === "app") return runAs;
  throw new Error(
    `${label}: runAs must be "user" or "app" (got ${JSON.stringify(runAs)})`,
  );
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

/**
 * MCP requires an object input: the schema, every anyOf/oneOf/allOf branch and every local $ref
 * must resolve to an object. No type counts as an object only with properties or branches.
 */
function isObjectSchema(
  schema: unknown,
  root = schema as JsonSchema,
  seen = new Set<string>(),
): boolean {
  if (!schema || typeof schema !== "object") return false;
  const node = schema as JsonSchema;
  const branches = ["anyOf", "oneOf", "allOf"].flatMap(
    (key) => (node[key] ?? []) as unknown[],
  );
  let object: boolean;
  if (typeof node.$ref === "string") {
    // A ref already being checked counts as an object, so recursive schemas terminate.
    if (!seen.has(node.$ref)) {
      seen.add(node.$ref);
      const target = resolveLocalRef(root, node.$ref);
      if (!target || !isObjectSchema(target, root, seen)) return false;
    }
    object = node.type === undefined || node.type === "object";
  } else
    object =
      node.type === undefined
        ? branches.length > 0 || node.properties !== undefined
        : node.type === "object";
  return (
    object && branches.every((branch) => isObjectSchema(branch, root, seen))
  );
}

function toolkitIdentity(name: string, value?: unknown): Identity {
  const requested = checkIdentity(`MCP toolkit "${name}"`, value);
  // Stopgap: remove after a workspace test confirms Apps-forwarded user tokens can mint Lakebase credentials.
  if (name === "lakebase") {
    // Explicit, so the service principal's database rights are never served by accident.
    if (requested !== "app")
      throw new Error(
        `A Lakebase toolkit in mcp() must set runAs: "app". ${lakebaseReason}`,
      );
    return "app";
  }
  return requested ?? "user";
}

export function resolveTools(
  context: PluginContext,
  build: (plugins: Plugins) => AgentTools,
): ServedTool[] {
  const providers = new Map(
    context.getToolProviders().map(({ name, provider }) => [name, provider]),
  );
  const map: Record<string, PluginToolkitProvider> = {};
  for (const [name, provider] of providers) {
    map[name] = {
      toolkit: (options = {}) => {
        const { runAs, ...rest } = options;
        const identity = toolkitIdentity(name, runAs);
        // A tool that isn't read-only needs its local name in a real list in `only`, even if a custom
        // toolkit() ignored `only`; `only: null` or a string must not publish write tools.
        const served = (localName: string, annotations?: ToolAnnotations) =>
          isReadOnly(annotations) ||
          (Array.isArray(rest.only) && rest.only.includes(localName));
        // Build once with the requested options, keeping every tool, and judge only the entries the
        // provider returns: a shared name or a "__proto__" name matters only between served tools.
        const { result: resolved, keyOf } = keepEveryToolkitTool(() =>
          resolveToolkitFromProvider(name, provider, rest),
        );
        // A record built as {} turns a "__proto__" key into its prototype; refuse a served tool named so.
        const refuseProto = (localName: string) => {
          throw new Error(
            `MCP toolkit "${name}": tool "${localName}" would be named "__proto__", which can't be served; give it another name with toolkit({ rename })`,
          );
        };
        // A custom toolkit() that assigned record["__proto__"] = entry left no own key for the loop below.
        const lost = Object.getPrototypeOf(resolved);
        if (
          isToolkitEntry(lost) &&
          served(lost.localName, lost.annotations ?? lost.def.annotations)
        )
          refuseProto(lost.localName);
        const entries: Record<string, ServedEntry> = {};
        for (const [recordKey, entry] of Object.entries(resolved)) {
          if (
            !served(entry.localName, entry.annotations ?? entry.def.annotations)
          )
            continue;
          const key = keyOf(recordKey, entry);
          if (key === "__proto__") refuseProto(entry.localName);
          if (Object.hasOwn(entries, key))
            throw new Error(
              `MCP toolkit "${name}": tools "${entries[key].localName}" and "${entry.localName}" both map to "${key}"; give them different names with toolkit({ rename })`,
            );
          // Copy: a provider may return a cached record, and identity belongs to this call.
          entries[key] = { ...entry, [identityKey]: identity };
        }
        return entries;
      },
      // A query's identity comes from its file (.obo.sql = caller), so runAs does not apply.
      ...(hasQueries(provider)
        ? {
            queries: (options: QueryToolsOptions = {}) => {
              const entries: Record<string, ServedEntry> = {};
              for (const [key, entry] of Object.entries(
                provider.queries(options),
              )) {
                const annotations = entry.annotations ?? entry.def.annotations;
                // Query tools are read-only; anything else stays behind the write filter in toolkit().
                if (!isReadOnly(annotations)) continue;
                entries[key] = {
                  ...entry,
                  [identityKey]: annotations?.requiresUserContext
                    ? "user"
                    : "app",
                };
              }
              return entries;
            },
          }
        : {}),
    };
  }
  const nonProviders = new Set(
    context.getPluginNames().filter((name) => !(name in map)),
  );
  const selected = build(
    createPluginsProxy(map, "MCP: tools(plugins)", nonProviders),
  );
  const proto = Object.getPrototypeOf(selected);
  if (proto !== Object.prototype && proto !== null)
    throw new Error(
      'MCP: tools(plugins) must return a plain object; a "__proto__" key sets its prototype instead of adding a tool',
    );
  const tools: ServedTool[] = [];
  for (const [name, entry] of Object.entries(selected)) {
    const toolkit = isToolkitEntry(entry);
    if (!toolkit && !isFunctionTool(entry))
      throw new Error(
        `MCP tool "${name}" is not a function tool or toolkit entry`,
      );
    const provider = toolkit ? providers.get(entry.pluginName) : undefined;
    if (toolkit && !provider)
      throw new Error(`MCP tool "${name}" has no registered provider`);
    const runAs = toolkit
      ? ((entry as ServedEntry)[identityKey] ??
        toolkitIdentity(entry.pluginName))
      : (checkIdentity(`MCP tool "${name}"`, entry.runAs) ?? "user");
    const scopes =
      runAs === "app"
        ? []
        : toolkit
          ? pluginScopes(provider as ToolProvider)
          : [...new Set(entry.scopes ?? [])];
    const definition = toolkit ? entry.def : entry;
    const fn = isFunctionTool(entry) ? entry : undefined;
    const outputSchema =
      definition.outputSchema &&
      fromJsonSchema(definition.outputSchema as Record<string, unknown>);
    const parameters = (definition.parameters ?? {
      type: "object",
      properties: {},
    }) as Record<string, unknown>;
    // The MCP SDK rejects a non-object schema only at tools/list, which would break discovery of every tool.
    if (!isObjectSchema(parameters))
      throw new Error(
        `MCP tool "${name}" needs an object input schema (got ${parameters.type !== undefined && parameters.type !== "object" ? JSON.stringify(parameters.type) : "a schema that doesn't resolve to an object"}); wrap it in z.object({...})`,
      );
    const annotations = toolkit
      ? (entry.annotations ?? entry.def.annotations)
      : entry.annotations;
    logger.info(
      'Tool "%s": runAs=%s scopes=%s',
      name,
      runAs,
      scopes.join(", ") || "(none)",
    );
    if (runAs === "app")
      logger.warn(
        'Tool "%s" runs as the App service principal.%s',
        name,
        toolkit && entry.pluginName === "lakebase" ? ` ${lakebaseReason}` : "",
      );
    tools.push({
      name,
      description: definition.description ?? name,
      parameters,
      annotations: mapAnnotations(annotations),
      runAs,
      scopes,
      outputSchema,
      view: fn?.view,
      visibility: fn?.visibility,
      async run(req, args, signal) {
        try {
          // A tool that rejects its arguments still returns text (agents show it to the model);
          // it reports the failure explicitly, so over MCP it becomes isError.
          const { result, inputError } = await captureToolInputError(
            async (): Promise<unknown> => {
              if (toolkit)
                return runAs === "user"
                  ? context.executeTool(
                      req,
                      entry.pluginName,
                      entry.localName,
                      args,
                      signal,
                    )
                  : runOutsideCallerScope(() =>
                      (provider as ToolProvider).executeAgentTool(
                        entry.localName,
                        args,
                        AbortSignal.any([signal, AbortSignal.timeout(300_000)]),
                      ),
                    );
              return runAs === "user"
                ? createRequestScope(req).run(() => entry.execute(args))
                : runOutsideCallerScope(() => entry.execute(args));
            },
          );
          if (inputError !== undefined)
            return {
              isError: true,
              content: [{ type: "text", text: inputError }],
            };
          if (outputSchema) {
            // A string cannot be the structured output, so it is the tool's own error message.
            if (typeof result === "string")
              return {
                isError: true,
                content: [{ type: "text", text: result }],
              };
            const checked = await outputSchema["~standard"].validate(result);
            if (checked.issues) {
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
          const text = fn?.text
            ? fn.text(result)
            : typeof result === "string"
              ? result
              : (JSON.stringify(result) ?? "");
          return {
            content: [{ type: "text", text }],
            ...(outputSchema
              ? { structuredContent: result as Record<string, unknown> }
              : {}),
          };
        } catch (error) {
          logger.error('Tool "%s" failed: %O', name, error);
          const missing = missingScopes(error, scopes);
          const text =
            error instanceof AuthenticationError
              ? req.header("x-forwarded-access-token")
                ? `Tool "${name}" received a user token without a user ID (x-forwarded-user).`
                : `Tool "${name}" requires a user token. Declare user_api_scopes: ${scopes.join(", ") || "(none specified)"}.`
              : missing.length
                ? `Tool "${name}" requires user_api_scopes: ${missing.join(", ")}.`
                : `Tool "${name}" failed.`;
          return { isError: true, content: [{ type: "text", text }] };
        }
      },
    });
  }
  return tools;
}

export async function checkScopes(tools: ServedTool[]): Promise<void> {
  const scopes = [...new Set(tools.flatMap((tool) => tool.scopes))];
  logger.info("Required user_api_scopes: %s", scopes.join(", ") || "(none)");
  const name = process.env.DATABRICKS_APP_NAME;
  if (!name) return;
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const app = await Promise.race([
      runOutsideCallerScope(() =>
        getWorkspaceClient().apps.getApp(
          { name },
          { signal: controller.signal },
        ),
      ),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new Error("App user_api_scopes check timed out"));
        }, 3_000);
      }),
    ]);
    const missing = scopes.filter(
      (scope) => !app.effectiveUserApiScopes?.includes(scope),
    );
    if (missing.length)
      logger.warn("App is missing user_api_scopes: %s", missing.join(", "));
  } catch (error) {
    logger.warn("Could not check App user_api_scopes: %O", error);
  } finally {
    clearTimeout(timer);
  }
}
