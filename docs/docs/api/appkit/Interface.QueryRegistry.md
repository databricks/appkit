# Interface: QueryRegistry

Named analytics queries, keyed by query name. AppKit's type generator fills
it in (`declare module "@databricks/appkit"`) from `config/queries/`.

## Indexable

```ts
[key: string]: {
  name: string;
  parameters: Record<string, unknown>;
  result: unknown[];
}
```
