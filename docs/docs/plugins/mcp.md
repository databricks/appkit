---
sidebar_position: 18
---

# MCP server plugin

<!-- AUTO-GENERATED: stability-banner-start -->
:::warning Beta plugin
This plugin is currently **beta**. APIs may change between minor releases. Import from `@databricks/appkit/beta`. See [Plugin Stability Tiers](./stability.md).
:::
<!-- AUTO-GENERATED: stability-banner-end -->

The beta MCP plugin serves selected AppKit tools on `/mcp` using stateless
streamable HTTP. Register the App as a Unity Catalog MCP Service behind Unity
Gateway.

:::danger Governance
Calls made directly to `/mcp` skip Unity Gateway's governance until blocking
direct calls exists. Restrict access to the App accordingly.
:::

## Discover from `server/mcp/`

`mcp()` with no `tools` loads its server from `server/mcp/`, the way
`agents()` finds `server/agents/`:

```
server/mcp/
  mcp.md            # frontmatter + instructions
  tools/
    whoami.ts       # served as "whoami"
```

```ts
import {
  analytics,
  createApp,
  files,
  genie,
  lakebase,
  server,
} from "@databricks/appkit";
import { mcp } from "@databricks/appkit/beta";

await createApp({
  plugins: [
    server(),
    analytics(),
    files({ volumes: { uploads: {} } }),
    lakebase(),
    genie({ spaces: { sales: "space-id" } }),
    mcp(),
  ],
});
```

```md
---
name: sales
allowedOrigins: [https://portal.example.com]
tools:
  - plugin:genie                                 # read tools only
  - plugin:files: [uploads.read, uploads.upload] # named tools, writes allowed
  - plugin:lakebase: { prefix: db., runAs: app }
queries: [top_customers, my_orders]
---

Answer questions about sales. Use `query.top_customers` for rankings.
```

| Frontmatter | Description |
|---|---|
| `name` | Server name in `serverInfo`. Required here or in `mcp({ name })`. |
| `description` | Server description in `serverInfo`. Defaults to the app's name (`DATABRICKS_APP_NAME`). |
| `allowedOrigins` | Cross-origin browser origins to accept. |
| `tools` | Plugin toolkits, in the agents syntax: `plugin:<name>`, `plugin:<name>: [tool, ...]` (sugar for `only`), or `plugin:<name>: { only, except, prefix, rename, runAs }`. Only `plugin:` entries are allowed. |
| `queries` | Named analytics queries to serve, as `plugins.analytics.queries({ only })`. Requires the analytics plugin. |

The markdown body becomes the `instructions` returned by `initialize`. An
empty body sends none.

Each file in `tools/` default-exports a `tool()` and is served under its file
name. A file is served because it exists; plugin tools and queries are served
only when `mcp.md` lists them. Nothing is served by default: with no
`server/mcp/` folder and no `mcp({ tools })`, `/mcp` is not mounted and a
warning is logged. A name served twice (including two tools renamed to the same
name), a file that does not default-export a `tool()`, or an invalid field or
toolkit option (for example `only` that is not a list of names) fails startup.

```ts
// server/mcp/tools/whoami.ts
import { tool } from "@databricks/appkit";
import { z } from "zod";

export default tool({
  description: "Returns the Databricks user the caller is signed in as.",
  schema: z.object({}),
  runAs: "user", // the default; declared, it never falls back to the App
  annotations: { effect: "read" },
  scopes: ["iam.current-user:read"],
  execute: (_args, ctx) => ctx.client.currentUser.me({}),
});
```

`execute(args, ctx)` gets `ctx.client`, the `WorkspaceClient` of the identity
the tool runs as: the caller by default, the App with `runAs: "app"`. Use it
for Databricks calls instead of `getCallerContext()`.

