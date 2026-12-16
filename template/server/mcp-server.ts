{{if .plugins.mcp -}}
import { tool } from '@databricks/appkit';
{{- if .plugins.analytics}}
import { getWarehouseId, type WorkspaceClient } from '@databricks/appkit';
import { setTimeout } from 'node:timers/promises';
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

// The subset of a statement response this module reads.
interface StatementResponse {
  status?: { state?: string };
  statementId?: string;
  result?: { dataArray?: unknown[][] };
}

/**
 * Runs SELECT current_user() as `client`'s identity on the warehouse and polls
 * the statement to its end (1s doubling to 5s). One deadline signal covers
 * every request and the waits: when it fires, the statement is cancelled
 * best-effort and the caller gets a clear timeout error.
 */
export async function selectCurrentUser(
  client: WorkspaceClient,
  warehouseId: string,
  timeoutMs = 60_000,
): Promise<{ user: string }> {
  const signal = AbortSignal.timeout(timeoutMs);
  let statementId: string | undefined;
  let response: StatementResponse;
  try {
    response = await client.statementExecution.executeStatement(
      {
        warehouseId,
        statement: 'SELECT current_user()',
        waitTimeout: '30s',
        disposition: 'INLINE',
        format: 'JSON_ARRAY',
        rowLimit: BigInt(1),
      },
      { signal },
    );
    statementId = response.statementId;
    let delay = 1000;
    while (
      statementId &&
      (response.status?.state === 'PENDING' || response.status?.state === 'RUNNING')
    ) {
      await setTimeout(delay, undefined, { signal });
      delay = Math.min(delay * 2, 5000);
      response = await client.statementExecution.getStatementResult(
        { statementId },
        { signal },
      );
    }
  } catch (error) {
    if (!signal.aborted) throw error;
    // The deadline fired mid-statement: fire the cancel without waiting for it
    // (the signal is already aborted, so the call goes without the signal).
    if (statementId) {
      void client.statementExecution.cancelStatement({ statementId }).catch(() => {});
    }
    throw new Error('The warehouse query did not finish in time.');
  }
  if (response.status?.state !== 'SUCCEEDED') {
    throw new Error(`The warehouse query ended in state ${response.status?.state ?? 'unknown'}.`);
  }
  const user = response.result?.dataArray?.[0]?.[0];
  if (typeof user !== 'string') {
    throw new Error('The warehouse query returned no current_user() value.');
  }
  return { user };
}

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
    return selectCurrentUser(ctx.client, warehouseId);
  },
});
{{- end}}

export const mcpConfig: McpPluginConfig = {
  name: '{{.projectName}}',
  // `js` escapes the description for a JS string; it may contain quotes.
  description: '{{js .appDescription}}',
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
