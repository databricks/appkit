import type { BasePluginConfig } from "shared";

import { AppKitMcpClient } from "../../connectors/mcp/client";
import { getCallerContext } from "../../context";
import { Plugin, toPlugin } from "../../plugin";
import { defineManifest } from "../../registry";
import manifest from "./manifest.json";

interface WorkspaceMcpConfig extends BasePluginConfig {
  services?: Record<string, string>;
}

const serviceIdPattern = /^[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+$/;
const endpointName = "workspace";

class WorkspaceMcpPlugin extends Plugin<WorkspaceMcpConfig> {
  static manifest = defineManifest<"workspaceMcp">(manifest);

  exports() {
    const services = new Map(Object.entries(this.config.services ?? {}));
    for (const [alias, id] of services) {
      if (!serviceIdPattern.test(id)) {
        throw new Error(`Invalid Unity Catalog MCP service ID for '${alias}'`);
      }
    }

    const withService = async <T>(
      alias: string,
      operation: (client: AppKitMcpClient) => Promise<T>,
    ): Promise<T> => {
      const id = services.get(alias);
      if (!id) throw new Error("MCP service is not configured");
      const caller = getCallerContext();
      if (!caller) throw new Error("Workspace MCP requires a signed-in viewer");

      const host = await caller.client.getHost();
      const client = new AppKitMcpClient(
        host,
        async () => {
          const headers = new Headers();
          await caller.client.authenticate(headers);
          return Object.fromEntries(headers.entries());
        },
        {
          workspaceHostname: new URL(host).hostname,
          trustedHosts: new Set(),
          allowLocalhost: false,
        },
      );
      try {
        await client.connect({
          name: endpointName,
          url: `/ai-gateway/mcp-services/${id}`,
        });
        return await operation(client);
      } finally {
        await client.close();
      }
    };

    return {
      service: (alias: string) => ({
        listTools: () =>
          withService(alias, async (client) =>
            client.getAllToolDefinitions().map((tool) => ({
              ...tool,
              name: tool.name.slice(`mcp.${endpointName}.`.length),
            })),
          ),
        callTool: (tool: string, inputs: Record<string, unknown>) =>
          withService(alias, (client) =>
            client.callTool(`mcp.${endpointName}.${tool}`, inputs),
          ),
      }),
    };
  }
}

export const workspaceMcp = toPlugin(WorkspaceMcpPlugin);
