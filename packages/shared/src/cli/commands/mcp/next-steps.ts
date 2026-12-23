import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import pc from "picocolors";

import { encodeFqn } from "./databricks-cli";

/** picocolors, or plain text when stdout isn't a terminal or NO_COLOR is set. */
export const colors = () =>
  pc.createColors(process.stdout.isTTY === true && !process.env.NO_COLOR);

function findOnPath(cmd: string): string | undefined {
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    // npx puts every ancestor node_modules/.bin first: a dependency's bin is not the user's tool.
    // A relative entry would find whatever the current folder holds. Windows and macOS paths
    // ignore case, so Node_Modules is the same folder.
    if (
      !path.isAbsolute(dir) ||
      dir.split(/[\\/]/).some((part) => part.toLowerCase() === "node_modules")
    )
      continue;
    const candidate = path.join(
      dir,
      cmd + (process.platform === "win32" ? ".exe" : ""),
    );
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      if (fs.statSync(candidate).isFile()) return candidate;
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
 * Whether ug may sign in with a personal access token (`ug configure --use-pat`) instead of the
 * checked OAuth profile. `ug mcp-proxy`, which Claude Code runs, takes that mode from ug's active
 * workspace whatever its --profile, and `ug configure` and `ug mcp add` keep the mode saved for the
 * workspace they select unless told otherwise. So both this workspace's saved block (its bare host
 * or `host?w=<id>` key, and what it aliases) and the active one count. The active one is found as
 * ug's read_state_file, current_workspace_key and current_workspace_state (state_file.py) do: an
 * unreadable or other-version file is no state, as in ug. Text Node can't parse but Python's json
 * may (it takes NaN and Infinity), or state ug itself fails on, counts as unsafe.
 * shortcut: mirrors the state format (state_version 3) of the pinned ug; revisit when bumping it.
 */
