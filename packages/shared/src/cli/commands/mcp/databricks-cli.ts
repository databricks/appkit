import { execFile } from "node:child_process";

/** Thrown when a `databricks api` call exits non-zero; `message` is the CLI's own output. */
export class DatabricksApiError extends Error {}

/** Runs `databricks api <method> <path> [--json body]` and returns parsed JSON (undefined for an empty body); unparseable output rejects. */
export function databricksApi(
  method: "get" | "post" | "patch" | "delete",
  path: string,
  opts: { body?: unknown; profile?: string } = {},
): Promise<any> {
  const args = ["api", method, path];
  // The body goes over stdin: as an argument, a large config (many tool selectors) exceeds the OS limit (E2BIG).
  if (opts.body !== undefined) args.push("--json", "@-");
  if (opts.profile) args.push("--profile", opts.profile);
  return new Promise((resolve, reject) => {
    const child = execFile("databricks", args, (err, stdout, stderr) => {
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
    // A CLI that exits before reading stdin (EPIPE) is already reported by its exit code and stderr.
    child.stdin?.on("error", () => {});
    child.stdin?.end(
      opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    );
  });
}

/** Workspace host of the CLI's resolved auth, without trailing slash. */
export async function workspaceHost(profile?: string): Promise<string> {
  const args = ["auth", "describe", "-o", "json"];
  if (profile) args.push("--profile", profile);
  const out = await new Promise<string>((resolve, reject) => {
    execFile("databricks", args, (err, stdout, stderr) =>
      err ? reject(new Error((stderr || err.message).trim())) : resolve(stdout),
    );
  });
  const host = JSON.parse(out)?.details?.host;
  if (typeof host !== "string" || !host) {
    throw new Error(
      "Could not determine the workspace host from `databricks auth describe`.",
    );
  }
  return host.replace(/\/+$/, "");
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
