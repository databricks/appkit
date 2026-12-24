# Workspace MCP plugin

<!-- AUTO-GENERATED: stability-banner-start -->
:::warning Beta plugin
This plugin is currently **beta**. APIs may change between minor releases. Import from `@databricks/appkit/beta`. See [Plugin Stability Tiers](./stability.md).
:::
<!-- AUTO-GENERATED: stability-banner-end -->

Use the beta `workspaceMcp` plugin to call configured Unity Catalog MCP services
from an AppKit server handler. The plugin uses the signed-in viewer's workspace
client for discovery and tool calls. The viewer needs access to the service and,
where required, a connection to the upstream provider.

```ts
import { createApp, server } from "@databricks/appkit";
import { workspaceMcp } from "@databricks/appkit/beta";

const appkit = await createApp({
  plugins: [
    server(),
    workspaceMcp({ services: { github: "system.ai.github" } }),
  ],
});

// Inside an authenticated request handler:
const github = appkit.asUser(req).workspaceMcp.service("github");
const releases = await github.callTool("list_releases", {
  owner: "databricks",
  repo: "appkit",
  perPage: 5,
});
```

Use `listTools()` to inspect the configured service's tool names and parameter
schemas. `callTool()` returns the text content of the response. Keep tool
selection and input validation in the authenticated server handler.

The viewer's Databricks authorization must include the `ai-gateway` scope.
The caller's workspace client must reach the Unity Gateway MCP endpoint over
HTTPS. Runtimes that expose a credential proxy over HTTP need a compatible
transport before using this plugin.
