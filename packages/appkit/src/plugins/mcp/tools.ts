import type { StandardSchemaWithJSON } from "@modelcontextprotocol/server";
import type { Request } from "express";
import type { ToolAnnotations, ToolProvider } from "shared";

import {
  getWorkspaceClient,
  normalizeIdentityError,
  runOutsideCallerScope,
} from "../../context/execution-context";
import { createRequestScope } from "../../context/request-scope";
import { keepEveryToolkitTool } from "../../core/agent/build-toolkit";
import { createPluginsProxy } from "../../core/agent/plugins-map";
import {
  type CallToolResult,
  createToolPlugins,
  hasQueries,
  isObjectSchema,
  isReadOnly,
  legacyNotReadOnly,
  pluginScopes,
  runToolkitTool,
  servedOutput,
  toCallToolResult,
  type ToolPluginsCaller,
} from "../../core/agent/tool-plugins";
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
import { createLogger } from "../../logging/logger";

const logger = createLogger("mcp");
const lakebaseReason =
  "Lakebase tools run as the App: no workspace test yet confirms that an Apps-forwarded user token can mint a Lakebase credential (AppKit doesn't map the postgres scope).";
type Identity = "user" | "app";
// The identity a toolkit() call chose, kept on the entry it returns so a copy of that entry keeps it.
const identityKey = Symbol("mcp.runAs");
type ServedEntry = ToolkitEntry & { [identityKey]?: Identity };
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
  /** Set by `endpoint()`: the tool is also served at `POST /api/mcp/<name>`. */
  route?: boolean;
  run(
    req: Request,
    args: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<CallToolResult>;
  /**
   * One call in the tool's identity, handing `respond` its result or its argument rejection inside
   * that identity's scope (so the response is serialized there, as over MCP); errors reject.
   */
  call(
    req: Request,
    args: Record<string, unknown>,
    signal: AbortSignal,
    respond: (outcome: { result: unknown; inputError?: string }) => void,
  ): Promise<void>;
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

function checkIdentity(label: string, runAs: unknown): Identity | undefined {
  if (runAs === undefined || runAs === "user" || runAs === "app") return runAs;
  throw new Error(
    `${label}: runAs must be "user" or "app" (got ${JSON.stringify(runAs)})`,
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
    if (fn?.route) {
      if (!/^(?!\.\.?$)[\w.~-]+$/.test(name))
        throw new Error(
          `MCP tool "${name}": an endpoint() tool is served at /api/mcp/<name>, so its name may use only letters, digits, "_", ".", "~" and "-"`,
        );
      // The route answers with the raw result: there is no output check or text to apply.
      if (fn.outputSchema || fn.text)
        throw new Error(
          `MCP tool "${name}": an endpoint() tool can't declare output or text; use tool() for those`,
        );
    }
    const output = servedOutput(
      definition.outputSchema as Record<string, unknown> | undefined,
    );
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
    // The raw call and its identity scope, shared by `run` (MCP) and `call` (REST route).
    const invoke = async (
      req: Request,
      args: Record<string, unknown>,
      signal: AbortSignal,
    ): Promise<unknown> => {
      if (toolkit)
        return runToolkitTool(
          context,
          req,
          provider as ToolProvider,
          entry.pluginName,
          entry.localName,
          runAs,
          args,
          signal,
        );
      const host = {
        plugins: (caller: ToolPluginsCaller) =>
          createToolPlugins(context, req, signal, caller),
      };
      return entry.execute(args, host);
    };
    const inScope = <T>(req: Request, fn: () => T): T =>
      runAs === "app"
        ? runOutsideCallerScope(fn)
        : toolkit
          ? context.runToolInScope(req, entry.pluginName, fn)
          : createRequestScope(req).run(fn);
    tools.push({
      name,
      description: definition.description ?? name,
      parameters,
      annotations: mapAnnotations(annotations),
      runAs,
      scopes,
      outputSchema: output?.schema,
      view: fn?.view,
      visibility: fn?.visibility,
      route: fn?.route,
      async call(req, args, signal, respond) {
        return inScope(req, async () => {
          let outcome;
          try {
            outcome = await captureToolInputError(() =>
              invoke(req, args, signal),
            );
          } catch (error) {
            throw normalizeIdentityError(error);
          }
          respond(outcome);
        });
      },
      run(req, args, signal) {
        const options = {
          name,
          scopes,
          output,
          text: fn?.text?.bind(fn),
          req,
          logger,
        };
        try {
          return inScope(req, () =>
            toCallToolResult(() => invoke(req, args, signal), options),
          );
        } catch (error) {
          return toCallToolResult(async () => {
            throw error;
          }, options);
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
  try {
    const app = await runOutsideCallerScope(() =>
      getWorkspaceClient().apps.getApp({ name }),
    );
    const missing = scopes.filter(
      (scope) => !app.effectiveUserApiScopes?.includes(scope),
    );
    if (missing.length)
      logger.warn("App is missing user_api_scopes: %s", missing.join(", "));
  } catch (error) {
    logger.warn("Could not check App user_api_scopes: %O", error);
  }
}
