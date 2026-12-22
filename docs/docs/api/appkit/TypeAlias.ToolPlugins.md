# Type Alias: ToolPlugins

```ts
type ToolPlugins = Readonly<Record<string, Readonly<Record<string, ToolMethod>>>> & {
  analytics: Readonly<{
     query: ToolMethod<z.input<typeof analyticsQueryToolSchema>>;
  } & NamedQueryMethods>;
  files: Readonly<Record<string, ToolMethod>>;
  genie: Readonly<Record<string, ToolMethod>>;
  lakebase: Readonly<{
     query: ToolMethod<z.input<typeof lakebaseQueryToolSchema>>;
  }>;
};
```

`ctx.plugins`: each registered plugin's toolkit tools, keyed by their exact
local names. Files and Genie tools are keyed by volume and space, which the
plugins' config doesn't carry as types, so they take untyped arguments.

## Type Declaration

### analytics

```ts
readonly analytics: Readonly<{
  query: ToolMethod<z.input<typeof analyticsQueryToolSchema>>;
} & NamedQueryMethods>;
```

### files

```ts
readonly files: Readonly<Record<string, ToolMethod>>;
```

### genie

```ts
readonly genie: Readonly<Record<string, ToolMethod>>;
```

### lakebase

```ts
readonly lakebase: Readonly<{
  query: ToolMethod<z.input<typeof lakebaseQueryToolSchema>>;
}>;
```
