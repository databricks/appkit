import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";

// The view name is a path segment of the built file, so it must not carry separators.
const VIEW_NAME = /^[A-Za-z0-9_-]+$/;
const SOURCE_DIR = "client/mcp/views";
const BUILT_DIR = "dist/mcp/views";

/** `ui://<server name>/<view>.html`, the URI the tool and its resource share. */
export function viewUri(serverName: string, view: string): string {
  return `ui://${encodeURIComponent(serverName)}/${view}.html`;
}

/** Fails setup for a bad name or a view with neither a source nor a build. */
export function checkViews(cwd: string, views: Iterable<string>): void {
  for (const view of views) {
    if (!VIEW_NAME.test(view))
      throw new Error(
        `MCP view "${view}" must match ${VIEW_NAME}: use letters, digits, "-" or "_".`,
      );
    if (
      !existsSync(path.join(cwd, BUILT_DIR, `${view}.html`)) &&
      !existsSync(path.join(cwd, SOURCE_DIR, `${view}.tsx`))
    )
      throw new Error(
        `MCP view "${view}" not found: add ${SOURCE_DIR}/${view}.tsx.`,
      );
  }
}

/** Read on every `resources/read`, so a rebuilt view is served without a restart. */
export async function readView(cwd: string, view: string): Promise<string> {
  try {
    return await fs.readFile(
      path.join(cwd, BUILT_DIR, `${view}.html`),
      "utf-8",
    );
  } catch {
    throw new Error(`view not built: run the client build (${view})`);
  }
}
