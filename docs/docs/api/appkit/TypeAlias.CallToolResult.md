# Type Alias: CallToolResult

```ts
type CallToolResult = {
  content: {
     text: string;
     type: "text";
  }[];
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
};
```

The result of an MCP `tools/call`, and of a `ctx.plugins` call.

## Properties

### content

```ts
content: {
  text: string;
  type: "text";
}[];
```

#### text

```ts
text: string;
```

#### type

```ts
type: "text";
```

***

### isError?

```ts
optional isError: boolean;
```

***

### structuredContent?

```ts
optional structuredContent: Record<string, unknown>;
```
