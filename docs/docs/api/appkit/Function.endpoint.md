# Function: endpoint()

```ts
function endpoint<S>(config: ToolEndpointConfig<S>): FunctionTool;
```

One definition served by `mcp()` as a tool and at `POST <path>`, with the same
validation, identity and `ctx`. The JSON body is the arguments; a 200 response is
the `execute()` result as JSON; invalid arguments get a 400 `{ error }`. Other
failures go to the server's error handler (e.g. 401 without a user token for
`runAs: "user"`). `output` and `text` are not supported: use `tool()` for those.

## Type Parameters

| Type Parameter |
| ------ |
| `S` *extends* `ZodType`\<`unknown`, `unknown`, `$ZodTypeInternals`\<`unknown`, `unknown`\>\> |

## Parameters

| Parameter | Type |
| ------ | ------ |
| `config` | [`ToolEndpointConfig`](Interface.ToolEndpointConfig.md)\<`S`\> |

## Returns

[`FunctionTool`](Interface.FunctionTool.md)
