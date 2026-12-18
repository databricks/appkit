import fs from "node:fs";
import path from "node:path";

import { encodeFqn } from "./databricks-cli";

function findOnPath(cmd: string): string | undefined {
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    if (!dir) continue;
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

export function printNextSteps({
  fqn,
  host,
  profile,
  workspaceId,
}: {
  fqn: string;
  host: string;
  profile?: string;
  workspaceId?: string;
}): void {
  const ug = findOnPath("ug");
  const databricks = findOnPath("databricks");
  const gatewayUrl = `${host}/ai-gateway/mcp-services/${encodeFqn(fqn)}`;
  const loginUrl = `${host}/mcp-service-login?name=${encodeURIComponent(fqn)}${workspaceId ? `&o=${encodeURIComponent(workspaceId)}` : ""}`;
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
    console.log(
      "     uv tool install git+https://github.com/databricks/unity-gateway",
    );
    console.log('  then set "command" below to the path `which ug` prints.\n');
  }
  console.log("  3. Claude Code:");
  console.log(
    `     ug mcp add --agents claude --workspace ${sh(host)} --names ${sh(fqn)}\n`,
  );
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
