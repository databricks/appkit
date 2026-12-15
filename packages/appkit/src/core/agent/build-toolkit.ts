import { AsyncLocalStorage } from "node:async_hooks";

import type { AgentToolDefinition, ToolAnnotations } from "shared";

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
    if (key === null || leftOut(entry.annotations)) continue;
    assertToolkitKey(out, pluginName, localName, key);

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

    out[key] = {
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

const toolkitFilter = new AsyncLocalStorage<
  (annotations?: ToolAnnotations) => boolean
>();

/**
 * Run `fn` so the shared toolkit builders leave out every tool `keep` rejects,
 * judged by the annotations its toolkit entry gets. The tool is skipped before
 * its name is checked or its schema converted, so a tool the caller won't serve
 * can't fail the build. mcp() uses it to serve only some of a toolkit's tools.
 */
export function withToolkitFilter<T>(
  keep: (annotations?: ToolAnnotations) => boolean,
  fn: () => T,
): T {
  return toolkitFilter.run(keep, fn);
}

/** True when a {@link withToolkitFilter} filter is active and rejects these annotations. */
export function leftOut(annotations?: ToolAnnotations): boolean {
  return toolkitFilter.getStore()?.(annotations) === false;
}

/**
 * Throws when `key` can't hold `localName`'s entry in `out`: another tool
 * already maps to it (via `rename`), or it is `__proto__`, which an
 * assignment would turn into the record's prototype and drop the tool.
 */
export function assertToolkitKey(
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
