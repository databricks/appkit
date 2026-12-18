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

/**
 * An argument as every shell the printed text may be pasted into reads it alike: POSIX shells,
 * cmd.exe and PowerShell, whatever platform printed it. Plain text goes as is; anything else in
 * double quotes, inside which all three treat every character but these as literal. With one of
 * them, no quoting is safe everywhere: undefined.
 */
function quote(arg: string): string | undefined {
  if (/^[\w+=:./-]+$/.test(arg)) return arg;
  // Printable ASCII only, so no control or look-alike character hides in the pasted line.
  return /^[ -~]+$/.test(arg) && !/["$`\\!%^]/.test(arg)
    ? `"${arg}"`
    : undefined;
}

/** A command line every shell reads alike, or undefined when an argument can't be quoted so. */
function shellLine(args: string[]): string | undefined {
  const quoted = args.map(quote);
  return quoted.every((a) => a !== undefined) ? quoted.join(" ") : undefined;
}

/**
 * The one rule for dropping ug's workspace selector: an HTTP 200 whose body is a plain JSON object
 * with the string `host_type` "workspace", which marks a single-workspace host, naming the
 * registered workspace when its id is known. Anything else keeps it.
 */
function provesSingleWorkspace(
  status: number,
  body: unknown,
  workspaceId?: string,
): boolean {
  if (status !== 200 || typeof body !== "object" || body === null) return false;
  if (Array.isArray(body)) return false;
  const { host_type: type, workspace_id: id } = body as Record<string, unknown>;
  return (
    typeof type === "string" &&
    type.toLowerCase() === "workspace" &&
    (workspaceId === undefined || String(id) === workspaceId)
  );
}

/**
 * What `host`'s unauthenticated `/.well-known/databricks-config` (where ug reads it too) proves:
 * `single` per {@link provesSingleWorkspace}, `unified` only to skip the note, else undefined.
 */
export async function workspaceHostType(
  host: string,
  workspaceId?: string,
): Promise<"unified" | "single" | undefined> {
  // Unauthenticated, so only an answer over TLS from the host itself is trusted, never a redirect.
  if (!/^https:\/\//i.test(host)) return undefined;
  try {
    const res = await fetch(`${host}/.well-known/databricks-config`, {
      headers: { Accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    });
    const body: any = await res.json();
    if (provesSingleWorkspace(res.status, body, workspaceId)) return "single";
    return res.ok && String(body?.host_type).toLowerCase() === "unified"
      ? "unified"
      : undefined;
  } catch {
    return undefined;
  }
}

/** Credentials may go to `host` only over TLS, or to this machine. */
function safeForCredentials(host: string): boolean {
  try {
    const url = new URL(host);
    return (
      url.protocol === "https:" ||
      ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
    );
  } catch {
    return false;
  }
}

// Pinned to the commit of the v0.2.8 release (a tag can be moved); bump it with ug releases.
const UG_INSTALL =
  "git+https://github.com/databricks/unity-gateway@73e0d197d0f454dae0b65e02f9b2d12665acae9b";

export function printNextSteps({
  fqn,
  host,
  profile,
  usePat,
  configFile,
  workspaceId,
  hostType,
}: {
  fqn: string;
  host: string;
  profile?: string;
  /** The profile authenticates with a personal access token. */
  usePat?: boolean;
  /** The Databricks config file the profile was checked in, when not the default one. */
  configFile?: string;
  workspaceId?: string;
  /** undefined: not proven either way. */
  hostType?: "unified" | "single";
}): void {
  const gatewayUrl = `${host}/ai-gateway/mcp-services/${encodeFqn(fqn)}`;
  const loginUrl = `${host}/mcp-service-login?name=${encodeURIComponent(fqn)}${workspaceId ? `&o=${encodeURIComponent(workspaceId)}` : ""}`;
  console.log("\nNext steps:\n");
  console.log("  1. Each user signs in once, by opening:");
  console.log(`     ${loginUrl}\n`);
  console.log("  2. Unity Gateway URL, for Genie One and connectors:");
  console.log(`     ${gatewayUrl}\n`);

  // Fail closed: drop ug's selector (`?o=`, --workspace-id) only for a host proven to serve just
  // the registered workspace, which rejects the selector headers and which ug keys without `?o=`.
  // Without it, ug falls back to any workspace it has saved for the host, so the client setup is
  // printed only when it can't reach another workspace, and only where credentials stay encrypted.
  const selector = hostType === "single" ? undefined : workspaceId;
  const withheld = !safeForCredentials(host)
    ? `${host} isn't served over https, so it would get your credentials unencrypted.`
    : !selector && hostType !== "single"
      ? `the workspace id could not be read and ${host} may serve several workspaces, so the setup could reach another one. Set DATABRICKS_WORKSPACE_ID, or workspace_id in your profile, and run the command again.`
      : undefined;
  if (withheld) {
    console.log(
      `  3-4. The Claude Code and Claude Desktop setup is not printed: ${withheld}`,
    );
    return;
  }

  const ug = findOnPath("ug");
  const databricks = findOnPath("databricks");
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
          ...(profile && usePat ? ["--use-pat"] : []),
        ],
        // Desktop gets none of this run's environment: name the config file the profile was checked in.
        env: {
          PATH,
          ...(configFile && { DATABRICKS_CONFIG_FILE: configFile }),
        },
      },
    },
  };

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
  console.log("  3. Claude Code:");
  const add = shellLine([
    "ug",
    "mcp",
    "add",
    "--agents",
    "claude",
    "--workspace",
    ugWorkspace,
    "--names",
    fqn,
  ]);
  const configure = shellLine(["ug", "configure", "--workspace", ugWorkspace]);
  if (add && configure) {
    console.log(`     ${add}`);
    // ug mcp add refuses a workspace other than the one ug is set up for.
    console.log(
      "     If ug is set up for another workspace, switch first with:",
    );
    console.log(`     ${configure}\n`);
  } else {
    console.log(
      "     Not printed: the workspace URL or service name holds characters no quoting keeps literal in every shell. Run",
    );
    console.log(
      "     `ug mcp add --agents claude --workspace <workspace URL> --names <service name>` with both quoted for your shell.\n",
    );
  }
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
    const login = shellLine([
      "databricks",
      "auth",
      "login",
      "--host",
      host,
      ...(selector ? ["--workspace-id", selector] : []),
    ]);
    console.log(
      `     Found no Databricks CLI profile for this workspace. Create one with \`${login ?? "databricks auth login"}\``,
    );
    console.log('     and add "--profile", "<its name>" to "args".');
  }
}
