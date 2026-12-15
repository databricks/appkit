import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";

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

/** What a stand-in key stands for: the real key, and the tool placed under it. */
interface StandIn {
  key: string;
  pluginName: string;
  localName: string;
}

const standIns = new AsyncLocalStorage<{
  keys: Map<string, StandIn>;
  tag: string;
}>();

/**
 * Run `fn` so the shared toolkit builders keep every tool rather than refuse a
 * key: a tool whose key another tool already holds, or that is `"__proto__"`,
 * goes in under a free stand-in key. Returns `fn`'s result and `keyOf`, which
 * maps a record key to the key it stands for, but only for the tool that was
 * placed there: a provider composing several records may put another tool under
 * the same string as its real key. mcp() builds this way because it
 * decides which tools it serves from the entries the provider returns, so a
 * clash with a tool it won't serve must not fail.
 */
export function keepEveryToolkitTool<T>(fn: () => T): {
  result: T;
  keyOf: (recordKey: string, entry: ToolkitEntry) => string;
} {
  const keys = new Map<string, StandIn>();
  const result = standIns.run({ keys, tag: randomUUID() }, fn);
  return {
    result,
    // A tool is identified by plugin and local name (what dispatch uses), which survives copies.
    keyOf: (recordKey, entry) => {
      const placed = keys.get(recordKey);
      return placed?.pluginName === entry.pluginName &&
        placed.localName === entry.localName
        ? placed.key
        : recordKey;
    },
  };
}

/** The record key for `localName`'s entry under `key`: `key`, a stand-in (see {@link keepEveryToolkitTool}), or a throw. */
export function placeToolkitKey(
  out: Record<string, ToolkitEntry>,
  pluginName: string,
  localName: string,
  key: string,
): string {
  const scope = standIns.getStore();
  if (!scope) {
    assertToolkitKey(out, pluginName, localName, key);
    return key;
  }
  if (key !== "__proto__" && !Object.hasOwn(out, key)) return key;
  // Any free key will do: the map records what it stands for, so no key is ever parsed. The random
  // tag keeps a real key from another build (a provider composing several records) from matching it.
  const { keys, tag } = scope;
  let standIn = `${key}#${localName}#${tag}`;
  while (Object.hasOwn(out, standIn) || keys.has(standIn)) standIn += "#";
  keys.set(standIn, { key, pluginName, localName });
  return standIn;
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
