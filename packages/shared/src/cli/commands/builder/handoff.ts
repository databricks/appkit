import fs from "node:fs";
import path from "node:path";

/** Last handoff between the laptop and App Builder, kept in `.appkit/handoff.json` (local only, never committed). */
export interface HandoffState {
  app: string;
  /** The commit both sides had after the handoff. */
  commit: string;
  direction: "push" | "pull";
  at: string;
  profile?: string;
}

export const STATE_FILE = ".appkit/handoff.json";
export const NOTE_FILE = ".appkit/handoff.md";

// Build output and caches, as App Builder's own source copies skip them; matched as any path segment.
const NEVER_UPLOADED_DIRS = new Set([
  "node_modules",
  "dist",
  "build",
  ".next",
  ".vite",
  ".turbo",
  ".cache",
  ".svelte-kit",
  "coverage",
  ".pytest_cache",
  "__pycache__",
]);
// `.env.example` and friends are templates without secrets, so they may go.
const ENV_TEMPLATE = /^\.env\.(example|sample|template)$/;

/** True for a repo-relative path that must never reach the workspace: `.env*` files, `node_modules`, build output. */
export function isNeverUploaded(relPath: string): boolean {
  const parts = relPath.split("/").filter(Boolean);
  const base = parts[parts.length - 1] ?? "";
  if ((base === ".env" || base.startsWith(".env.")) && !ENV_TEMPLATE.test(base))
    return true;
  return parts.slice(0, -1).some((p) => NEVER_UPLOADED_DIRS.has(p));
}

/**
 * True when both sides have commits the last handoff doesn't. `contains(a, b)` is true when `b` is
 * `a` or one of its ancestors. Without a `base` (no shared history) every side counts as moved.
 */
export function bothSidesMoved(
  base: string | undefined,
  local: string,
  remote: string[],
  contains: (a: string, b: string) => boolean,
): boolean {
  const moved = (tip: string) => !base || !contains(base, tip);
  return moved(local) && remote.some((tip) => tip !== local && moved(tip));
}

export function readState(root: string): HandoffState | undefined {
  try {
    const s = JSON.parse(fs.readFileSync(path.join(root, STATE_FILE), "utf-8"));
    return typeof s?.app === "string" && typeof s?.commit === "string"
      ? s
      : undefined;
  } catch {
    return undefined;
  }
}

export function writeState(root: string, state: HandoffState): void {
  fs.mkdirSync(path.join(root, ".appkit"), { recursive: true });
  fs.writeFileSync(
    path.join(root, STATE_FILE),
    `${JSON.stringify(state, null, 2)}\n`,
  );
}

export interface HandoffNote {
  direction: "push" | "pull";
  app: string;
  /** Last handoff commit; unset on the first handoff. */
  from?: string;
  to: string;
  commits: { sha: string; subject: string }[];
  /** `git diff --name-status` letter and path. */
  files: { status: string; path: string }[];
  note?: string;
}

/** The `.appkit/handoff.md` a coding agent reads on the other side; plain facts, no model involved. */
export function renderNote(n: HandoffNote): string {
  const where =
    n.direction === "push"
      ? "laptop → App Builder (push)"
      : "App Builder → laptop (pull)";
  const list = <T>(items: T[], line: (t: T) => string) =>
    items.length ? items.map(line).join("\n") : "_None._";
  return [
    "# AppKit Builder handoff",
    "",
    `- Direction: ${where}`,
    `- App: ${n.app}`,
    `- Since: ${n.from ? `\`${n.from.slice(0, 12)}\`` : "the start of the history (first handoff)"}`,
    `- Up to: \`${n.to.slice(0, 12)}\``,
    "",
    ...(n.note?.trim() ? ["## Note", "", n.note.trim(), ""] : []),
    "## Commits since the last handoff",
    "",
    list(n.commits, (c) => `- \`${c.sha.slice(0, 12)}\` ${c.subject}`),
    "",
    "## Changed files",
    "",
    list(n.files, (f) => `- ${f.status} \`${f.path}\``),
    "",
  ].join("\n");
}