In development (`NODE_ENV=development`, as in the `dev` scripts' `tsx watch`),
the `.ts` sources in `server/mcp/tools/` are served directly, so edits and new
files need no build. In production, compile the tool files: the
`@databricks/appkit/tsdown` preset adds each regular `.ts` file in
`server/mcp/tools/` as an entry. A custom tsdown config must list the files the
same way rather than use a glob, which would follow a symlink that development
skips. Compiled `dist/mcp/tools` or `build/mcp/tools` (`.js`, `.mjs`) wins over
the `.ts` sources, and a `.ts` file that the runtime cannot import fails
startup. `mcp.md` is always read from source. Declaration files (`.d.ts`) and
symlinks are not tools and are skipped. Deploy `server/mcp/` with the build: a
compiled tool is served only while its `.ts` source in `server/mcp/tools/`
exists as a regular file, so stale output of a deleted tool, or of a symlink a
glob build followed, is not served, and neither is a source `.ts` with no
compiled copy. Each skipped tool is logged with a warning. Tool files load
once; restart to pick up changes.

## Configure in code

Pass `tools(plugins)` to define the server in code. This turns discovery off:
`server/mcp/` is not read (an existing `mcp.md` logs a warning), so set `name`,
`description` and `allowedOrigins` in code. Without `tools`, these code values
override the matching `mcp.md` fields.

`databricks apps init` does not offer this plugin yet. Add it to your server
entry yourself:

```ts
import { createApp, genie, server, tool } from "@databricks/appkit";
import { mcp } from "@databricks/appkit/beta";
import { z } from "zod";

await createApp({
  plugins: [
    server(),
    genie({ spaces: { sales: "space-id" } }),
    mcp({
      name: "sales",
      description: "Sales tools",
      allowedOrigins: ["https://portal.example.com"],
      tools(plugins) {
        return {
          ...plugins.genie.toolkit({ only: ["sales.sendMessage"] }),
          lookupCustomer: tool({
            description: "Look up a customer by ID",
            schema: z.object({ id: z.string() }),
            runAs: "user",
            scopes: ["sql"],
            annotations: { effect: "read" },
            execute: async ({ id }) => ({ id }),
          }),
        };
      },
    }),
  ],
});
```

The object returned by `tools(plugins)` is exactly the set served. Toolkit
entries retain their names (for example `genie.sales.sendMessage`); developer
tools use the object key. Toolkit options `only`, `except`, `prefix` and
`rename` work as they do for agents. Toolkit entries are read-only by default:
write, update, destructive, and tools without an `effect` are omitted unless
named explicitly in `only`, whatever a plugin's own `toolkit()` returns. So is a `read` tool whose legacy flags say
`destructive: true` or `readOnly: false`. Developer tools are included explicitly by key.
Each tool's schema must describe an object: `z.object(...)`, or a union or
`allOf`, nested or not, whose every branch resolves to an object. Local `$ref`s
(`#`, `#/$defs/...`, `#/definitions/...`) are followed, so recursive `z.lazy`
schemas and sub-schemas registered with `.meta({ id })` work. A schema with no
`type` counts as an object only if it has `properties` or branches. Anything
else, including `z.any()`, a branch that isn't an object or a `$ref` that can't
be resolved, fails startup with the tool's name. Arguments that a tool rejects itself, such as a `tool()` or plugin
tool schema refinement the JSON Schema can't express, return an MCP `isError`
result with the validation message, and the tool does not run. The tool reports
the rejection explicitly; ordinary text output is never treated as an error. Any key is a valid
tool name, including ones such as `constructor`, except `__proto__`: a toolkit
tool that would be served under that name fails startup (rename it with
`toolkit({ rename })`), while one the toolkit leaves out doesn't. A
`tools(plugins)` result whose prototype a `__proto__:` key replaced fails
startup too.

Named analytics queries are served the same way, with `queries()`:

```ts
...plugins.analytics.queries({ only: ["top_customers"] }),
```

A query's identity comes from its file: `.sql` runs as the App and `.obo.sql`
runs as the caller. `runAs` does not apply to it.

## Identity and scopes

`runAs: "user"` is the default and uses the caller's forwarded token.
`runAs: "app"` executes as the App's service principal. Set it on `tool()` or
on `toolkit()` (or a `tools:` entry in `mcp.md`); the caller cannot choose it.
Any other value fails startup. App-run tools are logged with a
warning. `runAs` and `scopes` are honoured by `mcp()` only: agents sharing
these tools continue to use their own identity, except that a tool declaring
`runAs: "user"` throws when it reads `ctx.client` with no caller in scope
instead of getting the App's client. Only a development request without a
forwarded token still runs it as the App.

For user-run developer tools, supply `scopes: ["sql", ...]`. User-run toolkit
scopes come from the plugin manifest and its required and configured optional
resources; an optional resource that isn't set adds no scope. At startup AppKit logs
each tool's identity and scopes and the union to declare in the App's
`user_api_scopes`. When running in a Databricks App it also warns if the App's
effective scopes are missing any of them. A lookup failure only warns.

Lakebase toolkit tools run as the App and add no user scopes. The toolkit must
say so: `plugins.lakebase.toolkit({ runAs: "app" })`. Without `runAs`, startup
fails, so the App's database rights are never served by accident. Explicit
`runAs: "user"` is refused at startup: no workspace test has yet confirmed
that an Apps-forwarded user token can mint a Lakebase credential, and AppKit
does not map the postgres scope. This stopgap does not affect developer tools
that query Lakebase themselves.

## Annotations

| AppKit effect | `readOnlyHint` | `destructiveHint` |
|---|---|---|
| `read` | `true` | omitted |
| `write` / `update` | `false` | `false` |
| `destructive` | `false` | `true` |

Legacy `readOnly` and `destructive` flags map to their corresponding hints;
`idempotent` maps to `idempotentHint`. The more cautious reading always wins: a
legacy `destructive: true`, or `readOnly: false` on a `read` tool, gives
`readOnlyHint: false` and `destructiveHint: true` (`readOnly: false` with an
explicit `destructive: false` gives `destructiveHint: false`), and a legacy
`readOnly: true` never softens a `destructive` effect.

## HTTP behavior and errors

POST supports MCP. GET and DELETE return 405. Requests without Origin are
accepted; same-origin requests (scheme, host and port all match the request,
read from `x-forwarded-proto` and `x-forwarded-host` when a proxy sets them)
and listed `allowedOrigins` origins are accepted. A listed origin that differs
only in scheme is cross-origin, so it gets the CORS headers below. Other, malformed, or `null` origins return 403. A listed
cross-origin request gets `Access-Control-Allow-Origin`, and its CORS preflight
(`OPTIONS`) is answered, including on JSON-RPC errors raised before MCP runs.
The preflight allows `content-type`, `accept`, `authorization`,
`mcp-protocol-version`, `mcp-session-id`, `mcp-method`, `mcp-name` and
`last-event-id`, never the
`x-forwarded-*` identity headers. Cookies are not allowed cross-origin, so a
browser client sends its token in a header.

Tool failures return MCP `isError` content. Missing user tokens and recognizable
missing-scope errors identify the required `user_api_scopes`, and a token that
arrives without `x-forwarded-user` is reported as such; other failures
return a fixed message and log the details. Before MCP runs, errors return
JSON-RPC error objects with the HTTP status preserved: malformed JSON is
`-32700`, 413 and other 4xx are `-32600`, 401 is `-32000`, and 5xx is
`-32603` with a fixed internal-error message.

In development, AppKit's usual missing-token fallback runs a user tool as the
service principal with a warning.
