import { AsyncLocalStorage } from "node:async_hooks";

import type { ScopedPluginMap, ToolAnnotations } from "shared";
import type { z } from "zod";

import {
  getCallerContext,
  inDevNoTokenFallback,
} from "../../../context/execution-context";
import { createScopeMembrane } from "../../../context/scoped-api";
import { ServiceContext } from "../../../context/service-context";
import type { SdkPluginFactory } from "../../../plugins/database/operations";
import type { WorkspaceClient } from "../../../workspace-client";
import { createPluginsProxy } from "../plugins-map";
import type { FunctionTool } from "./function-tool";
import { toToolJSONSchema } from "./json-schema";
import { toolInputError } from "./tool-input-error";

/** The SDK plugin APIs available to a tool; cast custom plugin APIs from unknown. */
export type ToolPlugins = ScopedPluginMap<ReturnType<SdkPluginFactory>[]> &
  Readonly<Record<string, unknown>>;

/** Second argument of a {@link ToolConfig.execute}. */
export interface ToolContext {
  /**
   * `WorkspaceClient` of the identity the tool runs as: the caller inside a
   * caller scope (an `mcp()` tool with the default `runAs: "user"`, or an
   * on-behalf-of-user agent), otherwise the App's service principal.
   */
  readonly client: WorkspaceClient;
  /**
   * Registered plugins' public APIs (`appkit.<name>`), called in the identity
   * `client` belongs to, as through `appkit.asUser(req)`. A plugin that chooses
   * its own identity keeps it: analytics runs a `.sql` query as the App. An
   * unregistered name throws; a custom plugin's API is `unknown`, so cast it.
   */
  readonly plugins: ToolPlugins;
}

/** Result type of a tool: the inferred `output` schema, or `unknown` without one. */
type ToolResult<O> = O extends z.ZodObject ? z.infer<O> : unknown;

export interface ToolConfig<
  S extends z.ZodType,
  O extends z.ZodObject | undefined = undefined,
> {
  /**
   * Optional. When the tool is placed in a keyed record (the standard
   * `tools: { my_tool: tool({...}) }` form, or the function form
   * `tools(plugins) => ({ my_tool: tool({...}) })`), the agents plugin
   * overrides the tool's LLM-visible name with the record key. Set
   * `name` explicitly only if you're constructing a `FunctionTool`
   * outside any keyed-record context — otherwise the record key wins.
   */
  name?: string;
  /**
   * What the tool does, what it expects, and when the LLM should call it.
   * The model reads this verbatim when deciding whether to invoke the tool,
   * so write it for an LLM, not for a human reader of your code: spell out
   * the inputs, the return shape, and any pre-conditions or side effects.
   *
   * Required. Earlier versions silently fell back to the tool's name when
   * omitted, which surfaced cryptic identifiers like `"get_weather"` as the
   * description — the model then had no signal about expected use and
   * either skipped the tool or called it speculatively. Making this
   * mandatory at the type level forces a real description at authoring
   * time instead of debugging a confused agent later.
   */
  description: string;
  schema: S;
  /**
   * Behavioural hints forwarded to the resolved tool definition. Prefer
   * `effect` (`"read" | "write" | "update" | "destructive"`) — any mutating
   * value forces the agents-plugin approval gate before `execute()` runs
   * and the client's approval card will colour itself accordingly. Legacy
   * `destructive: true` still gates. Dropped silently before the fix that
   * added this field.
   */
  annotations?: ToolAnnotations;
  /**
   * Honoured by mcp() only; agents use their own identity. A tool that declares
   * `"user"` never gets the App's client from `ctx.client`: read without a caller
   * in scope (e.g. in an agent that isn't on-behalf-of-user), it throws. Only a
   * development request without a forwarded token runs it as the App, as elsewhere.
   */
  runAs?: "user" | "app";
  /** User API scopes required when served by mcp(); ignored by agents. */
  scopes?: string[];
  /**
   * Honoured by mcp() only. Declares the result shape: it is published as the
   * tool's `outputSchema`, and `execute` and `text` are typed with it. mcp()
   * checks every result against it, and a mismatch is a tool error.
   */
  output?: O;
  /**
   * Honoured by mcp() only. Text content for a result, in place of its JSON,
   * so text-only hosts still get a readable answer.
   */
  text?: (result: ToolResult<O>) => string;
  /**
   * Honoured by mcp() only. Name of a `client/mcp/views/<name>.tsx` MCP App
   * that renders this tool's result.
   */
  view?: string;
  /**
   * Honoured by mcp() only. `"app"` asks MCP Apps hosts to hide the tool from
   * the model so views call it. This is a hint, not access control: any MCP
   * client can still call the tool.
   */
  visibility?: "app";
  /**
   * Returning a non-string value is fine: the agent runtime serializes
   * the result via `normalizeToolResult` before handing it to the LLM
   * (strings pass through; `null` becomes `"null"`; everything else gets
   * `JSON.stringify`'d; `undefined` becomes `""`). Return whatever shape
   * is most natural for your tool — typically an object — and let the
   * runtime handle the wire format. Use `ctx.client` for Databricks calls as
   * the identity the tool runs as; `ctx.plugins` provides plugin APIs under the same identity.
   */
  execute: (
    args: z.infer<S>,
    ctx: ToolContext,
  ) => ToolResult<O> | Promise<ToolResult<O>>;
}

