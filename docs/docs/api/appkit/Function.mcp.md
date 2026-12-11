# Function: mcp()

```ts
function mcp(config: McpPluginConfig): PluginData<typeof McpPlugin, BasePluginConfig, "mcp">;
```

Serve the tools returned by `config.tools(plugins)` as one MCP server at `POST /mcp`
(stateless streamable HTTP), for registration as a Unity Catalog MCP Service.

## Parameters

| Parameter | Type |
| ------ | ------ |
| `config` | [`McpPluginConfig`](Interface.McpPluginConfig.md) |

## Returns

[`PluginData`](TypeAlias.PluginData.md)\<*typeof* `McpPlugin`, [`BasePluginConfig`](Interface.BasePluginConfig.md), `"mcp"`\>
