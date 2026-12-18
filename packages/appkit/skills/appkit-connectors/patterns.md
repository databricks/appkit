# Connector patterns

## Repository browser

In the existing server entry, import `github` from `@databricks/appkit/beta` and include `github({ reads: ["searchRepositories", "getContents"] })` in the plugin list. Keep `server()`. Each plugin exposes a status check. Enabling a read makes its route accessible to all app viewers under their own identity.

```tsx
import { useConnector, useConnectorQuery } from "@databricks/appkit-ui/react/beta/connectors";

function RepoSearch({ query }: { query: string }) {
  const git = useConnector("github");
  const repos = useConnectorQuery(git.searchRepositories);
  const link = git.connectProps("popup");
  return (
    <section>
      <button disabled={git.checking} onClick={() => void git.refresh()}>Check GitHub</button>
      {link && <a {...link}>Connect GitHub</a>}
      {git.waiting && <button onClick={git.cancel}>Cancel sign-in check</button>}
      <button disabled={!query.trim() || git.waiting} onClick={() => void repos.run(query)}>Search</button>
      {repos.result.kind === "success" && repos.result.data.map(row =>
        <p key={row.link}>{row.owner}/{row.repo}</p>
      )}
    </section>
  );
}
```

Use the exported `ConnectorQueryState<T>` type from the same hooks entry point for a reusable result component. Narrow on `kind` before reading `data`.

Use one connector per service and share it between views. Add a query for `git.getContents`. On a repository click pass `{ owner, repo, path: "/" }`. For a directory, render `entries`, enable only `canOpen` rows and use each entry's exact `path`. For a file, display `text` in a preformatted block. Clear previous results when the selected repository changes.

For pagination use `searchRepositories` with `{ query, page }` or `listPullRequests` with `{ owner, repo, page }`. Pages start at 1, end at 100 and return at most ten rows. Enable these extra reads for a history or branch picker.

- `listBranches` takes `{ owner, repo, page }`. Render each `name` as text. Use its `sha` to browse a snapshot.
- `listCommits` takes `{ owner, repo, page, sha }`. Use `null` for the default branch or the complete hash from a branch. Each row has `subject`, `sha` and `link`.
- Pass `{ owner, repo, path, sha }` to `getContents` to open a snapshot. Keep that same hash while navigating folders. Omit it to follow the default branch. Reset pagination, path and results on a repository change.

## Other reads

| Plugin | Enable in reads | Pass to run |
| --- | --- | --- |
| github | listPullRequests | `{ owner, repo }` for open pull requests |
| googleDrive | listRecent | `null` for up to ten recent files |
| gmail | search | A search string. Handle unavailable messages separately. |
| googleCalendar | listEvents | `{ from, to }` with ISO timestamps and explicit offsets. Preserve all-day dates. |

For asana, box, microsoft365, powerBi, salesforce, slack, tableau and workiq the browser hook provides controls only. Use server-side `listTools()` to inspect available operations when authorized. Use `callTool` only for a reviewed read with a fixed name and strict input and output schemas. It requires a non-destructive read hint and an input schema. Check actual tool support before promising a feature.

## Sign-in and errors

Style the anchor returned by `connectProps("popup")` or choose `"tab"`. Spread all the props onto a native anchor so a blocked popup falls back to the link. Show a manual check and cancel option. The hook listens for return and refreshes metadata. A service may list tools before the provider has authorized a read. Label that state “Available”, and let the viewer retry a read.

Handle `state.kind === "error"` and query errors. For `needs_login`, offer the sign-in link. For `missing_viewer`, explain that the app needs user authorization. For `denied`, explain the missing access without retrying sign-in. For `invalid_input`, help correct the input. For `unavailable`, offer retry. Keep the UI and error wording specific to the user's task.
