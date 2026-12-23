import type { z } from "zod";

import type { FunctionTool } from "./function-tool";
import { type ToolConfig, tool } from "./tool";

export interface ToolEndpointConfig<S extends z.ZodType> extends Omit<
  ToolConfig<S>,
  "output" | "text"
> {
  /** Literal path of the REST route, e.g. `/api/weather`: `POST <path>` with the arguments as its JSON body. */
  path: string;
}

/**
 * One definition served by `mcp()` as a tool and at `POST <path>`, with the same
 * validation, identity and `ctx`. The JSON body is the arguments; a 200 response is
 * the `execute()` result as JSON; invalid arguments get a 400 `{ error }` with the
 * tool's message, and other failures the tool's failure message with the error's
 * HTTP status (e.g. 401 without a user token for `runAs: "user"`). `output` and
 * `text` are not supported: use `tool()` for those.
 */
export function endpoint<S extends z.ZodType>(
  config: ToolEndpointConfig<S>,
): FunctionTool {
  return { ...tool(config), path: config.path };
}
