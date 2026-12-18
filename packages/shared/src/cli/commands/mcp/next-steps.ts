import fs from "node:fs";
import path from "node:path";

import { encodeFqn } from "./databricks-cli";

function findOnPath(cmd: string): string | undefined {
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    // npx puts every ancestor node_modules/.bin first: a dependency's bin is not the user's tool.
    if (!dir || dir.split(/[\\/]/).includes("node_modules")) continue;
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
 * Whether `host` serves several workspaces, read the way ug reads it: the `host_type` of its
 * unauthenticated `/.well-known/databricks-config`. Any answer without `unified` is a single
 * workspace, as in ug; no answer or a server error is undefined, which ug refuses to guess at too.
 */
export async function workspaceHostType(
  host: string,
): Promise<"unified" | "single" | undefined> {
  try {
    const res = await fetch(`${host}/.well-known/databricks-config`, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(5000),
    });
    if (res.status >= 500) return undefined;
    const body: any = res.ok
      ? await res.json().catch(() => undefined)
      : undefined;
    return String(body?.host_type).toLowerCase() === "unified"
      ? "unified"
      : "single";
  } catch {
    return undefined;
  }
}

// Pinned to a release tag so the hint never installs an unreleased revision; bump it with ug releases.
const UG_INSTALL = "git+https://github.com/databricks/unity-gateway@v0.2.8";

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
  /** undefined: the host type could not be read. */
  hostType?: "unified" | "single";
}): void {
  const ug = findOnPath("ug");
  const databricks = findOnPath("databricks");
  const gatewayUrl = `${host}/ai-gateway/mcp-services/${encodeFqn(fqn)}`;
  const loginUrl = `${host}/mcp-service-login?name=${encodeURIComponent(fqn)}${workspaceId ? `&o=${encodeURIComponent(workspaceId)}` : ""}`;
  // A single-workspace host gets no selector (`?o=`, --workspace-id), as in ug: it rejects the
  // selector headers, and ug keeps a `?o=` in its workspace key. When the host type is unknown,
  // select the registered workspace anyway: a wrong guess then fails instead of letting ug fall
  // back to another workspace it has saved for the host.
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
      `  Could not check whether ${host} serves several workspaces, so steps 3 and 4 select`,
    );
    console.log(
      `  workspace ${selector}. If it serves a single workspace, remove ?o=${selector} and`,
    );
    console.log(`  --workspace-id ${selector} from them.\n`);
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
}
