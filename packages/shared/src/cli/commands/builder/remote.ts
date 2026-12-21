import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { DatabricksApiError, databricksApi } from "../mcp/databricks-cli";

// Every call goes through the `databricks` CLI, like `appkit mcp register`: its auth and profiles apply.
export interface Remote {
  profile?: string;
}

export interface Session {
  session_id: string;
  status?: { state?: string; message?: string };
  create_time?: string;
}

const enc = encodeURIComponent;
const appPath = (app: string) => `/api/2.0/apps/${enc(app)}`;
const sessionsPath = (app: string) => `${appPath(app)}/app-builder/sessions`;
const NOT_FOUND = /RESOURCE_DOES_NOT_EXIST|NOT_FOUND|does not exist|404/i;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// A session in these states is (or is about to be) editing the source folder.
const ACTIVE_STATES = new Set([
  "APP_BUILDER_SESSION_CREATING",
  "APP_BUILDER_SESSION_STARTING",
  "APP_BUILDER_SESSION_ACTIVE",
]);
export const isActive = (s: Session) =>
  ACTIVE_STATES.has(s.status?.state ?? "");

/** The app, or undefined when it doesn't exist. */
export async function findApp(
  r: Remote,
  app: string,
): Promise<{ default_source_code_path?: string } | undefined> {
  try {
    return await databricksApi("get", appPath(app), r);
  } catch (err) {
    if (err instanceof DatabricksApiError && NOT_FOUND.test(err.message))
      return undefined;
    throw err;
  }
}

/** Oldest first. */
export async function listSessions(r: Remote, app: string): Promise<Session[]> {
  const res = await databricksApi("get", sessionsPath(app), r);
  return [...(res?.sessions ?? [])].sort((a: Session, b: Session) =>
    (a.create_time ?? "").localeCompare(b.create_time ?? ""),
  );
}

/** Creates the app and its first session in one call. */
export async function createAppWithSession(
  r: Remote,
  app: string,
  space: string,
): Promise<Session> {
  return databricksApi("post", "/api/2.0/apps/builder-sessions", {
    ...r,
    body: { app_name: app, space },
  });
}

export async function createSession(r: Remote, app: string): Promise<Session> {
  return databricksApi("post", sessionsPath(app), {
    ...r,
    body: { app_name: app },
  });
}

/** Deleting a session can also delete its `builder/<session-id>` branch in the source folder. */
export async function stopSession(r: Remote, app: string, id: string) {
  await databricksApi("delete", `${sessionsPath(app)}/${enc(id)}`, r);
  await poll(`session ${id} to stop`, 300_000, async () => {
    const left = await listSessions(r, app);
    return left.some((s) => s.session_id === id) ? undefined : true;
  });
}

export async function waitForActive(
  r: Remote,
  app: string,
  id: string,
): Promise<Session> {
  return poll(`session ${id} to become active`, 900_000, async () => {
    const s: Session = await databricksApi(
      "get",
      `${sessionsPath(app)}/${enc(id)}`,
      r,
    );
    if (s.status?.state === "APP_BUILDER_SESSION_ERROR") {
      throw new Error(
        `App Builder session ${id} failed: ${s.status.message ?? "no message"}`,
      );
    }
    return s.status?.state === "APP_BUILDER_SESSION_ACTIVE" ? s : undefined;
  });
}

export async function waitForSourcePath(r: Remote, app: string) {
  return poll(`app ${app} to get a source folder`, 120_000, async () => {
    const a = await findApp(r, app);
    return a?.default_source_code_path || undefined;
  });
}

/** The default app space of the workspace, for apps created without `--space`. */
export async function defaultSpace(r: Remote): Promise<string> {
  const res = await databricksApi("get", "/api/2.0/app-spaces", r);
  const space = (res?.spaces ?? []).find(
    (s: any) => s.space_type === "SPACE_TYPE_DEFAULT",
  )?.name;
  if (!space)
    throw new Error("No default app space found: pass --space <name>.");
  return space;
}

async function poll<T>(
  what: string,
  timeoutMs: number,
  check: () => Promise<T | undefined>,
): Promise<T> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = await check();
    if (v !== undefined) return v;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}.`);
    await sleep(5_000);
  }
}

// ---- Workspace files -------------------------------------------------------

function cli(r: Remote, args: string[]): Promise<void> {
  if (r.profile) args.push("--profile", r.profile);
  return new Promise((resolve, reject) => {
    execFile(
      "databricks",
      args,
      { maxBuffer: 64 * 1024 * 1024 },
      (err, stdout, stderr) =>
        err
          ? reject(
              new DatabricksApiError((stderr || stdout || err.message).trim()),
            )
          : resolve(),
    );
  });
}

/** Runs `work` on up to 8 items at a time; after the first failure no new item starts. */
async function pool<T>(items: T[], work: (t: T) => Promise<void>) {
  let next = 0;
  let failure: unknown;
  const worker = async () => {
    while (failure === undefined && next < items.length) {
      const item = items[next++];
      await work(item).catch((err) => {
        failure ??= err;
      });
    }
  };
  await Promise.all(Array.from({ length: Math.min(8, items.length) }, worker));
  if (failure !== undefined) throw failure;
}

/**
 * Downloads a workspace folder. Point it at `<source>/.git`: export-dir skips hidden entries below
 * its root, and App Builder keeps the app's code in Git there.
 */
export function downloadDir(r: Remote, src: string, dest: string) {
  return cli(r, ["workspace", "export-dir", src, dest]);
}

/** Empties `dest` (keeping the folder and its permissions) and uploads every file under `dir`, `.git` included. */
export async function replaceDir(r: Remote, dir: string, dest: string) {
  // shortcut: one CLI process per file; fine for an app's source, upgrade to the REST import if it gets slow.
  const files = fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => !e.isDirectory())
    .map((e) => path.relative(dir, path.join(e.parentPath, e.name)))
    .map((rel) => rel.split(path.sep).join("/"));
  // Workspace files have no symlinks; refuse before anything is deleted.
  const links = files.filter((f) =>
    fs.lstatSync(path.join(dir, f)).isSymbolicLink(),
  );
  if (links.length)
    throw new Error(
      `Symlinks can't be uploaded to the workspace: ${links.join(", ")}`,
    );
  await databricksApi("post", "/api/2.0/workspace/mkdirs", {
    ...r,
    body: { path: dest },
  });
  const listed = await databricksApi(
    "get",
    `/api/2.0/workspace/list?path=${enc(dest)}`,
    r,
  );
  await pool(listed?.objects ?? [], (o: { path: string }) =>
    databricksApi("post", "/api/2.0/workspace/delete", {
      ...r,
      body: { path: o.path, recursive: true },
    }),
  );
  const dirs = [...new Set(files.map((f) => path.posix.dirname(f)))].filter(
    (d) => d !== ".",
  );
  await pool(dirs, (d) =>
    databricksApi("post", "/api/2.0/workspace/mkdirs", {
      ...r,
      body: { path: `${dest}/${d}` },
    }),
  );
  // RAW keeps every file a plain workspace file: AUTO would turn a `.py` with a notebook header into a notebook.
  await pool(files, (f) =>
    cli(r, [
      "workspace",
      "import",
      `${dest}/${f}`,
      "--file",
      path.join(dir, f),
      "--format",
      "RAW",
      "--overwrite",
    ]),
  );
  return files.length;
}
