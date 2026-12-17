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

Registered plugins' public APIs (`appkit.<name>`), called in the identity
`client` belongs to, as through `appkit.asUser(req)`. A plugin that chooses
its own identity keeps it: analytics runs a `.sql` query as the App. An
unregistered name throws; a custom plugin's API is `unknown`, so cast it.
