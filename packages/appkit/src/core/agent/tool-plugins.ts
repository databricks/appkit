import {
  fromJsonSchema,
  type StandardSchemaWithJSON,
} from "@modelcontextprotocol/server";
import type { Request } from "express";
import {
  SCOPE_BY_TYPE,
  type SQLBooleanMarker,
  type SQLNumberMarker,
  type ToolProvider,
  userApiScopeSchema,
} from "shared";
import type { z } from "zod";

import { runOutsideCallerScope } from "../../context/execution-context";
import { getPluginResourceTypes } from "../../context/resource-capabilities";
import { AuthenticationError } from "../../errors";
import { createLogger } from "../../logging/logger";
import { requiresApproval } from "../../plugins/agents/approval";
import type { analyticsQueryToolSchema } from "../../plugins/analytics/analytics";
import type { lakebaseQueryToolSchema } from "../../plugins/lakebase/lakebase";
import type { PluginContext } from "../plugin-context";
import { createPluginsProxy } from "./plugins-map";
import { getRequiredScopes } from "./scope-error";
import { resolveToolkitFromProvider } from "./toolkit-resolver";
import { captureToolInputError } from "./tools/tool-input-error";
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
  /** Whether the calling tool is itself a write tool, so it may call write tools. */
  writes: boolean;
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

/** A tool's result schema as MCP serves it, which may wrap the result. */
export interface ServedOutput {
  schema: StandardSchemaWithJSON;
  /** MCP structured content must be an object, so any other result is served as `{ result }`. */
  wrapped: boolean;
}

export function servedOutput(
  json: Record<string, unknown> | undefined,
): ServedOutput | undefined {
  if (!json) return undefined;
  const wrapped = json.type !== "object";
  return {
    schema: fromJsonSchema(
      wrapped
        ? {
            type: "object",
            properties: { result: json },
            required: ["result"],
          }
        : json,
    ),
    wrapped,
  };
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
): Promise<unknown> {
  return runAs === "user"
    ? context.executeTool(req, pluginName, localName, args, signal)
    : runOutsideCallerScope(() =>
        provider.executeAgentTool(
          localName,
          args,
          AbortSignal.any([signal, AbortSignal.timeout(300_000)]),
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
  },
): Promise<CallToolResult> {
  const { name, scopes, output, text, req, logger } = options;
  try {
    // A tool that rejects its arguments still returns text (agents show it to the model);
    // it reports the failure explicitly, so over MCP it becomes isError.
    const { result, inputError } = await captureToolInputError(run);
    if (inputError !== undefined)
      return {
        isError: true,
        content: [{ type: "text", text: inputError }],
      };
    const structured = output?.wrapped ? { result } : result;
    if (output) {
      // A string cannot be the structured output, so it is the tool's own error message.
      if (typeof result === "string")
        return {
          isError: true,
          content: [{ type: "text", text: result }],
        };
      const checked = await output.schema["~standard"].validate(structured);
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
    return {
      content: [
        {
          type: "text",
          text: text
            ? text(result)
            : typeof result === "string"
              ? result
              : (JSON.stringify(result) ?? ""),
        },
      ],
      ...(output
        ? { structuredContent: structured as Record<string, unknown> }
        : {}),
    };
  } catch (error) {
    logger.error('Tool "%s" failed: %O', name, error);
    const missing = missingScopes(error, scopes);
    const message =
      error instanceof AuthenticationError
        ? req.header("x-forwarded-access-token")
          ? `Tool "${name}" received a user token without a user ID (x-forwarded-user).`
          : `Tool "${name}" requires a user token. Declare user_api_scopes: ${scopes.join(", ") || "(none specified)"}.`
        : missing.length
          ? `Tool "${name}" requires user_api_scopes: ${missing.join(", ")}.`
          : `Tool "${name}" failed.`;
    return { isError: true, content: [{ type: "text", text: message }] };
  }
}

/**
 * Build `ctx.plugins` for one call of a tool: every registered plugin's toolkit
 * tools (`toolkit()`, else `getAgentTools()`, plus named queries), each
 * returning what `tools/call` returns for it, run as the calling tool.
 */
export function createToolPlugins(
  context: PluginContext,
  req: Request,
  signal: AbortSignal,
  caller: ToolPluginsCaller,
): ToolPlugins {
  const label = `Tool "${caller.label}": ctx.plugins`;
  const plugins: Record<string, unknown> = Object.create(null);
  for (const { name, provider } of context.getToolProviders()) {
    let methods: Record<string, ToolMethod> | undefined;
    Object.defineProperty(plugins, name, {
      enumerable: true,
      get: () => {
        methods ??= pluginMethods(name, provider);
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
    const entries = [
      ...Object.values(resolveToolkitFromProvider(pluginName, provider)),
      ...(hasQueries(provider) ? Object.values(provider.queries()) : []),
    ];
    const methods: Record<string, ToolMethod> = Object.create(null);
    for (const entry of entries)
      methods[entry.localName] = (args) =>
        call(pluginName, provider, entry, args);
    return new Proxy(methods, {
      get(target, prop) {
        if (typeof prop !== "string" || Object.hasOwn(target, prop))
          return Reflect.get(target, prop);
        // Probes from runtime tooling (await, JSON, inspection) are not tool lookups.
        if (
          ["then", "toJSON", "constructor", "toString", "valueOf"].includes(
            prop,
          )
        )
          return undefined;
        throw new Error(
          `${label}.${pluginName} has no tool "${prop}". Tools: ${Object.keys(target).join(", ") || "(none)"}.`,
        );
      },
    });
  }

  function call(
    pluginName: string,
    provider: ToolProvider,
    entry: ToolkitEntry,
    args: unknown,
  ): Promise<CallToolResult> {
    const localName = entry.localName;
    if (
      requiresApproval(entry.annotations ?? entry.def.annotations) &&
      !caller.writes
    )
      throw new Error(
        `Tool "${caller.label}" can't call ctx.plugins.${pluginName}["${localName}"]: that tool writes and "${caller.label}" is not a write tool. Mark "${caller.label}" effect: "write" to call it.`,
      );
    return caller.run(() =>
      toCallToolResult(
        () =>
          runToolkitTool(
            context,
            req,
            provider,
            pluginName,
            localName,
            caller.runAs,
            args,
            signal,
          ),
        {
          name: `${pluginName}.${localName}`,
          scopes: caller.runAs === "app" ? [] : pluginScopes(provider),
          output: servedOutput(
            entry.def.outputSchema as Record<string, unknown> | undefined,
          ),
          req,
          logger: toolsLogger,
        },
      ),
    );
  }
}
