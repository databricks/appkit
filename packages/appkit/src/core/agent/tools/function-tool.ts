import type { AgentToolDefinition, ToolAnnotations } from "shared";

import type { ToolPlugins, ToolPluginsCaller } from "../tool-plugins";

export interface FunctionTool {
  type: "function";
  /**
   * Optional. When this tool is placed in a keyed record
   * (`tools: { my_tool: ... }` or the function form), the agents plugin
   * overrides this with the record key at index-build time. Only set it
   * explicitly when constructing a `FunctionTool` outside any
   * keyed-record context.
   */
  name?: string;
  description?: string | null;
  parameters?: Record<string, unknown> | null;
  strict?: boolean | null;
  /**
   * Behavioural hints that drive the agents plugin's approval gate and the
   * client's approval-card styling. Prefer setting `effect` (one of
   * `"read" | "write" | "update" | "destructive"`) — any mutating value
   * forces HITL approval before `execute()` runs. Legacy `destructive: true`
   * is still honoured. Must be preserved through {@link
   * functionToolToDefinition} so the plugin sees them when building agent
   * tool indexes.
   */
  annotations?: ToolAnnotations;
  /** Honoured by mcp() only; agents use their own identity. */
  runAs?: "user" | "app";
  /** Honoured by mcp() only. */
  scopes?: string[];
  /** Honoured by mcp() only: JSON Schema of the result, sent as `outputSchema`. */
  outputSchema?: Record<string, unknown>;
  /** Honoured by mcp() only: text content for a result, in place of its JSON. */
  text?: (result: unknown) => string;
  /** Honoured by mcp() only: name of a `client/mcp/views/<name>.tsx` MCP App. */
  view?: string;
  /** Honoured by mcp() only: also served at `POST /api/mcp/<name>`; set by `endpoint()`. */
  route?: boolean;
  /**
   * Honoured by mcp() only. `"app"` asks MCP Apps hosts to hide the tool from
   * the model so views call it. This is a hint, not access control: any MCP
   * client can still call the tool.
   */
  visibility?: "app";
  /**
   * Returns any shape; downstream `normalizeToolResult` serializes to a
   * string before handing the value to the LLM.
   * The server running the tool (`mcp()` or the agents plugin) passes `host`,
   * which builds the tool's `ctx.plugins`.
   */
  execute: (
    args: Record<string, unknown>,
    host?: { plugins?: (caller: ToolPluginsCaller) => ToolPlugins },
  ) => unknown | Promise<unknown>;
}

export function isFunctionTool(value: unknown): value is FunctionTool {
  if (typeof value !== "object" || value === null) return false;
  const obj = value as Record<string, unknown>;
  // `name` is intentionally not required: the agents plugin overrides it
  // with the record key (`tools: { my_tool: tool({...}) }` -> "my_tool")
  // so requiring it on the FunctionTool shape rejects perfectly-valid
  // `tool({ description, schema, execute })` calls that omit the name.
  return obj.type === "function" && typeof obj.execute === "function";
}

export function functionToolToDefinition(
  tool: FunctionTool,
): AgentToolDefinition {
  // `name` is guaranteed to be overridden downstream by the record key
  // when the tool is registered through `AgentDefinition.tools`. Falling
  // back to an empty string here keeps the type honest without
  // surfacing a sentinel that could leak into a non-record context.
  const name = tool.name ?? "";
  return {
    name,
    description: tool.description ?? name,
    parameters: (tool.parameters as AgentToolDefinition["parameters"]) ?? {
      type: "object",
      properties: {},
    },
    ...(tool.annotations ? { annotations: tool.annotations } : {}),
  };
}
