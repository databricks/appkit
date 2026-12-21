# `appkit builder` (proof of concept)

Continue an AppKit app between your machine and App Builder, in both directions.

```bash
npx @databricks/appkit builder push [app]   # this project → App Builder, opens the editor
npx @databricks/appkit builder pull <app>   # App Builder → this machine, checks out main
```

Common flags: `--profile <name>` (Databricks CLI profile; defaults to the one of the last
handoff), `--note "…"` (added to the handoff note), `--stop-session` (stop an active App
Builder session first) and `--force` (go ahead when both sides changed). `push` takes
`--space <name>` for a new app; `pull` takes `--include-session`.

Every API call goes through the `databricks` CLI, so its auth and profiles apply.

## What push does

1. If the project isn't a Git repo, creates one with a single commit of the files Git
   doesn't ignore, minus `.env*` (`.env.example` is kept), `node_modules` and build output.
2. Refuses if there are uncommitted changes, or if such a file is committed: the Git history
   is uploaded with the code.
3. For an existing app, refuses while an App Builder session is active (`--stop-session`
   stops it), downloads the app's Git history and refuses when both sides have commits
   since the last handoff (`--force` replaces App Builder's code and keeps its `main` as an
   `appkit-backup/…` branch here).
4. Commits `.appkit/handoff.md`, then uploads a clean copy of the repo (no remotes, no
   reflogs) to the app's `default_source_code_path` with `workspace import`, `.git`
   included. App Builder's `builder/<session-id>` branches are carried over.
5. Starts a session (`POST /api/2.0/apps/{app}/app-builder/sessions`, or
   `POST /api/2.0/apps/builder-sessions` to create the app and its first session; that
   first session scaffolds a template, so it is replaced and restarted), then prints and
   opens the workspace's editor page, `<host>/apps-v2/editor/<app>/<session-id>`.

## What pull does

1. Pulls into the current folder if its `.appkit/handoff.json` names the app, else into
   `./<app>`.
2. Refuses while a session is active (`--stop-session` stops it). Stopping a session can delete
   its branch, so it also refuses when that branch has commits not on `main`, unless
   `--include-session` takes them.
3. Downloads the app's `.git` with `workspace export-dir` and fetches it into a local repo
   (the downloaded config and hooks never run). The working tree there isn't
   authoritative: App Builder keeps the code in Git.
4. Warns when a `builder/<session-id>` branch has commits not on `main`; `--include-session`
   merges them.
5. Refuses when both sides have commits since the last handoff; `--force` takes App
   Builder's `main` and, if yours doesn't contain it, keeps yours as an `appkit-backup/…`
   branch.
6. Writes `.appkit/handoff.md` and prints `ask your coding agent to read .appkit/handoff.md`.

## Handoff files

- `.appkit/handoff.json`: app, last handoff commit, direction, profile. Local only: listed in
  `.git/info/exclude`.
- `.appkit/handoff.md`: commits and changed files since the last handoff, plus `--note`.
  Written without a model. A push commits it so App Builder's agent can read it.

## Limits of the PoC

- Uploads and downloads run one `databricks` process per file (export-dir is sequential).
- Changes App Builder makes between the download and a `--stop-session` are not seen.
- Only the files at `HEAD` are checked for `.env`, `node_modules` and build output.
- Apps whose source folder belongs to the app's service principal can't be read or written
  outside a session.

## Future shape: `databricks apps …`

The same flow fits the `databricks` CLI's apps group, where it would sit next to
`databricks apps deploy` and work for any app, not only AppKit ones:

| PoC | Later |
| --- | --- |
| `appkit builder push [app]` | `databricks apps builder push [APP_NAME] [--source-dir .]` |
| `appkit builder pull <app>` | `databricks apps builder pull APP_NAME [--target-dir DIR]` |
| session checks inside both commands | `databricks apps builder sessions list APP_NAME` and `… sessions stop APP_NAME SESSION_ID` |
| `--profile` | the CLI's own `-p/--profile` and auth |
| `.appkit/handoff.{json,md}` | `.databricks/handoff.{json,md}`, next to the bundle state |

What would change on the way:

- **Transport.** Replace the per-file `workspace import`/`export-dir` loop with one archive
  call, or with a Git endpoint on the app's repo (`git push`/`git fetch` against App
  Builder), so the history moves as a pack instead of as files.
- **Stopping a session.** A session stop that keeps its `builder/<session-id>` branch would
  remove the need to refuse `--stop-session` when the branch has unmerged commits.
- **Conflicts.** With a Git endpoint, "both sides moved" becomes an ordinary non-fast-forward
  push, and `pull` can merge instead of refusing.
- **Bundles.** `databricks.yml` could name the app, so neither command needs the app name.
- **AppKit.** `appkit builder` would become a thin alias that calls `databricks apps builder`
  and keeps only the AppKit-specific parts (the handoff note for the coding agent).
