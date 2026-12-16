# Interface: AgentToolDefinition

## Properties

### annotations?

```ts
optional annotations: ToolAnnotations;
```

***

### description

```ts
description: string;
```

***

### name

```ts
name: string;
```

***

### outputSchema?

```ts
optional outputSchema: JSONSchema7;
```

Result schema, published as MCP `outputSchema` by mcp(). Model adapters
do not send it to the model.

***

### parameters

```ts
parameters: JSONSchema7;
```
