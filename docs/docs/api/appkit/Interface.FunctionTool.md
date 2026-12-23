# Interface: FunctionTool

## Properties

### annotations?

```ts
optional annotations: ToolAnnotations;
```

Behavioural hints that drive the agents plugin's approval gate and the
client's approval-card styling. Prefer setting `effect` (one of
`"read" | "write" | "update" | "destructive"`) — any mutating value
forces HITL approval before `execute()` runs. Legacy `destructive: true`
is still honoured. Must be preserved through [functionToolToDefinition](Function.functionToolToDefinition.md) so the plugin sees them when building agent
tool indexes.

***

### description?

```ts
optional description: string | null;
```

***

### execute()

```ts
execute: (args: Record<string, unknown>, host?: {
  plugins?: (caller: ToolPluginsCaller) => ToolPlugins;
}) => unknown;
```

Returns any shape; downstream `normalizeToolResult` serializes to a
string before handing the value to the LLM.
The server running the tool (`mcp()` or the agents plugin) passes `host`,
which builds the tool's `ctx.plugins`.

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `args` | `Record`\<`string`, `unknown`\> |
| `host?` | \{ `plugins?`: (`caller`: `ToolPluginsCaller`) => [`ToolPlugins`](TypeAlias.ToolPlugins.md); \} |
| `host.plugins?` | (`caller`: `ToolPluginsCaller`) => [`ToolPlugins`](TypeAlias.ToolPlugins.md) |

#### Returns

`unknown`

***

### name?

```ts
optional name: string;
```

Optional. When this tool is placed in a keyed record
(`tools: { my_tool: ... }` or the function form), the agents plugin
overrides this with the record key at index-build time. Only set it
explicitly when constructing a `FunctionTool` outside any
keyed-record context.

***

### outputSchema?

```ts
optional outputSchema: Record<string, unknown>;
```

Honoured by mcp() only: JSON Schema of the result, sent as `outputSchema`.

***

### parameters?

```ts
optional parameters: Record<string, unknown> | null;
```

***

### route?

```ts
optional route: boolean;
```

Honoured by mcp() only: also served at `POST /api/mcp/<name>`; set by `endpoint()`.

***

### runAs?

```ts
optional runAs: "user" | "app";
```

Honoured by mcp() only; agents use their own identity.

***

### scopes?

```ts
optional scopes: string[];
```

Honoured by mcp() only.

***

### strict?

```ts
optional strict: boolean | null;
```

***

### text()?

```ts
optional text: (result: unknown) => string;
```

Honoured by mcp() only: text content for a result, in place of its JSON.

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `result` | `unknown` |

#### Returns

`string`

***

### type

```ts
type: "function";
```

***

### view?

```ts
optional view: string;
```

Honoured by mcp() only: name of a `client/mcp/views/<name>.tsx` MCP App.

***

### visibility?

```ts
optional visibility: "app";
```

Honoured by mcp() only. `"app"` asks MCP Apps hosts to hide the tool from
the model so views call it. This is a hint, not access control: any MCP
client can still call the tool.
