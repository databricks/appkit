{{if .plugins.mcp -}}
import { tool } from '@databricks/appkit';
{{- if .plugins.analytics}}
import { getWarehouseId } from '@databricks/appkit';
{{- end}}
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
{{- if .plugins.analytics}}

// Runs as the calling user, with the caller's token: ctx.client is the
// caller's WorkspaceClient. Needs `sql` in the app's user_api_scopes.
const caller_identity = tool({
  description: 'Runs SELECT current_user() on the app SQL warehouse as the calling user.',
  schema: z.object({}),
  runAs: 'user',
  scopes: ['sql'],
  annotations: { effect: 'read' },
  execute: async (_args, ctx) => {
    const warehouseId = await getWarehouseId();
    const response = await ctx.client.statementExecution.executeStatement({
      warehouseId,
      statement: 'SELECT current_user()',
      waitTimeout: '30s',
      disposition: 'INLINE',
      format: 'JSON_ARRAY',
      rowLimit: BigInt(1),
    });
    const user = response.result?.dataArray?.[0]?.[0];
    if (response.status?.state !== 'SUCCEEDED' || typeof user !== 'string') {
      throw new Error(`The warehouse query ended in state ${response.status?.state ?? 'unknown'}.`);
    }
    return { user };
  },
});
{{- end}}

export const mcpConfig: McpPluginConfig = {
  name: '{{.projectName}}',
  description: '{{.appDescription}}',
  tools({{if .plugins.analytics}}plugins{{end}}) {
    return {
      app_identity,
{{- if .plugins.analytics}}
      caller_identity,
      // Serves config/queries/hello_world.sql as query.hello_world, running as
      // the App (a .sql file, not .obo.sql).
      ...plugins.analytics.queries({ only: ['hello_world'] }),
{{- end}}
    };
  },
};
{{- end}}
