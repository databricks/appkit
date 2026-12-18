import fs from "node:fs";
import path from "node:path";

import { encodeFqn } from "./databricks-cli";

function findOnPath(cmd: string): string | undefined {
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    // npx puts every ancestor node_modules/.bin first: a dependency's bin is not the user's tool.
    // A relative entry would find whatever the current folder holds.
    if (!path.isAbsolute(dir) || dir.split(/[\\/]/).includes("node_modules"))
      continue;
    const candidate = path.join(
      dir,
      cmd + (process.platform === "win32" ? ".exe" : ""),
    );
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      if (fs.statSync(candidate).isFile()) return path.resolve(candidate);
    } catch {
      continue;
    }
  }
  return undefined;
}

// shortcut: POSIX quoting only, PowerShell/cmd users may need to adjust; upgrade if Windows users report it.
function sh(arg: string): string {
  return /^[\w@%+=:,./-]+$/.test(arg) ? arg : `'${arg.replace(/'/g, "'\\''")}'`;
}

/**
 * The one rule for dropping ug's workspace selector: an HTTP 200 whose body is a plain JSON object
 * with the string `host_type` "workspace", which marks a single-workspace host. Anything else keeps it.
 */
function provesSingleWorkspace(status: number, body: unknown): boolean {
  if (status !== 200 || typeof body !== "object" || body === null) return false;
  if (Array.isArray(body)) return false;
  const type: unknown = (body as Record<string, unknown>).host_type;
  return typeof type === "string" && type.toLowerCase() === "workspace";
}

/**
 * What `host`'s unauthenticated `/.well-known/databricks-config` (where ug reads it too) proves:
 * `single` per {@link provesSingleWorkspace}, `unified` only to skip the note, else undefined.
 */
export async function workspaceHostType(
  host: string,
): Promise<"unified" | "single" | undefined> {
  // Unauthenticated, so only an answer over TLS from the host itself is trusted, never a redirect.
  if (!host.startsWith("https://")) return undefined;
  try {
    const res = await fetch(`${host}/.well-known/databricks-config`, {
      headers: { Accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    });
    const body: any = await res.json();
    if (provesSingleWorkspace(res.status, body)) return "single";
    return res.ok && String(body?.host_type).toLowerCase() === "unified"
      ? "unified"
      : undefined;
  } catch {
    return undefined;
  }
}

// Pinned to the commit of the v0.2.8 release (a tag can be moved); bump it with ug releases.
const UG_INSTALL =
  "git+https://github.com/databricks/unity-gateway@73e0d197d0f454dae0b65e02f9b2d12665acae9b";

export function printNextSteps({
  fqn,
  host,
  profile,
  workspaceId,
  hostType,
}: {
  fqn: string;
  host: string;
  profile?: string;
  workspaceId?: string;
  /** undefined: not proven either way. */
  hostType?: "unified" | "single";
}): void {
  const ug = findOnPath("ug");
  const databricks = findOnPath("databricks");
  const gatewayUrl = `${host}/ai-gateway/mcp-services/${encodeFqn(fqn)}`;
  const loginUrl = `${host}/mcp-service-login?name=${encodeURIComponent(fqn)}${workspaceId ? `&o=${encodeURIComponent(workspaceId)}` : ""}`;
  // Fail closed: drop ug's selector (`?o=`, --workspace-id) only for a host proven to serve just
  // the registered workspace, which rejects the selector headers and which ug keys without `?o=`.
  // Without it, ug falls back to any workspace it has saved for the host, so a wrong guess here
  // must fail instead of reaching another workspace.
  const selector = hostType === "single" ? undefined : workspaceId;
  const ugWorkspace = selector
    ? `${host}?o=${encodeURIComponent(selector)}`
    : host;
  // Desktop starts with a minimal PATH; ug needs databricks for auth, but npx's short-lived shell PATH must not be copied.
  const PATH = [
    ...new Set([
      ...(databricks ? [path.dirname(databricks)] : []),
      ...(process.platform === "win32"
        ? []
        : ["/usr/bin", "/bin", "/usr/sbin", "/sbin"]),
    ]),
  ].join(path.delimiter);
  const desktop = {
    mcpServers: {
      [fqn]: {
        command: ug ?? "ug",
        args: [
          "mcp-proxy",
          "--url",
          gatewayUrl,
          "--host",
          host,
          // The flag ug itself writes into the client configs it generates.
          ...(selector ? ["--workspace-id", selector] : []),
          ...(profile ? ["--profile", profile] : []),
        ],
        env: { PATH },
      },
    },
  };

  console.log("\nNext steps:\n");
  console.log("  1. Each user signs in once, by opening:");
  console.log(`     ${loginUrl}\n`);
  console.log("  2. Unity Gateway URL, for Genie One and connectors:");
  console.log(`     ${gatewayUrl}\n`);
  if (!ug) {
    console.log(
      "  Steps 3 and 4 use `ug`, which was not found on PATH. Install it with:",
    );
    console.log(`     uv tool install ${UG_INSTALL}`);
    console.log('  then set "command" below to the path `which ug` prints.\n');
  }
  if (selector && !hostType) {
    console.log(
      `  Could not confirm that ${host} serves only workspace ${selector}, so steps 3 and 4`,
    );
    console.log(
      `  select it. If the host serves a single workspace, remove ?o=${selector} and`,
    );
    console.log(`  --workspace-id ${selector} from them.\n`);
  }
  if (!workspaceId && hostType !== "single") {
    console.log(
      `  Could not read the workspace id, so steps 3 and 4 select no workspace. If ${host}`,
    );
    console.log(
      "  serves several workspaces, add ?o=<workspace id> and --workspace-id <workspace id> to them.\n",
    );
  }
  console.log("  3. Claude Code:");
  console.log(
    `     ug mcp add --agents claude --workspace ${sh(ugWorkspace)} --names ${sh(fqn)}`,
  );
  // ug mcp add refuses a workspace other than the one ug is set up for.
  console.log("     If ug is set up for another workspace, switch first with:");
  console.log(`     ug configure --workspace ${sh(ugWorkspace)}\n`);
  console.log(
    '  4. Claude Desktop: add to "mcpServers" in claude_desktop_config.json:',
  );
  console.log(
    JSON.stringify(desktop, null, 2)
      .split("\n")
      .map((line) => `     ${line}`)
      .join("\n"),
  );
  if (!profile) {
    // Desktop doesn't get this run's environment credentials, so it needs a profile to sign in with.
    console.log(
      `     Found no Databricks CLI profile for this workspace. Create one with \`databricks auth login --host ${sh(host)}\``,
    );
    console.log('     and add "--profile", "<its name>" to "args".');
  }
}
