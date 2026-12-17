# Type Alias: ToolPlugins

```ts
type ToolPlugins = ScopedPluginMap<ReturnType<SdkPluginFactory>[]> & Readonly<Record<string, unknown>>;
```

The SDK plugin APIs available to a tool; cast custom plugin APIs from unknown.
