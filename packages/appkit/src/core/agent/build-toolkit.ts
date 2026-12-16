import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";

import type { AgentToolDefinition } from "shared";

import { createLogger } from "../../logging/logger";
import { applyToolkitOptions } from "./toolkit-options";
import type { ToolRegistry } from "./tools/define-tool";
import { toToolJSONSchema } from "./tools/json-schema";
import type { ToolkitEntry, ToolkitOptions } from "./types";

const logger = createLogger("agents:toolkit");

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
    if (slot === null) continue;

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

    out[slot] = markStandIn(
      {
        __toolkitRef: true,
        pluginName,
        localName,
        def,
        annotations: entry.annotations,
        autoInheritable: entry.autoInheritable,
      },
      slot,
      key,
    );
  }

  return out;
}

// The active keepEveryToolkitTool scope: its random tag, and how many stand-ins it has placed.
const keepAll = new AsyncLocalStorage<{ tag: string; placed: number }>();
// On an entry placed under a stand-in key: that key and the real key it stands for. Carried by the
// entry (spreads and copies keep it), so no other entry under the same string can be taken for it.
const standIn = Symbol("toolkit.standIn");
type Marked = ToolkitEntry & { [standIn]?: { recordKey: string; key: string } };

/**
 * Run `fn` so the shared toolkit builders keep every tool rather than refuse a
 * key: a tool whose key another tool already holds, or that is `"__proto__"`,
 * goes in under a free stand-in key. Returns `fn`'s result and `keyOf`, which
 * maps a record key to the key it stands for, for the entry the builder placed
 * there only: a provider composing several records may put another entry under
 * the same string as its real key. mcp() builds this way because it decides
 * which tools it serves from the entries the provider returns, so a clash with
 * a tool it won't serve must not fail.
 */
export function keepEveryToolkitTool<T>(fn: () => T): {
  result: T;
  keyOf: (recordKey: string, entry: ToolkitEntry) => string;
} {
  return {
    result: keepAll.run({ tag: randomUUID(), placed: 0 }, fn),
    keyOf: (recordKey, entry) => {
      const placed = (entry as Marked)[standIn];
      return placed?.recordKey === recordKey ? placed.key : recordKey;
    },
  };
}

/**
 * The record key for `localName`'s entry under `key`: `key`, a stand-in (see
 * {@link keepEveryToolkitTool}), or `null` meaning "skip this tool" (only
 * outside a scope, where the entry can't be placed at all).
 */
export function placeToolkitKey(
  out: Record<string, ToolkitEntry>,
  pluginName: string,
  localName: string,
  key: string,
): string | null {
  const scope = keepAll.getStore();
  if (scope === undefined) {
    // Outside mcp() the old behaviour is last-wins: warn and let the later
    // entry overwrite, so agents that load today keep loading.
    if (key === "__proto__") {
      logger.warn(
        `Toolkit "${pluginName}": tool "${localName}" can't be named "__proto__"; it is skipped. Give it another name in 'rename'.`,
      );
      return null;
    }
    if (Object.hasOwn(out, key)) {
      logger.warn(
        `Toolkit "${pluginName}": tools "${out[key].localName}" and "${localName}" both map to "${key}"; "${localName}" wins. Give them different names in 'rename'.`,
      );
    }
    return key;
  }
  if (key !== "__proto__" && !Object.hasOwn(out, key)) return key;
  // Unique per placement in this resolution (the counter), so a later build can't reuse an earlier
  // build's stand-in, and unlike any real key another build produced (the random tag). The mark on
  // the entry decides what the key stands for.
  return `${key}#${localName}#${scope.tag}#${scope.placed++}`;
}

/** `entry`, marked with the real key when {@link placeToolkitKey} gave it a stand-in `recordKey`. */
export function markStandIn(
  entry: ToolkitEntry,
  recordKey: string,
  key: string,
): ToolkitEntry {
  if (recordKey !== key) (entry as Marked)[standIn] = { recordKey, key };
  return entry;
}
