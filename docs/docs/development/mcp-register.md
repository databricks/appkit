---
sidebar_position: 7
---

# Register an app as an MCP Service

:::caution Stopgap
`appkit mcp register` exists only until Asset Bundles can declare an App-backed MCP Service. When that lands, declare the service in `databricks.yml` and this command will be removed.
:::

`appkit mcp register` registers an AppKit app's `/mcp` endpoint as a Unity Catalog MCP Service, so Unity Gateway serves it at `<workspace host>/ai-gateway/mcp-services/<catalog.schema.name>`. It shells out to the Databricks CLI (`databricks api`) and uses its authentication, so it needs no credentials of its own.

```bash
npx @databricks/appkit mcp register main.default.my_app --app my-app \
  --grant data-team --grant someone@example.com --profile my-profile
```

- `<catalog.schema.name>`: the MCP Service to create, or update if it already exists.
- `--app <name>`: the app to register. Defaults to the `name` of the single app declared in `databricks.yml`; an app entry without a `name` is rejected.
- `--grant <principal>` (repeatable): grants `EXECUTE` on the MCP Service and `CAN_USE` on the app. A principal containing `@` is a user, a UUID is a service principal (application ID), anything else is a group. Existing app permissions are kept: a principal that already has any level on the app, such as `CAN_MANAGE` or `CAN_BUILD`, keeps it, and `CAN_USE` is only added for principals with none. The app's permissions are read just before each principal's change; the Permissions API has no conditional update, so if someone changes that principal's app permission at the same moment, the `CAN_USE` can still overwrite it.
- `--profile <profile>`: Databricks CLI profile, passed to every `databricks` call.

After a successful run, the command prints a checklist (in color on a terminal, plain text otherwise or with `NO_COLOR` set):

```text
✔ Registered main.default.my_app (app my-app)

Next steps

  1  Sign in (each user, once)
     https://<workspace host>/mcp-service-login?name=main.default.my_app&o=<workspace id>

  2  Use it from Genie One or a connector
     https://<workspace host>/ai-gateway/mcp-services/main.default.my_app

  3  Add it to Claude Code
     $ ug mcp add --agents claude --profile my-profile --names main.default.my_app
     ug set up for another workspace? Run first: ug configure --workspace "https://<workspace host>?o=<workspace id>" --profile my-profile
```

Re-registering an existing service prints `✔ Updated` instead. There is no Claude Desktop step: `ug` sets up Claude Desktop through its plugins.

Claude Code signs in with the Databricks CLI profile the command ran with, and only when `databricks auth profiles` lists it for this workspace. The profile must sign in with OAuth from `databricks auth login` or with a personal access token, the two sign-ins `ug` can get a token for. If no such profile is found, step 3 says how to create one; run the command again with `--profile <its name>`.

If `ug` is not on your PATH, step 3 also prints how to install it, even when its commands are held back: `uv tool install git+https://github.com/databricks/unity-gateway@73e0d197d0f454dae0b65e02f9b2d12665acae9b` (the v0.2.8 release). The `ug configure` command selects the registered workspace (`?o=<workspace id>`) unless the host's public `/.well-known/databricks-config` shows that it serves only that workspace. When it keeps the selection on a host that may serve a single workspace, step 3 says how to remove it.

Step 3 is replaced by `Not printed: <reason>` when its commands could expose credentials, reach another workspace, sign in as someone else or fail. That happens when:

- the host isn't served over https;
- the workspace id can't be read on a host that may serve several workspaces;
- the run signed in with credentials from environment variables such as `DATABRICKS_TOKEN`, which Claude Code doesn't get;
- the `databricks` CLI is only in a project's `node_modules/.bin` or a relative PATH entry, while `ug mcp-proxy`, which Claude Code runs, runs `databricks` from Claude Code's own PATH;
- no profile for this workspace was found, or the profile signs in some other way, such as OAuth M2M with a client secret;
- `ug`'s saved state sets this workspace, or `ug`'s active one, to sign in with a personal access token (`ug configure --use-pat`) while the profile uses OAuth: `ug mcp add` keeps the mode saved for the workspace it selects, and `ug mcp-proxy` takes the active one's, so Claude Code would sign in with that token. The reason gives the `ug configure` command that switches it;
- the profile uses a personal access token (`ug mcp add` signs in with OAuth) or is in a custom `DATABRICKS_CONFIG_FILE`;
- the profile names no workspace id on a host that may serve several workspaces;
- the service name has a comma, which `ug mcp add --names` reads as a list.

A host that isn't served over https (other than this machine) gets no sign-in link in step 1 either, since that page takes credentials too; step 1 then says `Not printed` and why.

If the workspace host cannot be determined, the command prints a warning instead of next steps.

A new service is created without `include_tool_selectors`. Re-registering an existing service only changes its source to the app and keeps every other field of its config, such as tool selectors, rate limits and policy attachments (`service_policies`). A connection-backed service's `source_connection` is replaced by the app source. If the service changes between the command reading it and updating it, the update fails instead of overwriting that change: run the command again. If its current config or etag can't be read, the service is left unchanged.

## Requirements

- **The app must serve an MCP server at `/mcp`.** AppKit doesn't add one: the app template and the built-in plugins serve no `/mcp` route. Add it to your app yourself, for example a Streamable HTTP endpoint built with the [MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk) in a custom plugin or route. Without it, the service registers but Unity Gateway has no MCP server to reach.
- `CAN_MANAGE` on the app, to point a service at it (create and update).
- To create the service: ownership of the schema, or `CREATE_SERVICE` and `USE_SCHEMA` on it, plus `USE_CATALOG` on the catalog.
- To update an existing service (re-registering), or to unregister it: ownership of the service or `MANAGE` on it, plus `USE_CATALOG` and `USE_SCHEMA` on its catalog and schema.
- For `--grant`: ownership of the service or `MANAGE` on it, to give `EXECUTE`, and `CAN_MANAGE` on the app, to give `CAN_USE`.
- A workspace where the flag `databricks.unitycatalog.aigov.enableMcpAppSource` is on. Otherwise the command fails saying the workspace does not support App sources.
- Callers need `EXECUTE` on the MCP Service and, today, `CAN_USE` on the app (both given by `--grant`), plus `USE CATALOG` and `USE SCHEMA` on the parent catalog and schema, which `--grant` does not give.

## Unregister

```bash
npx @databricks/appkit mcp unregister main.default.my_app
```

Deletes the MCP Service; it needs ownership of the service or `MANAGE` on it (see [Requirements](#requirements)). The app keeps running, and the `CAN_USE` permissions that `--grant` gave on the app stay: remove them from the app's permissions if those principals should no longer use it.
