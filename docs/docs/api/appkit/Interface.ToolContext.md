# Interface: ToolContext

Second argument of a [ToolConfig.execute](Interface.ToolConfig.md#execute).

## Properties

### client

```ts
readonly client: WorkspaceClient;
```

`WorkspaceClient` of the identity the tool runs as: the caller inside a
caller scope (an `mcp()` tool with the default `runAs: "user"`, or an
on-behalf-of-user agent), otherwise the App's service principal.

***

### plugins

```ts
readonly plugins: ToolPlugins;
```

Every registered plugin's toolkit tools, keyed by their exact local names:
`ctx.plugins.files["uploads.read"]({ path })`. A call returns the
`CallToolResult` an MCP client gets from `tools/call`, runs as the identity
`client` belongs to (a plugin that picks its own identity keeps it:
analytics runs a `.sql` named query as the App), and reports bad arguments
and failures as `isError`.
It throws for an unknown plugin or tool, and for a write tool called from a
tool that isn't itself `effect: "write"`.
