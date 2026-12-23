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
| `allowedOrigins` | Cross-origin browser origins to accept and answer CORS for. |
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

`ctx.plugins` exposes toolkit tools, not the full `appkit.<plugin>` API. Use the
tool's local name, even if this server doesn't list it in `tools/list`:

```ts
// server/mcp/tools/top-customers.ts
import { tool } from "@databricks/appkit";
import { z } from "zod";

export default tool({
  description: "Returns the top customers, and the uploaded notes about them.",
  schema: z.object({ limit: z.number().int() }),
  annotations: { effect: "read" },
  execute: async ({ limit }, ctx) => {
    const customers = await ctx.plugins.analytics["query.top_customers"]({
      limit,
    });
    // A failed call doesn't throw: throw here, so this tool fails too.
    if (customers.isError) throw new Error(customers.content[0].text);
    const notes = await ctx.plugins.files["uploads.read"]({ path: "notes.md" });
    if (notes.isError) throw new Error(notes.content[0].text);
    return { customers: customers.structuredContent, notes: notes.content[0].text };
  },
});
```

Each call returns the `CallToolResult` an MCP client gets from `tools/call` for
that tool: `content`, `structuredContent` when the tool has an output schema,
and `isError: true` for bad arguments or an ordinary failure. A failed call doesn't
throw, so check `isError` and throw to fail the calling tool. In a hosted agent,
rejected caller credentials instead end the run so the client can reauthenticate.
The call uses the calling tool's identity, like `ctx.client`. A plugin that picks
its own identity keeps it: analytics runs a `.sql` named query as the App even
from a user-run tool, and only an `.obo.sql` one as the caller.

Calling an unknown plugin or tool throws, as does calling a write tool (`effect: "write"`, `"update"` or `"destructive"`,
or the legacy `readOnly: false` or `destructive: true`) from a tool whose own
`effect` isn't one of those mutating values, and calling a tool not marked
`effect: "read"` from a tool marked `effect: "read"`. Mark the calling tool
`effect: "write"` to allow either. The local tool name `then` is reserved and
rejected when plugin tools are discovered. Arguments are typed for analytics
(named queries from the generated query types) and lakebase. Files and Genie
tools are keyed by volume and space, so their arguments are untyped.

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
once; restart to pick up changes. Every other file in that folder is loaded as a tool, so keep tests for a
tool somewhere else.

## Configure in code

Pass `tools(plugins)` to define the server in code. This turns discovery off:
`server/mcp/` is not read (an existing `mcp.md` logs a warning), so set `name`,
`description` and `allowedOrigins` in code. Without `tools`, these code values
override the matching `mcp.md` fields.

Scaffold an app with this plugin by adding `mcp` to the features:

```bash
databricks apps init --features mcp
```

Or add it to your server entry yourself:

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
Any other value fails startup. `ctx.client` and `ctx.plugins` calls both use
the identity the tool runs as. App-run tools are logged with a
warning. `runAs` and `scopes` are honoured by `mcp()` only: agents sharing
these tools continue to use their own identity, except that a tool declaring
`runAs: "user"` throws when it reads `ctx.client` or `ctx.plugins` with no
caller in scope instead of getting the App's client. Only a development request without a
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

## Serve a tool as a REST route too

`endpoint()` takes one definition and serves it both as the MCP tool `<name>`
and at `POST /api/mcp/<name>`, so the two cannot drift. It takes the same
options as `tool()` (`description`, `schema`, `annotations`, `runAs`, `scopes`,
`view`, `visibility`):

```ts
// server/mcp/tools/get_weather.ts
import { endpoint } from "@databricks/appkit";
import { z } from "zod";

export default endpoint({
  description: "Current weather for a city",
  schema: z.object({ city: z.string() }),
  annotations: { effect: "read" },
  runAs: "user",
  execute: async ({ city }) => ({ city, temp: 21 }),
});
```

In code, the definition is served the same way from `tools(plugins)`:

