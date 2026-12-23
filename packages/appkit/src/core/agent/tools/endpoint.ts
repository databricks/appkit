import type { z } from "zod";

import type { FunctionTool } from "./function-tool";
import { type ToolConfig, tool } from "./tool";

/** The options of `tool()` but `output` and `text`: the route's body is the raw result. */
export type ToolEndpointConfig<S extends z.ZodType> = Omit<
  ToolConfig<S>,
  "output" | "text"
>;

/**
 * One definition served by `mcp()` as the tool `<name>` and at
 * `POST /api/mcp/<name>`, with the same validation, identity and `ctx`. The JSON
 * body is the arguments; a 200 response is the `execute()` result as JSON;
 * invalid arguments get a 400 `{ error }` with the tool's message, and other
 * failures the tool's failure message with the error's 4xx or 5xx `statusCode`
 * (as AppKit and Databricks SDK errors carry it, e.g. 401 without a user token
 * for `runAs: "user"`), else 500. `output` and `text` are not supported: use
 * `tool()` for those.
 */
export function endpoint<S extends z.ZodType>(
  config: ToolEndpointConfig<S>,
): FunctionTool {
  return { ...tool(config), route: true };
}
