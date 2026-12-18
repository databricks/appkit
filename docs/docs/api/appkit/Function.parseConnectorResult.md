# Function: parseConnectorResult()

```ts
function parseConnectorResult<T>(reply: {
  content: Record<string, JSONType>[];
  isError: false;
  structuredContent: Record<string, JSONType> | null;
}, schema: ZodType<T>): T;
```

Parse structured output or one JSON text block, using the app's reviewed response shape.

## Type Parameters

| Type Parameter |
| ------ |
| `T` |

## Parameters

| Parameter | Type |
| ------ | ------ |
| `reply` | \{ `content`: `Record`\<`string`, `JSONType`\>[]; `isError`: `false`; `structuredContent`: `Record`\<`string`, `JSONType`\> \| `null`; \} |
| `reply.content` | `Record`\<`string`, `JSONType`\>[] |
| `reply.isError` | `false` |
| `reply.structuredContent` | `Record`\<`string`, `JSONType`\> \| `null` |
| `schema` | `ZodType`\<`T`\> |

## Returns

`T`