function ugSavesPatMode(host: string, workspaceId?: string): boolean {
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
  const workspaces = pyTruthy(full.workspaces) ? full.workspaces : {};
  // ug looks workspaces up by key, and fails on a value that isn't an object.
  if (!isRecord(workspaces)) return true;
  const own = (k: string) =>
    Object.hasOwn(workspaces, k) ? workspaces[k] : undefined;
  const usesPat = (k: string) => {
    const block = own(k);
    if (!isRecord(block)) return false;
    if (pyTruthy(block.use_pat)) return true;
    const aliased = typeof block.alias_of === "string" && own(block.alias_of);
    return isRecord(aliased) && pyTruthy(aliased.use_pat);
  };
  const targets = [
    host,
    ...(workspaceId ? [`${host}?w=${workspaceId}`] : []),
  ].map((k) => k.toLowerCase());
  if (
    Object.keys(workspaces).some(
      (k) => targets.includes(k.toLowerCase()) && usesPat(k),
    )
  )
    return true;
  const current = full.current_workspace;
  if (typeof current !== "string" || !current) return false;
  const keyed = full.current_workspace_key;
  let key = current;
  if (
    typeof keyed === "string" &&
    (UG_WORKSPACE_KEY.exec(keyed)?.[1] ?? keyed) === current
  ) {
    key = keyed;
  } else {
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
  /** A profile checked to reach this workspace, which Claude Code signs in with. */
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
  /** Environment variables the registration signed in with, which Claude Code doesn't get. */
  envCredentials?: string[];
}): void {
  const c = colors();
  const step = (n: number, title: string, note?: string) =>
    console.log(
      `  ${c.cyan(String(n))}  ${c.bold(title)}${note ? ` ${c.dim(note)}` : ""}`,
    );
  const gatewayUrl = `${host}/ai-gateway/mcp-services/${encodeFqn(fqn)}`;
  const loginUrl = `${host}/mcp-service-login?name=${encodeURIComponent(fqn)}${workspaceId ? `&o=${encodeURIComponent(workspaceId)}` : ""}`;
  console.log(`\n${c.bold("Next steps")}\n`);
  // The sign-in page takes credentials: like step 3, only over TLS or on this machine.
  const plainHttp = safeForCredentials(host)
    ? undefined
    : `${host} isn't served over https, so it would get your credentials unencrypted.`;
  step(1, "Sign in", "(each user, once)");
  console.log(
    plainHttp ? `     Not printed: ${plainHttp}\n` : `     ${loginUrl}\n`,
  );
  step(2, "Use it from Genie One or a connector");
  console.log(`     ${gatewayUrl}\n`);
  step(3, "Add it to Claude Code");

  // Fail closed: drop ug's selector (`?o=`) only for a host proven to serve just the registered
  // workspace, which ug keys without `?o=`. Without a selector or a profile, ug falls back to the
  // workspace and profile it has saved, so the setup is printed only when it reaches this
  // workspace as a profile checked for it, and only where credentials stay encrypted.
  const selector = hostType === "single" ? undefined : workspaceId;
  const login = shellLine([
    "databricks",
    "auth",
    "login",
    "--host",
    host,
    ...(selector ? ["--workspace-id", selector] : []),
  ]);
  const inConfigFile = configFile
    ? ` with DATABRICKS_CONFIG_FILE set to ${configFile}`
    : "";
  // `ug mcp add --profile` saves that profile for the workspace (and signs in with OAuth); with
  // --workspace alone it would keep whichever profile ug has saved there. It reads the profile
  // from the config file of the shell it runs in, and keys the workspace by the profile's id.
  const add =
    profile &&
    shellLine([
      "ug",
      "mcp",
      "add",
      "--agents",
      "claude",
      "--profile",
      profile,
      "--names",
      fqn,
    ]);
  const configure =
    profile &&
    shellLine([
      "ug",
      "configure",
      "--workspace",
      selector ? `${host}?o=${encodeURIComponent(selector)}` : host,
      "--profile",
      profile,
    ]);
  const withheld = plainHttp
    ? plainHttp
    : !selector && hostType !== "single"
      ? `the workspace id could not be read and ${host} may serve several workspaces, so the setup could reach another one. Set DATABRICKS_WORKSPACE_ID, or workspace_id in your profile, and run the command again.`
      : envCredentials?.length
        ? `this run signed in with credentials from ${envCredentials.join(", ")}, which Claude Code doesn't get, so it would sign in as someone else. Unset ${envCredentials.length > 1 ? "them" : "it"} and run this command again with --profile <a profile for this workspace>.`
        : // Claude Code runs `ug mcp-proxy`, which runs `databricks` from its own PATH, outside this project.
          !findOnPath("databricks")
          ? "the `databricks` CLI was found only in a project's node_modules/.bin or a relative PATH entry, which Claude Code doesn't run. Install it (https://docs.databricks.com/dev-tools/cli/install) and run this command again."
          : !profile
            ? `no Databricks CLI profile for this workspace was found, and ug signs in with one. Create it with \`${login ?? "databricks auth login"}\`${inConfigFile}, then run this command again with --profile <its name>.`
            : !authType || !UG_AUTH_TYPES.has(authType)
              ? `profile ${profile} signs in with ${authType ?? "an unknown auth type"}, and ug can get a token only for a profile from \`databricks auth login\` or one with a personal access token. Create one with \`${login ?? "databricks auth login"}\`${inConfigFile}, then run this command again with --profile <its name>.`
              : !usePat && ugSavesPatMode(host, workspaceId)
                ? `ug's saved state (~/.ucode/state.json) sets this workspace or ug's active one to sign in with a personal access token, or can't be read here, so Claude Code would sign in that way instead of with profile ${profile}. Switch ug with \`${configure || "ug configure --workspace <workspace URL> --profile <profile>"}\` (without --use-pat), then run this command again.`
                : fqn.includes(",")
                  ? `\`ug mcp add --names\` reads the comma in ${fqn} as a list of names.`
                  : usePat
                    ? `\`ug mcp add\` signs in with OAuth, and profile ${profile} uses a personal access token.`
                    : configFile
                      ? `\`ug mcp add\` reads the config file of the shell it runs in, and profile ${profile} is in ${configFile}.`
                      : hostType !== "single" &&
                          profileWorkspaceId !== workspaceId
                        ? `profile ${profile} names no workspace id, so ug couldn't select workspace ${workspaceId} with it. Add workspace_id = ${workspaceId} to the profile and run this command again.`
                        : !add || !configure
                          ? "the profile or service name holds characters no quoting keeps literal in every shell. Run `ug mcp add --agents claude --profile <profile> --names <service name>` with both quoted for your shell."
                          : undefined;
  // Needed for step 3 whatever holds it back now.
  const ugHint = findOnPath("ug")
    ? undefined
    : `     ${c.dim(`ug not on PATH? Install it with: uv tool install ${UG_INSTALL}`)}`;
  if (withheld || !add || !configure) {
    console.log(`     Not printed: ${withheld}`);
    if (ugHint) console.log(ugHint);
    return;
  }
  console.log(`     ${c.dim("$")} ${add}`);
  // ug mcp add refuses a workspace other than the one ug is set up for.
  console.log(
    `     ${c.dim(`ug set up for another workspace? Run first: ${configure}`)}`,
  );
  if (selector && !hostType) {
    console.log(
      `     ${c.dim(`Could not confirm that ${host} serves only workspace ${selector}; if it does, drop ?o=${selector} from that command.`)}`,
    );
  }
  if (ugHint) console.log(ugHint);
}
