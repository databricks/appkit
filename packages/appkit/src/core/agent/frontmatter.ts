import yaml from "js-yaml";

import type { createLogger } from "../../logging/logger";

const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/;

/**
 * Splits a `--- yaml ---\nbody` markdown string into its raw YAML block and
 * trimmed body. Returns `yaml: null` when there is no leading frontmatter
 * fence. Shared by the agent loader ({@link parseFrontmatter}) and the skill
 * parser so the fence regex lives in one place.
 */
export function splitFrontmatter(raw: string): {
  yaml: string | null;
  body: string;
} {
  const match = raw.match(FRONTMATTER_RE);
  if (!match) {
    return { yaml: null, body: raw.trim() };
  }
  return { yaml: match[1], body: match[2].trim() };
}

/**
 * Parses `--- yaml ---\nbody` into a YAML object and the trimmed body, and
 * warns (through `logger`) on keys outside `allowedKeys`. `data` is `null`
 * when there is no frontmatter fence. Shared by the agent and MCP loaders.
 */
export function parseYamlFrontmatter(
  raw: string,
  sourcePath: string | undefined,
  allowedKeys: ReadonlySet<string>,
  logger: ReturnType<typeof createLogger>,
): { data: Record<string, unknown> | null; content: string } {
  const { yaml: yamlBlock, body } = splitFrontmatter(raw);
  if (yamlBlock === null) {
    return { data: null, content: body };
  }
  let parsed: unknown;
  try {
    parsed = yaml.load(yamlBlock);
  } catch (err) {
    const src = sourcePath ? ` (${sourcePath})` : "";
    throw new Error(
      `Invalid YAML frontmatter${src}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (parsed === null || parsed === undefined) {
    return { data: {}, content: body };
  }
  if (typeof parsed !== "object" || Array.isArray(parsed)) {
    const src = sourcePath ? ` (${sourcePath})` : "";
    throw new Error(`Frontmatter must be a YAML object${src}`);
  }
  const data = parsed as Record<string, unknown>;
  for (const key of Object.keys(data)) {
    if (!allowedKeys.has(key)) {
      logger.warn(
        "Ignoring unknown frontmatter key '%s' in %s",
        key,
        sourcePath ?? "<inline>",
      );
    }
  }
  return { data, content: body };
}
