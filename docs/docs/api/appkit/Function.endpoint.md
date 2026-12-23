# Function: endpoint()

```ts
function endpoint<S>(config: ToolEndpointConfig<S>): FunctionTool;
```

One definition served by `mcp()` as the tool `<name>` and at
`POST /api/mcp/<name>`, with the same validation, identity and `ctx`. The JSON
body is the arguments; a 200 response is the `execute()` result as JSON;
invalid arguments get a 400 `{ error }` with the tool's message, and other
failures the tool's failure message with the error's 4xx or 5xx `statusCode`
(as AppKit and Databricks SDK errors carry it, e.g. 401 without a user token
for `runAs: "user"`), else 500. `output` and `text` are not supported: use
`tool()` for those.

## Type Parameters

| Type Parameter |
| ------ |
| `S` *extends* `ZodType`\<`unknown`, `unknown`, `$ZodTypeInternals`\<`unknown`, `unknown`\>\> |

## Parameters

| Parameter | Type |
| ------ | ------ |
| `config` | [`ToolEndpointConfig`](TypeAlias.ToolEndpointConfig.md)\<`S`\> |

## Returns

[`FunctionTool`](Interface.FunctionTool.md)
