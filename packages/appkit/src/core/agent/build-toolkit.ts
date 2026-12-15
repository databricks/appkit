import { AsyncLocalStorage } from "node:async_hooks";

import type { AgentToolDefinition } from "shared";

import { applyToolkitOptions } from "./toolkit-options";
import type { ToolRegistry } from "./tools/define-tool";
import { toToolJSONSchema } from "./tools/json-schema";
import type { ToolkitEntry, ToolkitOptions } from "./types";

/**
 * Converts a plugin's internal `ToolRegistry` into a keyed record of
 * `ToolkitEntry` markers suitable for spreading into an `AgentDefinition.tools`
 * record.
 *
 * The `opts` record controls shape and filtering:
 * - `prefix` — overrides the default `${pluginName}.` prefix; `""` drops it.
 * - `only` — allowlist of local tool names to include (post-prefix).
 * - `except` — denylist of local names.
 * - `rename` — per-tool key remapping (applied after prefix/filter).
 *
 * Each entry carries `pluginName` + `localName` so the agents plugin can
 * dispatch back through `PluginContext.executeTool` for OBO + telemetry.
 */
export function buildToolkitEntries(
  pluginName: string,
  registry: ToolRegistry,
  opts: ToolkitOptions = {},
): Record<string, ToolkitEntry> {
  const out: Record<string, ToolkitEntry> = {};

  for (const [localName, entry] of Object.entries(registry)) {
    const key = applyToolkitOptions(localName, pluginName, opts);
    if (key === null) continue;
    const slot = placeToolkitKey(out, pluginName, localName, key);

    const parameters = toToolJSONSchema(
      entry.schema,
    ) as unknown as AgentToolDefinition["parameters"];

    const def: AgentToolDefinition = {
      name: key,
      description: entry.description,
      parameters,
    };
    if (entry.annotations) {
      def.annotations = entry.annotations;
    }
    if (entry.outputSchema) {
      def.outputSchema =
        entry.outputSchema as AgentToolDefinition["outputSchema"];
    }

    out[slot] = {
      __toolkitRef: true,
      pluginName,
      localName,
      def,
      annotations: entry.annotations,
      autoInheritable: entry.autoInheritable,
    };
  }

  return out;
}

const keepAll = new AsyncLocalStorage<true>();
// Joins a tool's real key and its local name in a stand-in record key; never part of a tool name.
const STAND_IN = "\u0000";

/**
 * Run `fn` so the shared toolkit builders keep every tool rather than refuse a
 * key: a tool whose key another tool already holds, or that is `"__proto__"`,
 * goes in under a stand-in key that {@link toolkitKeyOf} maps back. mcp()
 * builds this way because it decides which tools it serves from the entries
 * the provider returns, so a clash with a tool it won't serve must not fail.
 */
export function keepEveryToolkitTool<T>(fn: () => T): T {
  return keepAll.run(true, fn);
}

/** The key a toolkit record key stands for: itself, or the real key behind a {@link keepEveryToolkitTool} stand-in. */
export function toolkitKeyOf(recordKey: string): string {
  const at = recordKey.indexOf(STAND_IN);
  return at === -1 ? recordKey : recordKey.slice(0, at);
}

/** The record key for `localName`'s entry under `key`: `key`, a stand-in (see {@link keepEveryToolkitTool}), or a throw. */
export function placeToolkitKey(
  out: Record<string, ToolkitEntry>,
  pluginName: string,
  localName: string,
  key: string,
): string {
  if (keepAll.getStore())
    return key === "__proto__" || Object.hasOwn(out, key)
      ? `${key}${STAND_IN}${localName}`
      : key;
  assertToolkitKey(out, pluginName, localName, key);
  return key;
}

/**
 * Throws when `key` can't hold `localName`'s entry in `out`: another tool
 * already maps to it (via `rename`), or it is `__proto__`, which an
 * assignment would turn into the record's prototype and drop the tool.
 */
function assertToolkitKey(
  out: Record<string, ToolkitEntry>,
  pluginName: string,
  localName: string,
  key: string,
): void {
  if (key === "__proto__")
    throw new Error(
      `Toolkit "${pluginName}": tool "${localName}" can't be named "__proto__". Give it another name in 'rename'.`,
    );
  if (Object.hasOwn(out, key))
    throw new Error(
      `Toolkit "${pluginName}": tools "${out[key].localName}" and "${localName}" both map to "${key}". Give them different names in 'rename'.`,
    );
}
