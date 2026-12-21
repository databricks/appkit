import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { Command } from "commander";

import { workspaceHost } from "../mcp/databricks-cli";
import {
  bothSidesMoved,
  type HandoffNote,
  isNeverUploaded,
  NOTE_FILE,
  readState,
  renderNote,
  STATE_FILE,
  writeState,
} from "./handoff";
import {
  createAppWithSession,
  createSession,
  defaultSpace,
  downloadDir,
  findApp,
  isActive,
  listSessions,
  type Remote,
  replaceDir,
  type Session,
  stopSession,
  waitForActive,
  waitForSourcePath,
} from "./remote";

interface Options {
  profile?: string;
  note?: string;
  stopSession?: boolean;
  force?: boolean;
  space?: string;
  includeSession?: boolean;
}

// Where a pull or push keeps App Builder's branches while comparing; removed afterwards.
const REMOTE_NS = "refs/appkit/builder";

function git(cwd: string, args: string[], input?: string): string {
  try {
    return execFileSync("git", args, {
      cwd,
      input,
      encoding: "utf-8",
      maxBuffer: 256 * 1024 * 1024,
      stdio: ["pipe", "pipe", "pipe"],
    }).trimEnd();
  } catch (err: any) {
    const out = `${err.stderr ?? ""}${err.stdout ?? ""}`.trim();
    throw new Error(
      `git ${args.join(" ")} failed${out ? `:\n${out}` : `: ${err.message}`}`,
    );
  }
}

function tryGit(cwd: string, args: string[]): string | undefined {
  try {
    return git(cwd, args);
  } catch {
    return undefined;
  }
}

const gitOk = (cwd: string, args: string[]) => tryGit(cwd, args) !== undefined;
const rev = (cwd: string, ref: string) =>
  tryGit(cwd, ["rev-parse", "-q", "--verify", `${ref}^{commit}`]);
const mergeBase = (cwd: string, a: string, b: string) =>
  tryGit(cwd, ["merge-base", a, b]);
const containsIn = (cwd: string) => (a: string, b: string) =>
  gitOk(cwd, ["merge-base", "--is-ancestor", b, a]);

/** Uncommitted changes a handoff would leave behind or overwrite; only the handoff files and untracked never-uploaded files don't count. */
export function assertClean(root: string) {
  const entries = git(root, [
    "status",
    "--porcelain=v1",
    "-z",
    "--untracked-files=all",
  ]).split("\0");
  const dirty: string[] = [];
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if (!e) continue;
    const p = e.slice(3);
    // A rename's source follows as the next entry; either side makes the tree dirty.
    if (e[0] === "R" || e[0] === "C") dirty.push(p, entries[++i]);
    else if (p === NOTE_FILE || p === STATE_FILE) continue;
    else if (!(e.startsWith("??") && isNeverUploaded(p))) dirty.push(p);
  }
  if (dirty.length) {
    throw new Error(
      `Commit or stash your changes first:\n${dirty
        .slice(0, 10)
        .map((p) => `  ${p}`)
        .join(
          "\n",
        )}${dirty.length > 10 ? `\n  … and ${dirty.length - 10} more` : ""}`,
    );
  }
}

/** Keeps the handoff state out of Git without touching the project's `.gitignore`. */
function excludeState(root: string) {
  // Relative to root, or absolute in a worktree or with a separate Git dir.
  const file = path.resolve(
    root,
    git(root, ["rev-parse", "--git-path", "info/exclude"]),
  );
  const current = fs.existsSync(file) ? fs.readFileSync(file, "utf-8") : "";
  if (!current.split("\n").includes(`/${STATE_FILE}`)) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(
      file,
      `${current && !current.endsWith("\n") ? "\n" : ""}/${STATE_FILE}\n`,
    );
  }
}

