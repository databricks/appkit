{{if .plugins.mcp -}}
import { tool } from '@databricks/appkit';
import type { McpPluginConfig } from '@databricks/appkit/beta';
import { z } from 'zod';

// The tools `/mcp` serves. The config lives in its own module (not server.ts,
// which starts the app) so the tests serve exactly the same set as the app.
// See https://developers.databricks.com/docs/appkit/v0/plugins/mcp.

// Runs as the App service principal, with the App's own access.
const app_identity = tool({
  description: 'Returns the Databricks identity of the app service principal.',
  schema: z.object({}),
  runAs: 'app',
  annotations: { effect: 'read' },
  execute: async (_args, ctx) => {
    const me = await ctx.client.currentUser.me({});
    return { id: me.id, userName: me.userName };
  },
});

// Runs as the calling user, with the caller's token: ctx.client is the
// caller's WorkspaceClient.
const caller_identity = tool({
  description: 'Returns the Databricks user the MCP caller is signed in as.',
  schema: z.object({}),
  runAs: 'user',
  // A default scope every app has, so it is not listed in databricks.yml.
  scopes: ['iam.current-user:read'],
  annotations: { effect: 'read' },
  execute: async (_args, ctx) => {
    const me = await ctx.client.currentUser.me({});
    return { id: me.id, userName: me.userName };
  },
});

export const mcpConfig: McpPluginConfig = {
  name: '{{.projectName}}',
  // `js` escapes the description for a JS string; it may contain quotes.
  description: '{{js .appDescription}}',
  tools() {
    return {
      app_identity,
      caller_identity,
    };
  },
};
{{- end}}
