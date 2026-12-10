import {
  fromJsonSchema,
  type StandardSchemaWithJSON,
} from "@modelcontextprotocol/server";
import type { Request } from "express";
import { SCOPE_BY_TYPE, type ToolAnnotations, type ToolProvider } from "shared";

import {
  getWorkspaceClient,
  runOutsideCallerScope,
} from "../../context/execution-context";
import { createRequestScope } from "../../context/request-scope";
import { getPluginResourceTypes } from "../../context/resource-capabilities";
import { createPluginsProxy } from "../../core/agent/plugins-map";
import { getRequiredScopes } from "../../core/agent/scope-error";
import { resolveToolkitFromProvider } from "../../core/agent/toolkit-resolver";
import { isFunctionTool } from "../../core/agent/tools/function-tool";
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

export function mapAnnotations(annotations?: ToolAnnotations) {
  const mapped: {
    readOnlyHint?: boolean;
    destructiveHint?: boolean;
    idempotentHint?: boolean;
  } = {};
  if (annotations?.effect) {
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
    provider.constructor as {
      manifest?: {
        scopes?: string[];
        resources?: {
          required?: { type: string }[];
          optional?: { type: string }[];
        };
      };
    }
  ).manifest;
  const types = [
    ...getPluginResourceTypes(provider),
    ...(manifest?.resources?.required ?? []).map((r) => r.type),
    ...(manifest?.resources?.optional ?? []).map((r) => r.type),
  ];
  const resourceScopes = types.flatMap((type) =>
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

// A typo such as `runAs: App` must not silently run as the service principal.
function checkRunAs(runAs: unknown, owner: string): Identity | undefined {
  if (runAs === undefined || runAs === "user" || runAs === "app") return runAs;
  throw new Error(
    `${owner} has runAs ${JSON.stringify(runAs)}; expected "user" or "app".`,
  );
}

function toolkitIdentity(name: string, requested?: Identity): Identity {
  checkRunAs(requested, `MCP toolkit "${name}"`);
  // Stopgap: remove after a workspace test confirms Apps-forwarded user tokens can mint Lakebase credentials.
  if (name === "lakebase") {
    if (requested === "user") throw new Error(lakebaseReason);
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
  const identities = new WeakMap<ToolkitEntry, Identity>();
  const map: Record<string, PluginToolkitProvider> = {};
  for (const [name, provider] of providers) {
    map[name] = {
      toolkit: (options = {}) => {
        const { runAs, ...rest } = options;
        const identity = toolkitIdentity(name, runAs);
        const entries = resolveToolkitFromProvider(name, provider, rest);
        for (const [key, entry] of Object.entries(entries)) {
          // Only a real list of names may publish write tools; `only: null` or a string must not.
          if (
            !Array.isArray(rest.only) &&
            (entry.annotations ?? entry.def.annotations)?.effect !== "read"
          )
            delete entries[key];
          else identities.set(entry, identity);
        }
        return entries;
      },
      // A query's identity comes from its file (.obo.sql = caller), so runAs does not apply.
      ...(hasQueries(provider)
        ? {
            queries: (options: QueryToolsOptions = {}) => {
              const entries = provider.queries(options);
              for (const entry of Object.values(entries))
                identities.set(
                  entry,
                  (entry.annotations ?? entry.def.annotations)
                    ?.requiresUserContext
                    ? "user"
                    : "app",
                );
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
      ? (identities.get(entry) ?? toolkitIdentity(entry.pluginName))
      : (checkRunAs(entry.runAs, `MCP tool "${name}"`) ?? "user");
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
      parameters: (definition.parameters ?? {
        type: "object",
        properties: {},
      }) as Record<string, unknown>,
      annotations: mapAnnotations(annotations),
      runAs,
      scopes,
      outputSchema,
      view: fn?.view,
      visibility: fn?.visibility,
      async run(req, args, signal) {
        try {
          let result: unknown;
          if (toolkit) {
            result =
              runAs === "user"
                ? await context.executeTool(
                    req,
                    entry.pluginName,
                    entry.localName,
                    args,
                    signal,
                  )
                : await runOutsideCallerScope(() =>
                    (provider as ToolProvider).executeAgentTool(
                      entry.localName,
                      args,
                      AbortSignal.any([signal, AbortSignal.timeout(300_000)]),
                    ),
                  );
          } else {
            result = await (runAs === "user"
              ? createRequestScope(req).run(() => entry.execute(args))
              : runOutsideCallerScope(() => entry.execute(args)));
          }
          if (outputSchema) {
            // A string from a tool with an output schema is an error message: tool() and query tools return argument errors that way.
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
          const missing = getRequiredScopes(error);
          const text =
            error instanceof AuthenticationError
              ? `Tool "${name}" requires a user token. Declare user_api_scopes: ${scopes.join(", ") || "(none specified)"}.`
              : missing !== undefined
                ? `Tool "${name}" requires user_api_scopes: ${missing}.`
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
