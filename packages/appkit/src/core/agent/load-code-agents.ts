import type { Dirent } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { createLogger } from "../../logging/logger";
import { agentDirNames } from "./agent-dirs";
import { isCreatedAgent } from "./create-agent";
import type { AgentDefinition } from "./types";

const logger = createLogger("agents:code-loader");

/** Where code agents live in source (a `tsx` dev run imports the `.ts`). */
export const CODE_AGENTS_SOURCE_DIR = "server/agents";
/** Compiled-output roots probed before source (tsdown emits into `dist`/`build`). */
const CODE_AGENTS_BUILT_ROOTS = ["dist", "build"];
/** Per-agent entry file, mirroring markdown's `agent.md`. */
const ENTRY_BASENAME = "agent";

interface ResolvedCodeAgentsDir {
  dir: string;
  extensions: string[];
}

/**
 * Resolves which directory to scan for code agents. Compiled output wins over
 * source unconditionally, so a bundled server never `import()`s a `.ts` (plain
 * Node can't load one): the matching `dist/agents` / `build/agents` is probed
 * first, with the source `server/agents` `.ts` dir as fallback. `sourceDir`
 * picks another source dir under `server/`; its built dir is the same path
 * under `dist/` or `build/` (`server/mcp/tools` -> `dist/mcp/tools`).
 */
export function resolveCodeAgentsDir(opts: {
  cwd: string;
  exists: (dir: string) => boolean;
  sourceDir?: string;
}): ResolvedCodeAgentsDir {
  const sourceDir = opts.sourceDir ?? CODE_AGENTS_SOURCE_DIR;
  const name = path.relative("server", sourceDir);
  const source: ResolvedCodeAgentsDir = {
    dir: path.resolve(opts.cwd, sourceDir),
    // `.ts` only: the build entry glob is `<dir>/*/agent.ts`, so an `agent.tsx`
    // would load in dev but never be emitted for a prod bundle.
    extensions: [".ts"],
  };
  const built: ResolvedCodeAgentsDir[] = CODE_AGENTS_BUILT_ROOTS.map(
    (root) => ({
      dir: path.resolve(opts.cwd, root, name),
      extensions: [".js", ".mjs"],
    }),
  );

  for (const candidate of [...built, source]) {
    if (opts.exists(candidate.dir)) return candidate;
  }
  return source;
}

/**
 * Imports a code module by its `file://` URL. Returns `null` when the runtime
 * has no TypeScript loader for it (plain `node` on a `.ts`); any other failure
 * throws `Failed to import <label> '<file>': ...`.
 */
export async function importCodeModule(
  file: string,
  label: string,
): Promise<Record<string, unknown> | null> {
  try {
    return (await import(pathToFileURL(file).href)) as Record<string, unknown>;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ERR_UNKNOWN_FILE_EXTENSION") {
      return null;
    }
    throw new Error(
      `Failed to import ${label} '${file}': ${
        err instanceof Error ? err.message : String(err)
      }`,
      { cause: err instanceof Error ? err : undefined },
    );
  }
}

/**
 * The `agent.<ext>` entry file inside an agent folder, or `null` if none —
 * a markdown agent (`agent.md`) or a non-agent asset dir (`skills/`).
 */
async function findEntryFile(
  agentDir: string,
  extensions: string[],
): Promise<string | null> {
  let files: string[];
  try {
    files = await fs.readdir(agentDir);
  } catch (err) {
    // Absent (ENOENT) or a symlink to a file (ENOTDIR) → not an agent folder.
    // Surface anything else (e.g. EACCES) rather than silently dropping it.
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return null;
    throw err;
  }
  for (const ext of extensions) {
    const name = `${ENTRY_BASENAME}${ext}`;
    if (files.includes(name)) return path.join(agentDir, name);
  }
  return null;
}

/**
 * The single created agent a module exports — the default export, else the one
 * branded named export. `undefined` if none (a helper or bundler chunk); throws
 * if the entry file exports more than one (the folder name is the id).
 */
function pickAgentExport(
  mod: Record<string, unknown>,
  filePath: string,
): AgentDefinition | undefined {
  if (isCreatedAgent(mod.default)) return mod.default;

  const named = Object.entries(mod).filter(
    ([key, value]) => key !== "default" && isCreatedAgent(value),
  );
  if (named.length === 0) return undefined;
  if (named.length > 1) {
    throw new Error(
      `Agent file '${filePath}' exports ${named.length} created agents (${named
        .map(([k]) => k)
        .join(", ")}); expected exactly one. ` +
        "Export a single agent per folder (the folder name is its id).",
    );
  }
  return named[0][1] as AgentDefinition;
}

/**
 * Discovers code agents by importing each `<id>/agent.<ext>` under `dir`; the
 * agent's id is its folder name. Folders with no `agent.<ext>` (markdown
 * agents, asset dirs) are skipped. Returns `{}` when `dir` is absent.
 *
 * Imports key on the plain `file://` URL, so `reload()` picks up added/removed
 * folders but not edits to an already-imported one (that needs a restart).
 */
export async function loadCodeAgentsFromDir(
  dir: string,
  opts: { extensions: string[] },
): Promise<Record<string, AgentDefinition>> {
  let entries: Dirent[];
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw err;
  }

  const folders = agentDirNames(entries);

  // Each agent is an independent read + import, so load them concurrently —
  // startup no longer scales linearly with the agent count. Results stay in
  // sorted-folder order (the default-agent fallback registers the first).
  const NO_LOADER = Symbol("no-ts-loader");
  const loaded = await Promise.all(
    folders.map(async (id) => {
      const entryFile = await findEntryFile(
        path.join(dir, id),
        opts.extensions,
      );
      if (!entryFile) return null;

      const mod = await importCodeModule(entryFile, "code agent");
      if (!mod) return NO_LOADER;

      const agent = pickAgentExport(mod, entryFile);
      if (!agent) {
        logger.debug(
          "Skipping %s — no createAgent export (not a code agent).",
          entryFile,
        );
        return null;
      }
      return { id, agent };
    }),
  );

  // No TS loader for these `.ts` modules — warn once and bail rather than crash
  // boot (every folder fails the same way).
  if (loaded.includes(NO_LOADER)) {
    logger.warn(
      "Cannot import code agents from %s under this runtime (no TypeScript loader). " +
        "A production build must compile server/agents/ to JS — check the `server/agents/*/agent.ts` entry glob in the tsdown config. Discovered no code agents.",
      dir,
    );
    return {};
  }

  const agents: Record<string, AgentDefinition> = {};
  for (const entry of loaded) {
    if (entry && entry !== NO_LOADER) agents[entry.id] = entry.agent;
  }
  return agents;
}
