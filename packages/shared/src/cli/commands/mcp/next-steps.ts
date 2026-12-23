import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { encodeFqn, findOnPath } from "./databricks-cli";

/**
 * An argument as every shell the printed text may be pasted into reads it alike: POSIX shells,
 * cmd.exe and PowerShell, whatever platform printed it. Plain text goes as is; anything else in
 * double quotes, inside which all three treat every character but these as literal. With one of
 * them, no quoting is safe everywhere: undefined.
 */
function quote(arg: string): string | undefined {
  // A leading `=` is a command lookup in zsh (`=ls` becomes /usr/bin/ls), so it gets quoted.
  if (/^[\w+:./-][\w+=:./-]*$/.test(arg)) return arg;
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
    (workspaceId === undefined ||
      ((typeof id === "string" || typeof id === "number") &&
        String(id) === workspaceId))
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

// ug's `state.json` key for one workspace of a multi-workspace host (ug's workspace_key.py); the
// `\n?` is Python's `$`, which also matches before a final newline.
const UG_WORKSPACE_KEY =
  /^(https?:\/\/[^/?#]+)\?w=([0-9]+|[0-9a-fA-F]{8}-(?:[0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12})\n?$/;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** Python's truth value of a JSON value, as ug tests the saved settings it reads. */
const pyTruthy = (v: unknown): boolean =>
  !(
    v === undefined ||
    v === null ||
    v === false ||
    v === 0 ||
    v === "" ||
    (Array.isArray(v) && v.length === 0) ||
    (isRecord(v) && Object.keys(v).length === 0)
  );

/**
 * Whether ug's active workspace may be set up with a personal access token (`ug configure
 * --use-pat`). `ug mcp-proxy`, which both clients run, signs in that way whatever its --profile, so
 * an OAuth profile would not be used. A port of ug's read_state_file, current_workspace_key and
 * current_workspace_state (state_file.py): an unreadable or other-version file is no state, as in
 * ug. Text Node can't parse but Python's json may (it takes NaN and Infinity), or state ug itself
 * fails on, counts as unsafe.
 * shortcut: mirrors the state format (state_version 3) of the pinned ug; revisit when bumping it.
 */
function ugActiveWorkspaceUsesPat(): boolean {
  let text: string;
  try {
    text = fs.readFileSync(
      path.join(os.homedir(), ".ucode", "state.json"),
      "utf-8",
    );
  } catch {
    return false;
  }
  let full: unknown;
  try {
    full = JSON.parse(text);
  } catch {
    return true;
  }
  if (!isRecord(full) || full.state_version !== 3) return false;
  const current = full.current_workspace;
  if (typeof current !== "string" || !current) return false;
  const keyed = full.current_workspace_key;
  const workspaces = pyTruthy(full.workspaces) ? full.workspaces : {};
  const own = (k: string) =>
    isRecord(workspaces) && Object.hasOwn(workspaces, k)
      ? workspaces[k]
      : undefined;
  let key = current;
  if (
    typeof keyed === "string" &&
    (UG_WORKSPACE_KEY.exec(keyed)?.[1] ?? keyed) === current
  ) {
    key = keyed;
  } else {
    if (!isRecord(workspaces)) return true;
    const block = own(current);
    const aliased = isRecord(block) ? block.alias_of : undefined;
    if (typeof aliased === "string" && own(aliased) !== undefined)
      key = aliased;
  }
  const state = own(key);
  return isRecord(state) && pyTruthy(state.use_pat);
}

// The sign-ins ug can get a token for: `databricks auth token`, which covers only the OAuth profiles
// `databricks auth login` writes, and a profile's personal access token with --use-pat.
const UG_AUTH_TYPES = new Set(["databricks-cli", "pat"]);

// Pinned to the commit of the v0.2.8 release (a tag can be moved); bump it with ug releases.
const UG_INSTALL =
  "git+https://github.com/databricks/unity-gateway@73e0d197d0f454dae0b65e02f9b2d12665acae9b";

export function printNextSteps({
  fqn,
  host,
  profile,
  profileWorkspaceId,
  usePat,
  authType,
  configFile,
  workspaceId,
  hostType,
  envCredentials,
}: {
  fqn: string;
  host: string;
  /** A profile checked to reach this workspace, which the clients sign in with. */
  profile?: string;
  /** The workspace id the profile itself names, if any. */
  profileWorkspaceId?: string;
  /** The profile authenticates with a personal access token. */
  usePat?: boolean;
  /** How the profile signs in, as the CLI names it. */
  authType?: string;
  /** The Databricks config file the profile was checked in, when not the default one. */
  configFile?: string;
  workspaceId?: string;
  /** undefined: not proven either way. */
  hostType?: "unified" | "single";
  /** Environment variables the registration signed in with, which the clients don't get. */
  envCredentials?: string[];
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
  // Without a selector or a profile, ug falls back to the workspace and profile it has saved, so
  // the client setup is printed only when it reaches this workspace as a profile checked for it,
  // and only where credentials stay encrypted.
  const selector = hostType === "single" ? undefined : workspaceId;
  const login = shellLine([
    "databricks",
    "auth",
    "login",
    "--host",
    host,
    ...(selector ? ["--workspace-id", selector] : []),
  ]);
  // The clients run `databricks` for auth, outside this project: one in a project's node_modules/.bin
  // (or a relative PATH entry) is neither on their PATH nor something to write into their config.
  // Registration ran this same CLI, so the clients run the one that checked the profile.
  const databricks = findOnPath("databricks");
  const ug = findOnPath("ug");
  // The printed commands run that ug, not one a project shell finds first. Only a path every shell
  // runs unquoted goes in: PowerShell reads a quoted first word as a string, not a command.
  const ugCmd = ug && quote(ug) === ug ? ug : "ug";
  // Otherwise the bare name, with where to run it so that it finds that ug.
  const outsideProject =
    ug && ugCmd !== ug ? " in a terminal outside any project" : "";
  const withheld = !safeForCredentials(host)
    ? `${host} isn't served over https, so it would get your credentials unencrypted.`
    : !selector && hostType !== "single"
      ? `the workspace id could not be read and ${host} may serve several workspaces, so the setup could reach another one. Set DATABRICKS_WORKSPACE_ID, or workspace_id in your profile, and run the command again.`
      : envCredentials?.length
        ? `this run signed in with credentials from ${envCredentials.join(", ")}, which Claude Code and Claude Desktop don't get, so they would sign in as someone else. Unset ${envCredentials.length > 1 ? "them" : "it"} and run this command again with --profile <a profile for this workspace>.`
        : !databricks
          ? "the `databricks` CLI was found only in a project's node_modules/.bin or a relative PATH entry, which Claude Code and Claude Desktop don't run. Install it (https://docs.databricks.com/dev-tools/cli/install) and run this command again."
          : !profile
            ? `no Databricks CLI profile for this workspace was found, and both clients sign in with one. Create it with \`${login ?? "databricks auth login"}\`${configFile ? ` with DATABRICKS_CONFIG_FILE set to ${configFile}` : ""}, then run this command again with --profile <its name>.`
            : !authType || !UG_AUTH_TYPES.has(authType)
              ? `profile ${profile} signs in with ${authType ?? "an unknown auth type"}, and ug can get a token only for a profile from \`databricks auth login\` or one with a personal access token. Create one with \`${login ?? "databricks auth login"}\`${configFile ? ` with DATABRICKS_CONFIG_FILE set to ${configFile}` : ""}, then run this command again with --profile <its name>.`
              : !usePat && ugActiveWorkspaceUsesPat()
                ? `ug's saved state (~/.ucode/state.json) sets its active workspace to sign in with a personal access token, or can't be read here, and \`ug mcp-proxy\`, which both clients run, would sign in that way instead of with profile ${profile}. Switch ug with \`${shellLine([ugCmd, "configure", "--workspace", selector ? `${host}?o=${encodeURIComponent(selector)}` : host, "--profile", profile]) ?? `${ugCmd} configure --workspace <workspace URL> --profile <profile>`}\` (without --use-pat)${outsideProject}, then run this command again.`
                : undefined;
  if (withheld || !profile || !databricks) {
    console.log(
      `  3-4. The Claude Code and Claude Desktop setup is not printed: ${withheld}`,
    );
    return;
  }

  const ugWorkspace = selector
    ? `${host}?o=${encodeURIComponent(selector)}`
    : host;
  // Desktop starts with a minimal PATH; ug needs databricks for auth, but npx's short-lived shell PATH must not be copied.
  const PATH = [
    ...new Set([
      path.dirname(databricks),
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
          "--profile",
          profile,
          ...(usePat ? ["--use-pat"] : []),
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
    console.log(
      '  then set "command" below to the path `which ug` (`where ug` on Windows) prints in a terminal outside any project.\n',
    );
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
  // `ug mcp add --profile` saves that profile for the workspace (and signs in with OAuth); with
  // --workspace alone it would keep whichever profile ug has saved there. It reads the profile
  // from the config file of the shell it runs in, and keys the workspace by the profile's id.
  const notForClaudeCode = fqn.includes(",")
    ? `\`ug mcp add --names\` reads the comma in ${fqn} as a list of names.`
    : usePat
      ? `\`ug mcp add\` signs in with OAuth, and profile ${profile} uses a personal access token.`
      : configFile
        ? `\`ug mcp add\` reads the config file of the shell it runs in, and profile ${profile} is in ${configFile}.`
        : hostType !== "single" && profileWorkspaceId !== workspaceId
          ? `profile ${profile} names no workspace id, so ug couldn't select workspace ${workspaceId} with it. Add workspace_id = ${workspaceId} to the profile and run this command again.`
          : undefined;
  const add = shellLine([
    ugCmd,
    "mcp",
    "add",
    "--agents",
    "claude",
    "--profile",
    profile,
    "--names",
    fqn,
  ]);
  const configure = shellLine([
    ugCmd,
    "configure",
    "--workspace",
    ugWorkspace,
    "--profile",
    profile,
  ]);
  if (notForClaudeCode) {
    console.log(`     Not printed: ${notForClaudeCode}\n`);
  } else if (add && configure) {
    console.log(`     ${add}`);
    // ug mcp add refuses a workspace other than the one ug is set up for.
    console.log(
      "     If ug is set up for another workspace, switch first with:",
    );
    console.log(`     ${configure}${outsideProject ? "" : "\n"}`);
    if (outsideProject)
      console.log(
        `     Run both${outsideProject}, where \`ug\` is the one "command" names in step 4.\n`,
      );
  } else {
    console.log(
      "     Not printed: the profile or service name holds characters no quoting keeps literal in every shell. Run",
    );
    console.log(
      `     \`${ugCmd} mcp add --agents claude --profile <profile> --names <service name>\` with both quoted for your shell${outsideProject}.\n`,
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
}