```ts
import { endpoint } from "@databricks/appkit";
import { mcp } from "@databricks/appkit/beta";
import { z } from "zod";

mcp({
  name: "sales",
  tools: () => ({
    get_weather: endpoint({
      description: "Current weather for a city",
      schema: z.object({ city: z.string() }),
      annotations: { effect: "read" },
      runAs: "app",
      execute: ({ city }) => ({ city, temp: 21 }),
    }),
  }),
});
```

The route `POST /api/mcp/get_weather` takes the arguments as its JSON body and
answers just as the tool does:

- A 200 response is the `execute()` result as JSON.
- Invalid arguments get a 400 `{ error }` with the same message the tool returns
  as `isError`: the body is checked against the tool's JSON Schema, as MCP checks
  it (extra properties are rejected), and then against its Zod schema.
- The route runs with the same identity as the tool: a `runAs: "user"` route
  without a user token fails with 401, and `ctx.client` and `ctx.plugins` behave
  as they do for the tool.
- Any other failure gets the message the tool gives, such as
  `Tool "get_weather" failed.`, with the error's `statusCode` when it is a 4xx
  or 5xx status, as AppKit and Databricks SDK errors carry it; any other error,
  including one that sets only `status`, gets 500.
- The route runs the request checks `/mcp` runs before its transport: a
  request whose `Origin` `/mcp` rejects gets a 403 here too, and a body that
  isn't `Content-Type: application/json` gets a 415. The type must be written
  in lowercase, as the server's JSON parser reads it: `application/JSON` gets
  a 415 too, since its body would not be parsed.

Endpoint routes are same-origin only: `allowedOrigins` opens `/mcp` to the
listed browser origins, but not these routes, which send no CORS headers and
reject any cross-origin request. They are mounted where AppKit mounts every
plugin's routes (here `/api/mcp/...`); they don't change the order of the app's
middleware, so middleware an app or plugin mounts at the root after the plugin
routes doesn't run before them, as for any plugin route.

`output` and `text` are not supported by `endpoint()`: the response body is the
raw result, so use `tool()` for a tool that needs them. The route is served only
when the definition is given to `mcp()`, either in `tools` or from
`server/mcp/tools/`. Its name is the last segment of the route, so it may use
only letters, digits, `_`, `.`, `~` and `-`, and two endpoint tools may not have
names that differ only in case; otherwise startup fails.

## Views and structured output

