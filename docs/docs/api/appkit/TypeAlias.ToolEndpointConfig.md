# Type Alias: ToolEndpointConfig\<S\>

```ts
type ToolEndpointConfig<S> = Omit<ToolConfig<S>, "output" | "text">;
```

The options of `tool()` but `output` and `text`: the route's body is the raw result.

## Type Parameters

| Type Parameter |
| ------ |
| `S` *extends* `z.ZodType` |
