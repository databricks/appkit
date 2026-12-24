import type { ConnectorName } from "shared";
import type { z } from "zod";

import { ConnectorError, sanitized, type ConnectorToolResult } from "./managed";
import { currentViewer } from "./managed-viewer";

type Access = "read" | "write";
type Schemas = Record<string, z.ZodType<object>>;
export type ToolNames<A, Mode extends Access> = {
  [K in keyof A]: A[K] extends Mode ? K : never;
}[keyof A] &
  string;

export type ToolCatalog<
  S extends Schemas,
  A extends Record<keyof S, Access>,
> = {
  toolSchemas: S;
  toolAccess: A;
};

/** Bind a reviewed snapshot to one service. The server remains the authority on tool availability. */
export function catalogTools<
  S extends Schemas,
  A extends Record<keyof S, Access>,
>(
  provider: ConnectorName,
  { toolSchemas, toolAccess }: ToolCatalog<S, A>,
  writes: readonly string[],
) {
  const allowed = new Set(writes);
  for (const name of allowed) {
    if (
      !Object.hasOwn(toolSchemas, name) ||
      !Object.hasOwn(toolAccess, name) ||
      toolAccess[name] !== "write"
    )
      throw new Error("Expected a known write tool in serverWrites");
  }

  function invoke(
    mode: Access,
    name: string,
    input: unknown,
  ): Promise<ConnectorToolResult> {
    return sanitized(async () => {
      if (
        typeof name !== "string" ||
        !Object.hasOwn(toolSchemas, name) ||
        !Object.hasOwn(toolAccess, name) ||
        toolAccess[name] !== mode ||
        (mode === "write" && !allowed.has(name))
      )
        throw new ConnectorError("denied");
      const parsed = toolSchemas[name].safeParse(input);
      if (!parsed.success) throw new ConnectorError("invalid_input");
      const viewer = await currentViewer(null);
      return viewer.mcp(provider).execute(name, parsed.data, mode);
    });
  }

  return {
    readTool: <Name extends ToolNames<A, "read"> & keyof S>(
      name: Name,
      args: z.input<S[NoInfer<Name>]>,
    ) => invoke("read", name, args),
    writeTool: <Name extends ToolNames<A, "write"> & keyof S>(
      name: Name,
      args: z.input<S[NoInfer<Name>]>,
    ) => invoke("write", name, args),
  };
}