A tool can declare the shape of its result, and a host that supports
[MCP Apps](https://github.com/modelcontextprotocol/ext-apps/blob/main/specification/2026-01-26/apps.mdx)
can render that result with a view: a React component shown in a sandboxed
frame. Hosts without MCP Apps use the text content.

### Output, text and visibility

```ts
// server/mcp/tools/top_zones.ts
import { tool } from "@databricks/appkit/beta";
import { z } from "zod";

export default tool({
  description: "Ranks pickup zones by trip count.",
  schema: z.object({
    // Optional, not .default(): a defaulted field is published as required.
    limit: z.number().int().min(1).max(25).optional(),
  }),
  output: z.object({
    zones: z.array(z.object({ zone: z.string(), trips: z.number() })),
  }),
  text: (result) =>
    result.zones.map((zone) => `${zone.zone}: ${zone.trips} trips`).join("\n"),
  view: "zones",
  annotations: { effect: "read" },
  execute: ({ limit }) => ({
    zones: [
      { zone: "Midtown", trips: 1520 },
      { zone: "JFK Airport", trips: 980 },
    ].slice(0, limit ?? 10),
  }),
});
```

| `tool()` field | Description |
|---|---|
| `output` | A `z.object` published as the tool's `outputSchema`. `execute` and `text` are typed with it. A result that matches is sent as `structuredContent`. |
| `text` | Text content for a result. Defaults to the result's JSON. |
| `view` | Name of the view that renders the result. See [Views](#views). |
| `visibility` | `"app"` sets `_meta.ui.visibility: ["app"]`: asks MCP Apps hosts to hide the tool from the model so views call it. Without it, both can. |

The text is what the model and text-only hosts read, so a text-only host
must be able to finish the task from the text alone.

`mcp()` checks every result against `output`, and the check is strict: Zod
publishes `z.object` with `additionalProperties: false`, so a result with
keys that `output` does not declare is a mismatch. On a mismatch the client
gets `isError` with `Tool "<name>" returned output that does not match its
output schema.`, and the log gets the details. A tool with `output` that
returns a string gets it sent as an `isError` text, the way `tool()` reports
invalid arguments.

:::warning
`visibility: "app"` is a hint, not access control. Hosts without MCP Apps
ignore it and show the tool to the model, and any client can call it. Check
identity and arguments in `execute` as for any other tool.
:::

### Views

A view is a file in `client/mcp/views/` that default-exports a React
component. Its file name is the view name, made of letters, digits, `-` and
`_`. A tool picks it with `view: "<name>"`, in `mcp({ tools })` or in a
`server/mcp/tools/<name>.ts` file. Several tools may name the same view.
Only your own `tool()`s get views: query and plugin toolkit tools do not.
Startup fails if a tool names a view that has neither
`client/mcp/views/<name>.tsx` nor a built `dist/mcp/views/<name>.html`.

```tsx
// client/mcp/views/zones.tsx
import { BarChart, DataTable } from "@databricks/appkit-ui/react";
import { useToolResult } from "@databricks/appkit-ui/react/beta/mcp";
import { useState } from "react";

interface Zones {
  zones: { zone: string; trips: number }[];
}

export default function ZonesView() {
  const { structuredContent, isError, callTool } = useToolResult<Zones>();
  const [top5, setTop5] = useState<Zones>();

  async function showTop5() {
    // The result of the view's own call comes back here, not through the hook.
    const result = await callTool("top_zones", { limit: 5 });
    if (!result.isError) setTop5(result.structuredContent as Zones | undefined);
  }

  if (isError) return <p role="alert">The tool failed.</p>;
  const zones = (top5 ?? structuredContent)?.zones ?? [];
  return (
    <div className="flex flex-col gap-3 p-2">
      <button type="button" onClick={() => void showTop5()}>
        Top 5
      </button>
      <BarChart data={zones} xKey="zone" yKey="trips" height={260} />
      <DataTable data={zones} ariaLabel="Pickup zones" />
    </div>
  );
}
```

The build mounts each view inside `McpViewProvider` from
`@databricks/appkit-ui/react/beta/mcp`. It connects to the host, applies the
host's styles, sizes the frame to the content, and sets `dark` or `light` on
`<html>` so appkit-ui follows the host theme. `useToolResult<T>()` reads it:

| Field | Description |
|---|---|
| `structuredContent` | The tool result's `structuredContent`, typed as `T`. `undefined` until the result arrives. |
| `args` | The arguments the host called the tool with. |
| `callTool(name, args)` | Calls a tool on the same server and returns its result. That result does not update `structuredContent`. |
| `theme` | `"light"` or `"dark"`, when the host reports one. |
| `isError` | Whether the tool result is an error. |

A view has no network, so it cannot fetch from the App: pass rows to
appkit-ui charts and `DataTable` with `data`, not `queryKey`, and get more
data with `callTool`.

Hosts download the whole view before they render it, so the build warns when
a view's HTML is over 1 MB. appkit-ui charts bundle ECharts: the
playground's chart-and-table view is about 1.75 MB and gets the warning.

### Building views

Add `appKitMcpViewsPlugin()` once to `client/vite.config.ts`:

```ts
import { appKitMcpViewsPlugin } from "@databricks/appkit/beta";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [appKitMcpViewsPlugin(), react()],
});
```

The client build then builds each view, with the app's own Vite config, into
one self-contained file, `dist/mcp/views/<name>.html` at the app root. The
AppKit dev server loads the same config, so in development a view is rebuilt
when it or anything it imports changes. A view file added while the dev
server runs needs a restart.

### Reuse a view's UI in the app

A view's default export reads `useToolResult()`, which only works inside the
`McpViewProvider` the build wraps it in: rendered outside one, the hook
throws. To show the same UI in the app, put it in a plain props component
under `client/src/` and keep the view a thin wrapper that maps
`useToolResult()` onto props. Host calls such as `callTool` stay in the view
and reach the component as callbacks. An app page then feeds the same
component from `useAnalyticsQuery` or a route.

```tsx
// client/src/components/zones-panel.tsx: plain props, no MCP imports
export function ZonesPanel({ zones, error }: { zones: Zone[]; error?: string }) {
  if (error) return <p role="alert">{error}</p>;
  return <BarChart data={zones} xKey="zip" yKey="trips" />;
}

// client/mcp/views/zones.tsx: the view maps the tool result onto props
export default function ZonesView() {
  const { structuredContent, isError } = useToolResult<{ zones: Zone[] }>();
  return (
    <ZonesPanel
      zones={structuredContent?.zones ?? []}
      error={isError ? "The tool call failed." : undefined}
    />
  );
}

// client/src/routes/zones.route.tsx: the page feeds it from a query
function ZonesRoute() {
  const { data, error } = useAnalyticsQuery("top_zones", {});
  const zones = (data ?? []).map((row) => ({ zip: row.zip, trips: row.trips }));
  return <ZonesPanel zones={zones} error={error ?? undefined} />;
}
```

The playground does this end to end: the panel
(`apps/dev-playground/client/src/components/pickup-zones/pickup-zones-panel.tsx`),
the `top_pickup_zones` view (`client/mcp/views/pickup-zones.tsx`) and the
`/pickup-zones` page (`client/src/routes/pickup-zones.route.tsx`).

### Serving

`mcp()` serves each view as the resource `ui://<server name>/<view>.html`,
with MIME type `text/html;profile=mcp-app`, and lists that URI in the tool's
`_meta.ui.resourceUri`. The HTML is read on every request, so a rebuilt view
is served without a restart; a view that was never built fails the read with
`view not built: run the client build`. No CSP is sent with a view, so hosts
apply the spec's default CSP, which allows no network requests.

### Query tools

Query tools (`query.<name>`) get an `outputSchema` of
`{ rows, rowCount, truncated?, note? }`, with each row's columns typed from
the query's result columns. Cells are typed loosely (any cell may be `null`,
and numbers may arrive as strings), so real results pass the check.

The columns come from `config/queries/metadata.generated.json`, which the
same [type generation](../development/type-generation.md) that writes
`shared/appkit-types/analytics.d.ts` writes next to the queries. Commit it
with the generated types. Without it, query tools have no `outputSchema` and
a warning is logged. Regenerate after changing a query: stale metadata (the
bundle's SQL fingerprint no longer matches the query file) gives that tool no
`outputSchema` and a warning.

### Try it

#### basic-host

The MCP Apps repository's
[basic-host](https://github.com/modelcontextprotocol/ext-apps/tree/main/examples/basic-host)
renders views locally:

1. Run the playground with `MCP_ALLOWED_ORIGINS=http://localhost:8080 pnpm dev`
   in the AppKit repository. Copy
   `apps/dev-playground/.env.dist` to `apps/dev-playground/.env`; it serves
   `/mcp` on `http://localhost:8001` (`DATABRICKS_APP_PORT`). Set
   `DATABRICKS_HOST` (the app signs in at startup), `APPKIT_DEV_OBO=false`,
   `DATABRICKS_WAREHOUSE_ID` for `top_pickup_zones`, and
   `DATABRICKS_VOLUME_PUBLIC_READ` (a `/Volumes/<catalog>/<schema>/<volume>`
   path) for `files.public_read.list`. With `APPKIT_DEV_OBO=false` no request
   is signed in as a user: tools that run as the user (`whoami`, `genie.*`,
   `taxi.*`, `files.public_read.*`, `query.untagged_apps`) fall back to the
   App's identity, which in local development is your own credentials. To
   call them as a user, send `x-forwarded-access-token` and
   `x-forwarded-user` with the request, as the Databricks Apps proxy does; a
   browser host such as basic-host can't send them. The dev server listens on `0.0.0.0`, and with
   dev OBO off it no longer refuses tokenless requests from other machines:
   set `FLASK_RUN_HOST=127.0.0.1` so other machines can't call tools with
   your credentials. That does not stop a web page in your own browser from
   reaching `localhost` (for example through DNS rebinding), so run the dev
   server only while you test.

   The playground exercises the whole API surface:

   | Example | Shows |
   |---|---|
   | `greet` | `schema` with required and optional described fields, `output` + `text`, the tiny `greeting` view |
   | `counter` / `counter_increment` / `counter_reset` | one view shared by three tools; `visibility: "app"` write tools the view calls with `callTool`; write / destructive / idempotent annotations |
   | `fail` | every error shape: `throw`, `bad_output`, `string`, and an invalid-arguments call, which the MCP server rejects against the input schema before `execute` runs; renders the `counter` view so its `isError` branch is visible |
   | `top_pickup_zones` | a SQL tool with `runAs: "app"`, `output`/`text`, a chart-and-table view |
   | `whoami` | the default `runAs: "user"`, `scopes`, a tool with no `output` |
   | `server/mcp/mcp.md` | full frontmatter: bare, list and object `tools:` syntaxes, `queries`, `allowedOrigins` |
   | `PLAYGROUND_MCP=code pnpm dev` | the same tools with the code form: `mcp({ name, description, tools })`, `toolkit()`, `queries()` |
   | `http://localhost:8001/pickup-zones` | the `/pickup-zones` page: the same panel the `top_pickup_zones` view renders, fed from `useAnalyticsQuery` |
2. Clone [ext-apps](https://github.com/modelcontextprotocol/ext-apps), run
   `npm install`, then in `examples/basic-host`:

   ```bash
   SERVERS='["http://localhost:8001/mcp"]' npm start
   ```

3. Open `http://localhost:8080`, select `greet` or `counter` (they need no
   warehouse) — or `top_pickup_zones` — and call it.

basic-host calls `/mcp` from the browser, so in development the playground reads
its allowed origins from the comma-separated `MCP_ALLOWED_ORIGINS` variable.
For your own App, allow only the origins you need and keep local origins out of
production.

#### Claude

Claude cannot reach `localhost`, so trying a view in Claude needs an App it
can reach over HTTPS.

:::warning
A tunnel exposes every route of the local App, not just `/mcp`. In local
development, requests run with your own Databricks credentials, so anyone who
has the tunnel URL can use the App as you: run its queries, use its files and
call its tools. Tunnel only an App that serves the tools you are testing, keep
the tunnel up only while you test, and do not share the URL.
:::

Use a deployed App and add `https://<app host>/mcp` as a custom connector. If
you must try a local App, expose it only through a tunnel that requires
authentication, for example one protected by
[Cloudflare Access](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/),
and add `https://<tunnel host>/mcp`. Never use an open tunnel, such as a
`cloudflared` quick tunnel: it serves the dev server's tools, with your
credentials, to anyone who has the URL. See
[Get started with custom connectors using remote MCP](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp)
and [Add a connector that isn't in the directory](https://claude.com/docs/connectors/custom/add-unlisted).
Stop the tunnel when you are done.

#### Genie One

1. Deploy the App.
2. Register it as a Unity Catalog MCP Service with `appkit mcp register`.
3. In Genie One, click **+** → **Connectors** → **Browse connectors**, add
   the service, and sign in. See
   [Connect Genie One to external applications with MCP](https://docs.databricks.com/aws/en/genie-one/external-sources).

Limits:

- Genie One shows views only in workspaces where MCP Apps rendering is
  enabled. It is in preview and off by default; elsewhere, Genie One uses the
  text.
- The view appears in the final answer, not in the thinking steps.
- Views can call tools, but cannot send chat messages.
- A connector tool may not run until you ask for it explicitly, for example
  "use top_pickup_zones".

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

The preflight returns 204 and allows `POST` only, and credentials are never
allowed (no `Access-Control-Allow-Credentials`). This is what lets a browser
host such as basic-host call `/mcp`.

Tool failures return MCP `isError` content. Missing user tokens and recognizable
missing-scope errors identify the required `user_api_scopes`, and a token that
arrives without `x-forwarded-user` is reported as such; other failures
return a fixed message and log the details. Before MCP runs, errors return
JSON-RPC error objects with the HTTP status preserved: malformed JSON is
`-32700`, 413 and other 4xx are `-32600`, 401 is `-32000`, and 5xx is
`-32603` with a fixed internal-error message.

In development, AppKit's usual missing-token fallback runs a user tool as the
service principal with a warning.
