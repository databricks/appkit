# Managed connectors

These beta plugins let an app use each viewer's managed MCP services in Unity Catalog. An app author can build a repository browser without setting up a separate GitHub OAuth application. A viewer who already has a suitable grant can reuse it. Other viewers authorize their own accounts.

## Add a connector

Enable user authorization with the `ai-gateway` scope and confirm that the workspace provides the requested service. The server uses AppKit's authenticated viewer context. Sign-in always opens on the HTTPS workspace. A compatible hosted runtime can route SDK calls through its own viewer proxy using short-lived handles. Only the runtime can resolve those handles. Leave host and proxy settings to the platform. Keep it behind the trusted Databricks Apps proxy. The app service principal cannot supply a missing viewer identity.

```ts
import { createApp, server } from "@databricks/appkit";
import { github, googleDrive } from "@databricks/appkit/beta";

const appkit = await createApp({
  plugins: [
    server(),
    github({ reads: ["searchRepositories", "getContents"] }),
    googleDrive({ reads: ["listRecent"] }),
  ],
});
```

The `reads` list controls which browser routes are published. With no reads, only the service check is mounted. Configuration alone makes no provider calls. The SDK never shares an MCP session between requests.

## Build a view

```tsx
import { useConnector, useConnectorQuery } from "@databricks/appkit-ui/react/beta/connectors";

function RecentFiles() {
  const drive = useConnector("googleDrive");
  const files = useConnectorQuery(drive.listRecent);
  const link = drive.connectProps("popup");
  return (
    <section>
      <button onClick={() => void drive.refresh()} disabled={drive.checking}>Check Drive</button>
      {link && <a {...link}>Connect Drive</a>}
      {drive.waiting && <button onClick={drive.cancel}>Cancel check</button>}
      <button onClick={() => void files.run(null)} disabled={drive.waiting}>Load files</button>
      {drive.state.kind === "error" && <p>Drive is unavailable. Check your access.</p>}
      {files.result.kind === "success" && files.result.data.map(file =>
        <a key={file.link} href={file.link}>{file.name}</a>
      )}
    </section>
  );
}
```

The link opens a popup on click and falls back to a new tab. Pass `"tab"` to prefer a tab. Returning to the app rechecks service metadata without replaying a read. Some services advertise tools before sign-in. A successful check means the service is available. A read can still return `needs_login` or `denied`. Handle `missing_viewer` by checking app user authorization.

## Server operations

Inside an authenticated request handler, call `appkit.asUser(req).github.getContents({ owner, repo, path: "/" })` to list a repository root. Server methods are independent of the browser route list. Validate user inputs and enforce any app-specific restrictions before calling a method. Use private, uncached responses.

| Plugin | Typed operations |
| --- | --- |
| github | searchRepositories, getContents, listBranches, listCommits, listPullRequests |
| googleDrive | listRecent |
| gmail | search |
| googleCalendar | listEvents |

### Browse a snapshot

Use a branch's commit hash to keep the same revision while navigating. Fetch each page on demand. Pages start at 1 and contain up to ten rows. Search accepts either a query string or `{ query, page }`. Pull requests accept `{ owner, repo }` or `{ owner, repo, page }`.

```ts
const git = appkit.asUser(req).github;
const branches = await git.listBranches({ owner, repo, page: 1 });
const branch = branches.find((item) => item.name === "main");
if (branch) {
  const { sha } = branch;
  const root = await git.getContents({ owner, repo, path: "/", sha });
  const history = await git.listCommits({ owner, repo, page: 1, sha });
}
```

Use `sha: null` with `listCommits` to follow the default branch. Commit rows expose the subject, hash and link. Render provider strings as plain text.

### Other services

These four plugins and `asana`, `box`, `microsoft365`, `powerBi`, `salesforce`, `slack`, `tableau` and `workiq` also expose server-only `listTools()` and `callTool({ name, input, arguments, output })`. Define the operation and Zod schemas in trusted server code. The output schema receives the MCP tool result envelope. A tool must advertise read-only behavior, omit destructive behavior and have an input schema. Annotations cannot replace authorization or a review of the tool's behavior. No generic browser endpoint is provided.

Coding agents can read the versioned skill in `node_modules/@databricks/appkit/skills/appkit-connectors/SKILL.md`. Point the agent at that file or register the directory with the agent's skill loader.

## Use the GitHub tool catalog

The GitHub plugin also ships generated inputs for the managed server's tools. Server methods are available independently of the browser `reads` list. Use a fixed tool name and project the fields your app needs.

```ts
import { parseConnectorResult, type GitHubToolInputs } from "@databricks/appkit/beta";
import { z } from "zod";

const input: GitHubToolInputs["list_releases"] = { owner, repo, perPage: 5 };
const git = appkit.asUser(req).github;
const response = await git.readTool("list_releases", input);
const releases = parseConnectorResult(response, z.array(z.object({ tag_name: z.string() })));
```

`readTool` returns a validated MCP envelope. A tool's input schema cannot describe its output. For JSON responses, `parseConnectorResult` uses structured content when present or decodes one JSON text block. Non-JSON content, such as embedded files, needs a dedicated adapter. Treat all provider data as untrusted. Avoid logging it.

### Writes

Writes are disabled by default. To support a specific action, register `github({ serverWrites: ["add_issue_comment"] })`. An authorized server handler can then call `appkit.asUser(req).github.writeTool("add_issue_comment", { owner, repo, issue_number, body })`. This registers no browser endpoint. The app must validate and authorize the change, protect against cross-site requests, and ask the viewer to confirm before submitting. A lost response can mean the write already succeeded. Check the provider before retrying.

The SDK checks the generated input schema and the server's current tool classification before dispatch. Tool annotations do not grant permission. Viewer authorization, provider permissions and the application's own access checks still apply.

### Other managed services

Use a reviewed local tool catalog with any connector. For example, import `toolSchemas` and `toolAccess` from a server module and call `appkit.asUser(req).googleDrive.bindTools({ toolSchemas, toolAccess })`. The result provides the same typed `readTool` and `writeTool` methods. Specify allowed write names on the plugin. Keep snapshots and schemas on the server.

To regenerate a catalog from a checkout of AppKit, save the provider's complete MCP `tools/list` response outside the repository. For multiple pages save the responses as an ordered JSON array. From the repository root run the following command with your own paths.

```sh
pnpm exec tsx tools/generate-github-tools.ts --generic /path/to/pages.json > /path/to/app/server/tools.ts
```

Review the diff and test representative responses before updating an app. Regenerate GitHub's built-in snapshot by omitting `--generic` and the output redirection. An unsupported constraint or incomplete pagination stops generation. A workspace can expose a smaller tool set than the snapshot.
