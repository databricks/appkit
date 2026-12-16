# Function: mcp()

```ts
function mcp(config: McpPluginConfig): PluginData<typeof McpPlugin, BasePluginConfig, "mcp">;
```

Serve one MCP server at `POST /mcp` (stateless streamable HTTP), for
registration as a Unity Catalog MCP Service. It serves the tools returned by
`config.tools(plugins)`, or, without `tools`, the server discovered from
`server/mcp/`: `mcp.md` and one `tool()` per file in `tools/`.

## Parameters

| Parameter | Type |
| ------ | ------ |
| `config` | [`McpPluginConfig`](Interface.McpPluginConfig.md) |

## Returns

[`PluginData`](TypeAlias.PluginData.md)\<*typeof* `McpPlugin`, [`BasePluginConfig`](Interface.BasePluginConfig.md), `"mcp"`\>
