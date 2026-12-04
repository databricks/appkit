# Interface: McpPluginConfig

Configuration for the beta [mcp](Function.mcp.md) plugin.

## Extends

- [`BasePluginConfig`](Interface.BasePluginConfig.md)

## Indexable

```ts
[key: string]: unknown
```

## Properties

### allowedOrigins?

```ts
optional allowedOrigins: string[];
```

Cross-origin browser origins to accept, e.g. `https://portal.example.com`.

***

### description?

```ts
optional description: string;
```

MCP server description reported to clients in `serverInfo`.

***

### host?

```ts
optional host: string;
```

#### Inherited from

[`BasePluginConfig`](Interface.BasePluginConfig.md).[`host`](Interface.BasePluginConfig.md#host)

***

### name

```ts
name: string;
```

MCP server name reported to clients in `serverInfo`.

#### Overrides

[`BasePluginConfig`](Interface.BasePluginConfig.md).[`name`](Interface.BasePluginConfig.md#name)

***

### streamConfig?

```ts
optional streamConfig: StreamConfig;
```

SSE stream configuration for this plugin's `executeStream()` calls (buffer
sizes, `maxEventSize`, TTL, heartbeat). Sets the plugin's StreamManager
defaults; a per-call `stream` config still overrides these. Use it to raise
`maxEventSize` above the 5 MiB default when a stream emits larger events.

#### Inherited from

[`BasePluginConfig`](Interface.BasePluginConfig.md).[`streamConfig`](Interface.BasePluginConfig.md#streamconfig)

***

### telemetry?

```ts
optional telemetry: TelemetryOptions;
```

#### Inherited from

[`BasePluginConfig`](Interface.BasePluginConfig.md).[`telemetry`](Interface.BasePluginConfig.md#telemetry)

***

### tools()

```ts
tools: (plugins: Plugins) => AgentTools;
```

Returns exactly the tools `/mcp` serves: toolkit entries and `tool()` definitions.

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `plugins` | [`Plugins`](TypeAlias.Plugins.md) |

#### Returns

[`AgentTools`](TypeAlias.AgentTools.md)
