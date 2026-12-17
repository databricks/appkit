# Interface: ToolConfig\<S, O\>

## Type Parameters

| Type Parameter | Default type |
| ------ | ------ |
| `S` *extends* `z.ZodType` | - |
| `O` *extends* `z.ZodObject` \| `undefined` | `undefined` |

## Properties

### annotations?

```ts
optional annotations: ToolAnnotations;
```

Behavioural hints forwarded to the resolved tool definition. Prefer
`effect` (`"read" | "write" | "update" | "destructive"`) — any mutating
value forces the agents-plugin approval gate before `execute()` runs
and the client's approval card will colour itself accordingly. Legacy
`destructive: true` still gates. Dropped silently before the fix that
added this field.

***

### description

```ts
description: string;
```

What the tool does, what it expects, and when the LLM should call it.
The model reads this verbatim when deciding whether to invoke the tool,
so write it for an LLM, not for a human reader of your code: spell out
the inputs, the return shape, and any pre-conditions or side effects.

Required. Earlier versions silently fell back to the tool's name when
omitted, which surfaced cryptic identifiers like `"get_weather"` as the
description — the model then had no signal about expected use and
either skipped the tool or called it speculatively. Making this
mandatory at the type level forces a real description at authoring
time instead of debugging a confused agent later.

***

### execute()

```ts
execute: (args: output<S>, ctx: ToolContext) => ToolResult<O> | Promise<ToolResult<O>>;
```

Returning a non-string value is fine: the agent runtime serializes
the result via `normalizeToolResult` before handing it to the LLM
(strings pass through; `null` becomes `"null"`; everything else gets
`JSON.stringify`'d; `undefined` becomes `""`). Return whatever shape
is most natural for your tool — typically an object — and let the
runtime handle the wire format. Use `ctx.client` for Databricks calls as
the identity the tool runs as; `ctx.plugins` provides plugin APIs under the same identity.

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `args` | `output`\<`S`\> |
| `ctx` | [`ToolContext`](Interface.ToolContext.md) |

#### Returns

`ToolResult`\<`O`\> \| `Promise`\<`ToolResult`\<`O`\>\>

***

### name?

```ts
optional name: string;
```

Optional. When the tool is placed in a keyed record (the standard
`tools: { my_tool: tool({...}) }` form, or the function form
`tools(plugins) => ({ my_tool: tool({...}) })`), the agents plugin
overrides the tool's LLM-visible name with the record key. Set
`name` explicitly only if you're constructing a `FunctionTool`
outside any keyed-record context — otherwise the record key wins.

***

### output?

```ts
optional output: O;
```

Honoured by mcp() only. Declares the result shape: it is published as the
tool's `outputSchema`, and `execute` and `text` are typed with it. mcp()
checks every result against it, and a mismatch is a tool error.

***

### runAs?

```ts
optional runAs: "user" | "app";
```

Honoured by mcp() only; agents use their own identity. A tool that declares
`"user"` never gets the App's client from `ctx.client`: read without a caller
in scope (e.g. in an agent that isn't on-behalf-of-user), it throws. Only a
development request without a forwarded token runs it as the App, as elsewhere.

***

### schema

```ts
schema: S;
```

***

### scopes?

```ts
optional scopes: string[];
```

User API scopes required when served by mcp(); ignored by agents.

***

### text()?

```ts
optional text: (result: ToolResult<O>) => string;
```

Honoured by mcp() only. Text content for a result, in place of its JSON,
so text-only hosts still get a readable answer.

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `result` | `ToolResult`\<`O`\> |

#### Returns

`string`

***

### view?

```ts
optional view: string;
```

Honoured by mcp() only. Name of a `client/mcp/views/<name>.tsx` MCP App
that renders this tool's result.

***

### visibility?

```ts
optional visibility: "app";
```

Honoured by mcp() only. `"app"` asks MCP Apps hosts to hide the tool from
the model so views call it. This is a hint, not access control: any MCP
client can still call the tool.