/**
 * Factory for defining function tools with Zod schemas.
 *
 * - Generates JSON Schema (for the LLM) from the Zod schema via `z.toJSONSchema()`.
 * - Infers the `execute` argument type from the schema.
 * - Validates tool call arguments at runtime. On validation failure, returns
 *   a formatted error string to the LLM instead of throwing, so the model
 *   can self-correct on its next turn.
 */
export function tool<
  S extends z.ZodType,
  O extends z.ZodObject | undefined = undefined,
>(config: ToolConfig<S, O>): FunctionTool {
  const parameters = toToolJSONSchema(config.schema);

  // `name` is only used for the zod-validation error message and the
  // FunctionTool's `name` field; the agents plugin overrides the latter
  // with the record key (`tools: { my_tool: ... }` -> "my_tool") at
  // index-build time. Fall back to a generic label so errors are still
  // legible when `name` is omitted.
  const labelForErrors = config.name ?? "tool";

  return {
    type: "function",
    ...(config.name !== undefined ? { name: config.name } : {}),
    description: config.description,
    parameters,
    ...(config.annotations ? { annotations: config.annotations } : {}),
    ...(config.runAs !== undefined ? { runAs: config.runAs } : {}),
    ...(config.scopes !== undefined ? { scopes: config.scopes } : {}),
    ...(config.output ? { outputSchema: toToolJSONSchema(config.output) } : {}),
    ...(config.text
      ? { text: config.text as (result: unknown) => string }
      : {}),
    ...(config.view !== undefined ? { view: config.view } : {}),
    ...(config.visibility !== undefined
      ? { visibility: config.visibility }
      : {}),
    execute: async (args: Record<string, unknown>, host) => {
      const parsed = config.schema.safeParse(args);
      if (!parsed.success) {
        return toolInputError(formatZodError(parsed.error, labelForErrors));
      }
      // The caller is captured now, so a `client` read later (in a callback another
      // request fires) can't pick up that request's identity. The service client
      // stays lazy, so a tool that never reads `client` runs outside AppKit.
      const caller = getCallerContext();
      const scope = { run: AsyncLocalStorage.snapshot() };
      // Only createRequestScope's development fallback for a tokenless request runs a user tool as the App.
      const asApp =
        !caller && config.runAs === "user" && !inDevNoTokenFallback();
      const requireCaller = () => {
        if (asApp)
          throw new Error(
            `Tool "${labelForErrors}" declares runAs: "user", but no caller is in scope; it won't run as the App.`,
          );
      };
      let plugins: ToolPlugins | undefined;
      return config.execute(parsed.data as z.infer<S>, {
        get client() {
          requireCaller();
          return (caller ?? ServiceContext.get()).client;
        },
        get plugins() {
          requireCaller();
          if (plugins) return plugins;
          const scoped = createScopeMembrane(scope);
          const api = host?.plugins ?? {};
          const entries: Record<string, unknown> = Object.create(null);
          for (const name of Object.keys(api)) {
            Object.defineProperty(entries, name, {
              enumerable: true,
              get: () => scoped(scope.run(() => api[name])),
            });
          }
          plugins = createPluginsProxy<ToolPlugins>(
            entries,
            `Tool "${labelForErrors}": ctx.plugins`,
          );
          return plugins;
        },
      });
    },
  };
}

/**
 * Formats a Zod validation error into an LLM-friendly string.
 *
 * Example: `Invalid arguments for get_weather: city: Invalid input: expected string, received undefined`
 */
export function formatZodError(error: z.ZodError, toolName: string): string {
  const parts = error.issues.map((issue) => {
    const field = issue.path.length > 0 ? issue.path.join(".") : "(root)";
    return `${field}: ${issue.message}`;
  });
  return `Invalid arguments for ${toolName}: ${parts.join("; ")}`;
}
