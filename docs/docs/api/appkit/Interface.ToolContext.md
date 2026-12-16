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
