import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import nodePath from "node:path";

/** The first executable `cmd` on PATH outside node_modules folders and relative entries, as an absolute path. */
export function findOnPath(cmd: string): string | undefined {
  for (const dir of (process.env.PATH ?? "").split(nodePath.delimiter)) {
    // npx puts every ancestor node_modules/.bin first: a dependency's bin is not the user's tool.
    // A relative entry would find whatever the current folder holds. Windows and macOS paths
    // ignore case, so Node_Modules is the same folder.
    if (
      !nodePath.isAbsolute(dir) ||
      dir.split(/[\\/]/).some((part) => part.toLowerCase() === "node_modules")
    )
      continue;
    const candidate = nodePath.join(
      dir,
      cmd + (process.platform === "win32" ? ".exe" : ""),
    );
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      if (fs.statSync(candidate).isFile()) return nodePath.resolve(candidate);
    } catch {
      continue;
    }
  }
  return undefined;
}

// The CLI the printed client setup names, so registration checks what the clients will run. With
// none outside node_modules, the bare name keeps registration working; that setup is then left out.
const databricksCli = () => findOnPath("databricks") ?? "databricks";

/** Thrown when a `databricks api` call exits non-zero; `message` is the CLI's own output. */
export class DatabricksApiError extends Error {}

/** Runs `databricks api <method> <path> [--json body]` and returns parsed JSON (undefined for an empty body); unparseable output rejects. */
export async function databricksApi(
  method: "get" | "post" | "patch" | "delete",
  path: string,
  opts: { body?: unknown; profile?: string } = {},
): Promise<any> {
  const args = ["api", method, path];
  // The body goes in a file: as an argument, a large config (many tool selectors) exceeds the
  // OS limit (E2BIG), and `@-` (stdin) is read as a file named "-" in the cwd by older CLIs.
  // The path is absolute, in a fresh private folder, so nothing in the cwd can stand in for it.
  let dir: string | undefined;
  if (opts.body !== undefined) {
    dir = fs.mkdtempSync(
      nodePath.join(nodePath.resolve(os.tmpdir()), "appkit-mcp-"),
    );
    const file = nodePath.join(dir, "body.json");
    fs.writeFileSync(file, JSON.stringify(opts.body), { mode: 0o600 });
    args.push("--json", `@${file}`);
  }
  if (opts.profile) args.push("--profile", opts.profile);
  try {
    return await run(method, path, args);
  } finally {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
}

function run(method: string, path: string, args: string[]): Promise<any> {
  return new Promise((resolve, reject) => {
    execFile(databricksCli(), args, (err, stdout, stderr) => {
      if (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") {
          return reject(
            new Error(
              "The `databricks` CLI was not found on PATH. Install it: https://docs.databricks.com/dev-tools/cli/install",
            ),
          );
        }
        return reject(
          new DatabricksApiError((stderr || stdout || err.message).trim()),
        );
      }
      try {
        resolve(stdout.trim() ? JSON.parse(stdout) : undefined);
      } catch {
        reject(
          new Error(
            `Could not parse the response of \`databricks api ${method} ${path}\`.`,
          ),
        );
      }
    });
  });
}

/** Stdout of `databricks <args> [--profile <profile>]`; a non-zero exit rejects with its stderr. */
function cliOutput(args: string[], profile?: string): Promise<string> {
  if (profile) args = [...args, "--profile", profile];
  return new Promise((resolve, reject) => {
    execFile(databricksCli(), args, (err, stdout, stderr) =>
      err ? reject(new Error((stderr || err.message).trim())) : resolve(stdout),
    );
  });
}