/** A project that isn't a Git repo gets one, with a single commit of the files a push may upload. */
function ensureRepo(root: string) {
  if (gitOk(root, ["rev-parse", "--is-inside-work-tree"])) {
    if (git(root, ["rev-parse", "--show-toplevel"]) !== fs.realpathSync(root)) {
      throw new Error("Run this from the root of the project's Git repo.");
    }
    if (!rev(root, "HEAD")) throw new Error("The Git repo has no commits yet.");
    return;
  }
  git(root, ["init", "-q", "-b", "main"]);
  excludeState(root);
  const files = git(root, ["ls-files", "-z", "--others", "--exclude-standard"])
    .split("\0")
    .filter((f) => f && !isNeverUploaded(f));
  if (!files.length) throw new Error("Nothing to push: the project is empty.");
  git(
    root,
    ["add", "--pathspec-from-file=-", "--pathspec-file-nul"],
    `${files.join("\0")}\0`,
  );
  git(root, ["commit", "-q", "-m", "Initial commit"]);
  console.log(`Created a Git repo with one commit of ${files.length} files.`);
}

/** The whole history of HEAD is uploaded, so no commit in it may hold a `.env`, `node_modules` or build output. */
export function assertUploadable(root: string) {
  const touched = git(root, [
    "log",
    "-z",
    "--format=",
    "--name-only",
    "--no-renames",
    "HEAD",
  ]).split("\0");
  const blocked = [...new Set(touched)].filter((f) => f && isNeverUploaded(f));
  if (blocked.length) {
    throw new Error(
      `These files are in the Git history and would be uploaded with it; rewrite the history without them (for example with git filter-repo):\n${blocked
        .slice(0, 10)
        .map((p) => `  ${p}`)
        .join("\n")}`,
    );
  }
}

/**
 * Downloads the app's Git history and fetches main and the session branches into REMOTE_NS. A
 * refetch keeps refs the download no longer has, such as the branch of a session just stopped.
 */
async function fetchRemote(
  r: Remote,
  root: string,
  sourcePath: string,
  refetch = false,
) {
  if (!refetch) dropRemoteRefs(root);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "appkit-builder-"));
  try {
    console.log("Downloading the app's Git history from the workspace…");
    await downloadDir(r, `${sourcePath}/.git`, path.join(tmp, ".git"));
    // Fetch only: the downloaded repo's config and hooks never run here.
    git(root, [
      "fetch",
      "-q",
      "--no-tags",
      tmp,
      `+refs/heads/main:${REMOTE_NS}/main`,
      `+refs/heads/builder/*:${REMOTE_NS}/session/*`,
    ]);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function dropRemoteRefs(root: string) {
  const refs = git(root, ["for-each-ref", "--format=%(refname)", REMOTE_NS]);
  for (const ref of refs.split("\n").filter(Boolean))
    git(root, ["update-ref", "-d", ref]);
}

/** Session branches with commits that aren't on App Builder's main. */
function sessionsAhead(root: string, sessions: Session[], main: string) {
  return sessions.flatMap((s) => {
    const tip = rev(root, `${REMOTE_NS}/session/${s.session_id}`);
    if (!tip) return [];
    const commits = git(root, ["log", "--format=%h %s", `${main}..${tip}`])
      .split("\n")
      .filter(Boolean);
    return commits.length ? [{ session: s, tip, commits }] : [];
  });
}

function stopActive(o: Options, active: Session[]) {
  if (active.length && !o.stopSession) {
    throw new Error(
      `An App Builder session is active (${active.map((s) => s.session_id).join(", ")}). Close it in App Builder, or rerun with --stop-session.`,
    );
  }
}

function backupBranch(root: string, name: string, commit: string) {
  const branch = `appkit-backup/${name}-${commit.slice(0, 8)}`;
  git(root, ["branch", "-f", branch, commit]);
  return branch;
}

function note(
  root: string,
  base: string | undefined,
  head: string,
  n: Pick<HandoffNote, "direction" | "app" | "note">,
): string {
  const range = base ? `${base}..${head}` : head;
  const commits = git(root, ["log", "--format=%H%x09%s", range])
    .split("\n")
    .filter(Boolean)
    .map((l) => {
      const [sha, ...subject] = l.split("\t");
      return { sha, subject: subject.join("\t") };
    });
  const files = (
    base
      ? git(root, ["diff", "--name-status", "--no-renames", base, head])
      : git(root, ["ls-tree", "-r", "--name-only", head]).replace(/^/gm, "A\t")
  )
    .split("\n")
    .filter(Boolean)
    .map((l) => {
      const [status, ...p] = l.split("\t");
      return { status, path: p.join("\t") };
    })
    .filter((f) => !f.path.startsWith(".appkit/"));
  const text = renderNote({
    ...n,
    from: base,
    to: head,
    commits,
    files,
  });
  fs.mkdirSync(path.join(root, ".appkit"), { recursive: true });
  fs.writeFileSync(path.join(root, NOTE_FILE), text);
  return text;
}

function openUrl(url: string) {
  const [cmd, args] =
    process.platform === "darwin"
      ? ["open", [url]]
      : process.platform === "win32"
        ? ["cmd", ["/c", "start", "", url]]
        : ["xdg-open", [url]];
  try {
    spawn(cmd, args, { stdio: "ignore", detached: true })
      .on("error", () => {})
      .unref();
  } catch {
    // No browser here: the link is printed above.
  }
}

/** App names are lowercase letters, digits and hyphens, at most 30 characters. */
const appNameFrom = (dir: string) =>
  path
    .basename(dir)
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 30)
    .replace(/-+$/, "");

