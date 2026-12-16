import { statSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";

import { parseYamlFrontmatter } from "../../core/agent/frontmatter";
import {
  type FrontmatterToolEntry,
  parseToolEntry,
} from "../../core/agent/load-agents";
import {
  importCodeModule,
  resolveCodeAgentsDir,
} from "../../core/agent/load-code-agents";
import { isFunctionTool } from "../../core/agent/tools/function-tool";
import type { AgentTool, AgentTools, Plugins } from "../../core/agent/types";
import { createLogger } from "../../logging/logger";

const logger = createLogger("mcp");
const MCP_DIR = "server/mcp";
const TOOLS_DIR = `${MCP_DIR}/tools`;
const ALLOWED_KEYS = new Set([
  "name",
  "description",
  "allowedOrigins",
  "tools",
  "queries",
]);

/** What `server/mcp/` contributes to `mcp()`; fields set in code win. */
interface DiscoveredMcp {
  name?: string;
  description?: string;
  allowedOrigins?: string[];
  /** The `mcp.md` body, sent to clients in `initialize`. */
  instructions?: string;
  tools: (plugins: Plugins) => AgentTools;
}

/**
 * Whether `file` exists. Unlike `existsSync`, only a missing path is "absent":
 * any other error (e.g. no permission on a parent folder) is thrown, so an
 * unreadable server/mcp/ fails setup instead of leaving /mcp unmounted.
 */
function exists(file: string): boolean {
  try {
    statSync(file);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return false;
    throw err;
  }
}

const isString = (v: unknown) => typeof v === "string";
const isStrings = (v: unknown) => Array.isArray(v) && v.every(isString);

/**
 * Loads `<cwd>/server/mcp/`: `mcp.md` (frontmatter, body as instructions) and
 * one `tool()` per file in `tools/`, named after the file. In development
 * (`NODE_ENV=development`) the `.ts` sources are served; in production,
 * compiled `dist/mcp/tools` / `build/mcp/tools` wins over the `.ts` sources.
 * Returns `undefined` when the folder is absent.
 */
export async function loadMcpDir(
  cwd: string,
): Promise<DiscoveredMcp | undefined> {
  const dir = path.resolve(cwd, MCP_DIR);
  if (!exists(dir)) return undefined;
  const mdPath = path.join(dir, "mcp.md");
  let raw = "";
  try {
    raw = await fs.readFile(mdPath, "utf-8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
  const { data, content } = parseYamlFrontmatter(
    raw,
    mdPath,
    ALLOWED_KEYS,
    logger,
  );
  const field = <T>(
    key: string,
    valid: (v: unknown) => boolean,
    expected: string,
  ): T | undefined => {
    const value = data?.[key];
    if (value === undefined) return undefined;
    if (!valid(value))
      throw new Error(
        `MCP server (${mdPath}) has invalid '${key}:': expected ${expected}.`,
      );
    return value as T;
  };
  const toolkits = (
    field<FrontmatterToolEntry[]>("tools", Array.isArray, "a list") ?? []
  ).map((entry) => {
    const parsed = parseToolEntry(entry, mdPath, "MCP server");
    if (parsed.kind === "ambient")
      throw new Error(
        `MCP server (${mdPath}) lists '${parsed.toolName}' in 'tools:'; only 'plugin:NAME' entries are allowed. ` +
          `Files in ${TOOLS_DIR}/ are served without being listed.`,
      );
    checkToolkitOptions(
      parsed.opts,
      `MCP server (${mdPath}) 'plugin:${parsed.pluginName}'`,
    );
    return parsed;
  });
  const queries = field<string[]>("queries", isStrings, "a list of names");
  const name = field<string>("name", isString, "a string");
  const description = field<string>("description", isString, "a string");
  const allowedOrigins = field<string[]>("allowedOrigins", isStrings, "a list");
  const fileTools = await loadToolFiles(cwd);

  return {
    name,
    description,
    allowedOrigins,
    instructions: content || undefined,
    tools(plugins) {
      const out: AgentTools = {};
      const add = (entries: [string, AgentTool][]) => {
        for (const [key, entry] of entries) {
          // `out.__proto__ = …` would set the record's prototype and drop the tool.
          if (key === "__proto__")
            throw new Error(
              `MCP tool name "${key}" is reserved: rename it in ${dir}.`,
            );
          if (Object.hasOwn(out, key))
            throw new Error(
              `MCP tool "${key}" is defined twice by ${dir}: rename a tool file, or use 'prefix' / 'rename'.`,
            );
          out[key] = entry;
        }
      };
      add(fileTools);
      for (const { pluginName, opts } of toolkits) {
        // Own keys only: a typo would read undefined, and "constructor" Object.prototype.
        if (!Object.hasOwn(plugins, pluginName))
          throw new Error(
            `MCP server (${mdPath}) references 'plugin:${pluginName}', but plugin '${pluginName}' is not registered. Available: ${Object.keys(plugins).join(", ") || "<none>"}`,
          );
        add(Object.entries(plugins[pluginName].toolkit(opts)));
      }
      if (queries?.length) {
        if (!("analytics" in plugins))
          throw new Error(
            `MCP server (${mdPath}) lists 'queries:', but the analytics plugin is not registered.`,
          );
        add(Object.entries(plugins.analytics.queries({ only: queries })));
      }
      return out;
    },
  };
}

const OPTION_CHECKS: Record<string, [(v: unknown) => boolean, string]> = {
  only: [isStrings, "a list of tool names"],
  except: [isStrings, "a list of tool names"],
  prefix: [isString, "a string"],
  rename: [
    (v) =>
      typeof v === "object" &&
      v !== null &&
      !Array.isArray(v) &&
      Object.values(v).every(isString),
    "a map of tool names to new names",
  ],
  // The value itself is checked where the identity is resolved (tools.ts).
  runAs: [isString, '"user" or "app"'],
};

/**
 * YAML gives toolkit options any shape. A malformed `only` (null, a string)
 * must not slip past the read-only default, so reject anything but the
 * documented shapes.
 */
function checkToolkitOptions(opts: object | undefined, owner: string): void {
  for (const [key, value] of Object.entries(opts ?? {})) {
    const check = Object.hasOwn(OPTION_CHECKS, key)
      ? OPTION_CHECKS[key]
      : undefined;
    if (!check)
      throw new Error(
        `${owner} has unknown option '${key}'; expected only, except, prefix, rename or runAs.`,
      );
    if (!check[0](value))
      throw new Error(`${owner} has invalid '${key}': expected ${check[1]}.`);
  }
}

async function loadToolFiles(cwd: string): Promise<[string, AgentTool][]> {
  const sourceDir = path.resolve(cwd, TOOLS_DIR);
  // Development runs under a TS loader (the `dev` scripts use `tsx watch`):
  // serve the .ts sources so edits and added tools are picked up without a
  // build. Production keeps compiled-first so the plain-node bundle never
  // import()s a .ts.
  const devSources =
    process.env.NODE_ENV === "development" && exists(sourceDir);
  const { dir, extensions } = devSources
    ? { dir: sourceDir, extensions: [".ts"] }
    : resolveCodeAgentsDir({ cwd, exists, sourceDir: TOOLS_DIR });
  let names: string[];
  try {
    // Regular files only: symlinks and subfolders are skipped, as for agents.
    // A declaration (`.d.ts`, or the `.d.mjs` a build emits for one) has no tool export.
    names = (await fs.readdir(dir, { withFileTypes: true }))
      .filter(
        (e) =>
          e.isFile() &&
          extensions.includes(path.extname(e.name)) &&
          !/\.d\.[cm]?[jt]s$/.test(e.name),
      )
      .map((e) => e.name)
      .sort();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw err;
  }
  // server/mcp/ ships with the build (mcp.md is read from it), so serve what development would:
  // a compiled tool whose source is gone (stale output) or a symlink (a glob build follows it) is not.
  const checkSource = dir !== sourceDir;
  const tools: [string, AgentTool][] = [];
  for (const name of names) {
    const file = path.join(dir, name);
    const stem = path.basename(name, path.extname(name));
    if (
      checkSource &&
      !(await isRegularFile(path.join(sourceDir, `${stem}.ts`)))
    ) {
      logger.warn(
        `Skipping MCP tool '${file}': its source '${TOOLS_DIR}/${stem}.ts' is missing or not a regular file ` +
          `(stale build output, or a symlinked source).`,
      );
      continue;
    }
    const mod = await importCodeModule(file, "MCP tool");
    // Agents only warn here; a tool that silently goes missing is worse.
    if (!mod)
      throw new Error(
        `Cannot import MCP tool '${file}' under this runtime (no TypeScript loader). ` +
          (devSources
            ? `Run the server in development with a TypeScript loader (the \`dev\` scripts use tsx), or build ${TOOLS_DIR}/ to JS.`
            : `A production build must compile ${TOOLS_DIR}/ to JS: add '${TOOLS_DIR}/*.ts' to the tsdown entries.`),
      );
    if (!isFunctionTool(mod.default))
      throw new Error(`MCP tool file '${file}' must default-export a tool().`);
    tools.push([stem, mod.default]);
  }
  if (checkSource) {
    // A source tool with no compiled copy is invisible in production; name it
    // rather than let a stale build silently decide the served set.
    let sources: string[];
    try {
      sources = (await fs.readdir(sourceDir, { withFileTypes: true }))
        .filter(
          (e) =>
            e.isFile() &&
            /\.ts$/.test(e.name) &&
            !/\.d\.[cm]?[jt]s$/.test(e.name),
        )
        .map((e) => e.name)
        .sort();
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return tools;
      throw err;
    }
    const compiled = new Set(
      names.map((n) => path.basename(n, path.extname(n))),
    );
    for (const name of sources) {
      if (!compiled.has(path.basename(name, ".ts")))
        logger.warn(
          `MCP tool '${TOOLS_DIR}/${name}' has no compiled copy in ${dir}, so it is not served. ` +
            `Add '${TOOLS_DIR}/*.ts' to the tsdown entries and rebuild.`,
        );
    }
  }
  return tools;
}

async function isRegularFile(file: string): Promise<boolean> {
  try {
    return (await fs.lstat(file)).isFile();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw err;
  }
}