/** The origin of a workspace URL, which may lack its (then https) scheme; undefined if it isn't one. */
function originOf(url: unknown): string | undefined {
  if (typeof url !== "string" || !url) return undefined;
  try {
    return new URL(/^[a-z]+:\/\//i.test(url) ? url : `https://${url}`).origin;
  } catch {
    return undefined;
  }
}

/**
 * A workspace id as the CLI or an API gives it (a string or a number); undefined if absent or not a
 * numeric id below 2^53, the only kind ug accepts, so nothing else from a response gets printed.
 */
function idString(v: unknown): string | undefined {
  const id = typeof v === "number" || typeof v === "string" ? String(v) : "";
  return /^\d+$/.test(id) && Number(id) < 2 ** 53 ? id : undefined;
}

// Settings an environment variable may supply without changing who signs in: the profile and its
// config file, the host and workspace (both checked against the profile), and compute selectors.
const ENV_WITHOUT_IDENTITY = new Set([
  "profile",
  "config_file",
  "host",
  "workspace_id",
  "cluster_id",
  "warehouse_id",
  "serverless_compute_id",
]);

/**
 * Everything about the CLI's resolved auth that the next steps print, settled in one place so no
 * fact can contradict another: the host (without trailing slashes), the workspace id (from
 * `auth describe`, else the metastore assignment), then a profile checked against both.
 */
export async function workspaceAuth(profile?: string): Promise<{
  host: string;
  profile?: string;
  profileWorkspaceId?: string;
  usePat?: boolean;
  /** How the profile signs in, as the CLI names it (`databricks-cli`, `pat`, `oauth-m2m`, ...). */
  authType?: string;
  configFile?: string;
  workspaceId?: string;
  /** Environment variables this run signed in with, which another client doesn't get. */
  envCredentials?: string[];
}> {
  const out = await cliOutput(["auth", "describe", "-o", "json"], profile);
  const details = JSON.parse(out)?.details;
  const host = details?.host;
  if (typeof host !== "string" || !host) {
    throw new Error(
      "Could not determine the workspace host from `databricks auth describe`.",
    );
  }
  const workspaceId =
    idString(details.configuration?.workspace_id?.value) ??
    (await databricksApi(
      "get",
      "/api/2.1/unity-catalog/current-metastore-assignment",
      { profile },
    ).then(
      (a) => idString(a?.workspace_id),
      () => undefined,
    ));
  const reported = details.configuration?.profile?.value;
  // The CLI reports a profile even for environment-only credentials ("default", held by no config
  // file), and environment variables can point a real profile at another host. Another client gets
  // only the config file, so the profile counts only when `databricks auth profiles` lists it for
  // this host and, when the profile names a workspace, for this workspace, which must be known.
  const listed =
    typeof reported === "string" && reported
      ? await cliOutput(
          ["auth", "profiles", "--skip-validate", "-o", "json"],
          profile,
        )
          .then((o) => JSON.parse(o)?.profiles)
          .catch(() => undefined)
      : undefined;
  const match: any = Array.isArray(listed)
    ? listed.find(
        (p) =>
          p?.name === reported &&
          originOf(p.host) === originOf(host) &&
          (!p.workspace_id || String(p.workspace_id) === workspaceId),
      )
    : undefined;
  // Any other setting from the environment (a token, a client secret, an auth type, ...) may make
  // this run sign in as someone other than the profile, so the profile no longer stands for it.
  const configuration = details.configuration ?? {};
  const envCredentials = Object.keys(configuration)
    .filter(
      (key) =>
        configuration[key]?.source?.type === "environment variable" &&
        !ENV_WITHOUT_IDENTITY.has(key),
    )
    .map((key) => String(configuration[key].source.name ?? key));
  const verified = match && envCredentials.length === 0;
  // The profiles list types a PAT profile only when validated, as ug reads it: else this run's type.
  const authType = match?.auth_type || details.auth_type;
  const file = process.env.DATABRICKS_CONFIG_FILE;
  return {
    host: host.replace(/\/+$/, ""),
    profile: verified ? reported : undefined,
    profileWorkspaceId: verified ? idString(match.workspace_id) : undefined,
    usePat: verified ? authType === "pat" : undefined,
    authType:
      verified && typeof authType === "string" && authType
        ? authType
        : undefined,
    // The file the profile was found in, absolute, so another client reads the same one.
    configFile: file
      ? nodePath.resolve(file.replace(/^~(?=$|[\\/])/, os.homedir()))
      : undefined,
    workspaceId,
    envCredentials: envCredentials.length ? envCredentials : undefined,
  };
}

/** Shared by register/unregister: the three-part name the UC API addresses a service by. */
export function parseFqn(fqn: string): string {
  const parts = fqn.split(".");
  if (parts.length !== 3 || parts.some((p) => !p)) {
    throw new Error(
      `Invalid MCP service name "${fqn}": expected <catalog>.<schema>.<name>.`,
    );
  }
  return fqn;
}

export const SERVICES_PATH = "/api/2.1/unity-catalog/mcp-services";

/** Each part is encoded so a `#`, `?` or `/` in a name can't truncate or retarget the request. */
export function encodeFqn(fqn: string): string {
  return fqn.split(".").map(encodeURIComponent).join(".");
}

export const servicePath = (fqn: string) =>
  `${SERVICES_PATH}/${encodeFqn(fqn)}`;