async function push(appArg: string | undefined, o: Options) {
  const root = process.cwd();
  const state = readState(root);
  const app = appArg ?? state?.app ?? appNameFrom(root);
  if (!app) throw new Error("Pass the app name: appkit builder push <app>.");
  const r: Remote = { profile: o.profile ?? state?.profile };

  ensureRepo(root);
  excludeState(root);
  assertClean(root);
  assertUploadable(root);
  const local = git(root, ["rev-parse", "HEAD"]);

  const existing = await findApp(r, app);
  let sourcePath = existing?.default_source_code_path;
  if (existing && !sourcePath)
    throw new Error(`App ${app} has no source folder.`);
  let base =
    state?.app === app && rev(root, state.commit) ? state.commit : undefined;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "appkit-builder-"));
  try {
    if (existing && sourcePath) {
      const sessions = await listSessions(r, app);
      const active = sessions.filter(isActive);
      stopActive(o, active);
      await fetchRemote(r, root, sourcePath);
      const remoteMain = rev(root, `${REMOTE_NS}/main`);
      const ahead = remoteMain ? sessionsAhead(root, sessions, remoteMain) : [];
      base ??= remoteMain && mergeBase(root, local, remoteMain);
      const contains = containsIn(root);
      // Session branches are carried over below; App Builder's main would be replaced.
      const behind = !!remoteMain && !contains(local, remoteMain);
      const moved = bothSidesMoved(
        base,
        local,
        [...(remoteMain ? [remoteMain] : []), ...ahead.map((a) => a.tip)],
        contains,
      );
      if ((behind || moved) && !o.force) {
        throw new Error(
          moved
            ? `Both sides have commits since the last handoff${base ? ` (${base.slice(0, 8)})` : ""}. Pull first, or rerun with --force to replace App Builder's code with yours (a main it has and you don't is kept here as a backup branch).`
            : "App Builder's main has commits this repo doesn't have. Pull first, or rerun with --force to replace them (they are kept here as a backup branch).",
        );
      }
      if (behind && remoteMain) {
        console.log(
          `Kept App Builder's main as branch ${backupBranch(root, "builder-main", remoteMain)}.`,
        );
      }
      for (const s of active) {
        console.log(`Stopping App Builder session ${s.session_id}…`);
        await stopSession(r, app, s.session_id);
      }
      // Commits made between the download and the stop ride along too.
      if (active.length) await fetchRemote(r, root, sourcePath, true);
    }

    note(root, base, local, { direction: "push", app, note: o.note });
    git(root, ["add", "-f", NOTE_FILE]);
    if (!gitOk(root, ["diff", "--cached", "--quiet", "--", NOTE_FILE])) {
      git(root, [
        "commit",
        "-q",
        "-m",
        "chore: appkit builder handoff",
        "--",
        NOTE_FILE,
      ]);
    }
    const head = git(root, ["rev-parse", "HEAD"]);

    // A clean copy holding only HEAD's history and App Builder's session branches: no remote
    // (App Builder rebuilds a repo that has one), no other local branches, no reflogs.
    const carried = git(root, [
      "for-each-ref",
      "--format=%(refname)",
      `${REMOTE_NS}/session/`,
    ])
      .split("\n")
      .filter(Boolean);
    const staging = path.join(tmp, "src");
    git(tmp, ["init", "-q", "-b", "main", "--template=", staging]);
    // unpackLimit=1 keeps the history in one pack: far fewer files to upload than loose objects.
    git(staging, [
      "-c",
      "fetch.unpackLimit=1",
      "fetch",
      "-q",
      "--no-tags",
      "--update-head-ok",
      root,
      "HEAD:refs/heads/main",
      ...carried.map(
        (ref) =>
          `+${ref}:refs/heads/builder/${ref.slice(`${REMOTE_NS}/session/`.length)}`,
      ),
    ]);
    git(staging, ["reset", "-q", "--hard", "main"]);
    for (const f of ["logs", "FETCH_HEAD", "ORIG_HEAD"])
      fs.rmSync(path.join(staging, ".git", f), {
        recursive: true,
        force: true,
      });

    let session: Session;
    if (!sourcePath) {
      const space = o.space ?? (await defaultSpace(r));
      console.log(`Creating app ${app} in space ${space}…`);
      session = await createAppWithSession(r, app, space);
      // The first session scaffolds a template into the source folder; replace it, then restart the session.
      await waitForActive(r, app, session.session_id);
      sourcePath = await waitForSourcePath(r, app);
      await stopSession(r, app, session.session_id);
    }
    console.log(`Uploading the project to ${sourcePath}…`);
    try {
      const count = await replaceDir(r, staging, sourcePath);
      console.log(`Uploaded ${count} files, Git history included.`);
    } catch (err) {
      const kept = carried
        .map((ref) => git(root, ["rev-parse", ref]))
        .filter((tip) => !containsIn(root)(head, tip))
        .map((tip) => backupBranch(root, "builder-session", tip));
      throw new Error(
        `The upload failed partway, so the app's source folder is incomplete: rerun the push.${kept.length ? ` App Builder's session branches are kept here: ${kept.join(", ")}.` : ""}\n${(err as Error).message}`,
      );
    }
    console.log("Starting an App Builder session…");
    session = await createSession(r, app);
    session = await waitForActive(r, app, session.session_id);
    writeState(root, {
      app,
      commit: head,
      direction: "push",
      at: new Date().toISOString(),
      profile: r.profile,
    });
    console.log(`\nPushed ${head.slice(0, 8)} to App Builder app ${app}.`);
    // The workspace's editor page; the session's own editor_url is the runtime that page embeds.
    const editor = `${await workspaceHost(r.profile)}/apps-v2/editor/${encodeURIComponent(app)}/${encodeURIComponent(session.session_id)}`;
    console.log(`Editor: ${editor}`);
    openUrl(editor);
  } finally {
    dropRemoteRefs(root);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function pull(app: string, o: Options) {
  const cwdState = readState(process.cwd());
  const root =
    cwdState?.app === app ? process.cwd() : path.resolve(process.cwd(), app);
  const fresh = !fs.existsSync(path.join(root, ".git"));
  if (fresh && fs.existsSync(root) && fs.readdirSync(root).length) {
    throw new Error(
      `${root} exists and isn't this app's project; move it away or pull from inside the project.`,
    );
  }
  const state = fresh ? undefined : readState(root);
  if (!fresh && state?.app !== app) {
    throw new Error(
      `${root} is a Git repo that was not handed off with ${app}; pull from inside the project.`,
    );
  }
  const r: Remote = { profile: o.profile ?? state?.profile };

  const existing = await findApp(r, app);
  if (!existing) throw new Error(`App ${app} not found.`);
  const sourcePath = existing.default_source_code_path;
  if (!sourcePath) throw new Error(`App ${app} has no source folder.`);
  const sessions = await listSessions(r, app);
  const active = sessions.filter(isActive);
  stopActive(o, active);

  const createdRoot = !fs.existsSync(root);
  if (fresh) {
    fs.mkdirSync(root, { recursive: true });
    git(root, ["init", "-q", "-b", "main"]);
  } else {
    assertClean(root);
  }
  excludeState(root);
  let stopped = false;
  let ahead: ReturnType<typeof sessionsAhead> = [];
  try {
    await fetchRemote(r, root, sourcePath);
    let remoteMain = rev(root, `${REMOTE_NS}/main`);
    if (!remoteMain) throw new Error(`App ${app} has no main branch yet.`);
    ahead = sessionsAhead(root, sessions, remoteMain);
    for (const a of ahead) {
      console.log(
        `\nWarning: session branch builder/${a.session.session_id} has ${a.commits.length} commit(s) not on main${o.includeSession ? " (including them)" : "; rerun with --include-session to include them"}:\n${a.commits.map((c) => `  ${c}`).join("\n")}`,
      );
    }
    const lost = ahead.filter((a) => active.includes(a.session));
    if (lost.length && !o.includeSession) {
      throw new Error(
        "Stopping the session can delete its branch and those commits with it: rerun with --include-session to take them.",
      );
    }

    // main is what a pull updates, whichever branch is checked out.
    const local = fresh
      ? undefined
      : (rev(root, "refs/heads/main") ?? git(root, ["rev-parse", "HEAD"]));
    const contains = containsIn(root);
    const incoming = [
      remoteMain,
      ...(o.includeSession ? ahead.map((a) => a.tip) : []),
    ];
    const base =
      state && rev(root, state.commit)
        ? state.commit
        : local && mergeBase(root, local, remoteMain);
    if (local && bothSidesMoved(base, local, incoming, contains) && !o.force) {
      throw new Error(
        `Both sides have commits since the last handoff${base ? ` (${base.slice(0, 8)})` : ""}. Push first, or rerun with --force to take App Builder's code (if your main has to give way, it is kept as a backup branch).`,
      );
    }

    for (const s of active) {
      console.log(`Stopping App Builder session ${s.session_id}…`);
      stopped = true;
      await stopSession(r, app, s.session_id);
    }
    if (active.length) {
      // Catch commits made between the download and the stop.
      await fetchRemote(r, root, sourcePath, true);
      remoteMain = rev(root, `${REMOTE_NS}/main`) ?? remoteMain;
      ahead = sessionsAhead(root, sessions, remoteMain);
      if (!o.includeSession) {
        for (const a of ahead.filter((x) => active.includes(x.session))) {
          console.log(
            `Session ${a.session.session_id} committed while stopping; kept as branch ${backupBranch(root, "builder-session", a.tip)}.`,
          );
        }
      }
    }

    if (!local) {
      git(root, ["checkout", "-q", "-B", "main", remoteMain]);
    } else {
      // The note is rewritten below; a copy left by the last pull must not block the update.
      if (gitOk(root, ["cat-file", "-e", `HEAD:${NOTE_FILE}`]))
        git(root, ["checkout", "-q", "HEAD", "--", NOTE_FILE]);
      else fs.rmSync(path.join(root, NOTE_FILE), { force: true });
      git(
        root,
        rev(root, "refs/heads/main")
          ? ["checkout", "-q", "main"]
          : ["checkout", "-q", "-b", "main"],
      );
      const mine = git(root, ["rev-parse", "HEAD"]);
      if (contains(remoteMain, mine)) {
        git(root, ["merge", "-q", "--ff-only", remoteMain]);
      } else if (!contains(mine, remoteMain)) {
        console.log(
          `Kept your main as branch ${backupBranch(root, "local-main", mine)}.`,
        );
        // Unlike reset --hard, checkout refuses to overwrite untracked files.
        git(root, ["checkout", "-q", "-B", "main", remoteMain]);
      }
    }
    if (o.includeSession) {
      for (const a of ahead) {
        try {
          git(root, [
            "merge",
            "-q",
            "-m",
            `Merge App Builder session ${a.session.session_id}`,
            a.tip,
          ]);
        } catch (err) {
          gitOk(root, ["merge", "--abort"]);
          throw new Error(
            `Could not merge session branch builder/${a.session.session_id} into main; merge ${a.tip.slice(0, 8)} yourself.\n${(err as Error).message}`,
          );
        }
      }
    }
  } catch (err) {
    // A stopped session's branch may be gone from the workspace, so its commits stay here.
    const kept = stopped
      ? ahead.map((a) => backupBranch(root, "builder-session", a.tip))
      : [];
    if (kept.length) {
      console.log(
        `App Builder's session commits are kept as ${kept.join(", ")}.`,
      );
    } else if (fresh) {
      // Leave the folder as it was, so the pull can simply be rerun.
      for (const f of fs.readdirSync(root))
        fs.rmSync(path.join(root, f), { recursive: true, force: true });
      if (createdRoot) fs.rmdirSync(root);
    }
    throw err;
  } finally {
    if (fs.existsSync(path.join(root, ".git"))) dropRemoteRefs(root);
  }

  const head = git(root, ["rev-parse", "HEAD"]);
  note(
    root,
    state?.commit && rev(root, state.commit) ? state.commit : undefined,
    head,
    {
      direction: "pull",
      app,
      note: o.note,
    },
  );
  writeState(root, {
    app,
    commit: head,
    direction: "pull",
    at: new Date().toISOString(),
    profile: r.profile,
  });
  console.log(
    `\nPulled App Builder app ${app} into ${root} (main at ${head.slice(0, 8)}).`,
  );
  console.log(`Next: ask your coding agent to read ${NOTE_FILE}`);
}

const shared = (c: Command) =>
  c
    .option(
      "--profile <profile>",
      "Databricks CLI profile (default: the one of the last handoff)",
    )
    .option("--note <text>", `Text to add to ${NOTE_FILE}`)
    .option("--stop-session", "Stop an active App Builder session first")
    .option(
      "--force",
      "Proceed when both sides have commits since the last handoff",
    );

const pushCommand = shared(
  new Command("push")
    .description(
      "Continue this project in App Builder: upload it with its Git history and open the editor",
    )
    .argument(
      "[app]",
      "App name (default: the app of the last handoff, else the folder name)",
    )
    .option(
      "--space <space>",
      "App space for a new app (default: the workspace's default space)",
    ),
).action((app: string | undefined, o: Options) => push(app, o));

const pullCommand = shared(
  new Command("pull")
    .description(
      "Continue an App Builder app here: download it with its Git history and check out main",
    )
    .argument("<app>", "App name")
    .option(
      "--include-session",
      "Also take the session branch's commits that aren't on main",
    ),
).action((app: string, o: Options) => pull(app, o));

/** Proof of concept: hand an app back and forth between this machine and App Builder. */
export const builderCommand = new Command("builder")
  .description(
    "Move an app between this machine and App Builder (proof of concept)",
  )
  .addCommand(pushCommand)
  .addCommand(pullCommand);
