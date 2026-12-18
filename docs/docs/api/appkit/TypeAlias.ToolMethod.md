# Type Alias: ToolMethod()\<A\>

```ts
type ToolMethod<A> = (args: A) => Promise<CallToolResult>;
```

One toolkit tool of a plugin, called from a tool's `ctx.plugins`.

## Type Parameters

| Type Parameter | Default type |
| ------ | ------ |
| `A` | `Record`\<`string`, `unknown`\> |

## Parameters

| Parameter | Type |
| ------ | ------ |
| `args` | `A` |

## Returns

`Promise`\<[`CallToolResult`](TypeAlias.CallToolResult.md)\>
