{{if .plugins.mcp -}}
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Skeleton,
} from '@databricks/appkit-ui/react';
import { useEffect, useState } from 'react';
import { z } from 'zod';
import { readRpcResponse } from '../../../../shared/mcp-rpc';

const ServedTool = z.object({
  name: z.string(),
  description: z.string().optional(),
  annotations: z
    .object({
      readOnlyHint: z.boolean().optional(),
      destructiveHint: z.boolean().optional(),
    })
    .optional(),
});

// Only what the annotations say; a tool without them gets no label.
function hintLabel(tool: z.output<typeof ServedTool>): string | undefined {
  const hints = tool.annotations;
  if (!hints) return undefined;
  if (hints.readOnlyHint) return 'read-only';
  if (hints.destructiveHint) return 'destructive';
  if (hints.readOnlyHint === false) return 'writes';
  return undefined;
}

const ToolsListResponse = z.object({
  result: z.object({ tools: z.array(ServedTool) }).optional(),
  error: z.object({ message: z.string() }).optional(),
});

const MCP_HEADERS = {
  'content-type': 'application/json',
  accept: 'application/json, text/event-stream',
};

// Same-origin POST to the app's /mcp endpoint. The reply is plain JSON or an
// SSE event; only its `data: ` line carries the JSON-RPC response.
type ServedToolList = z.output<typeof ServedTool>[];

async function listTools(signal: AbortSignal): Promise<ServedToolList> {
  const response = await fetch('/mcp', {
    method: 'POST',
    headers: MCP_HEADERS,
    signal,
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/list',
      params: {},
    }),
  });
  const body = ToolsListResponse.safeParse(await readRpcResponse(response, 1));
  if (!body.success) throw new Error('Unexpected /mcp response');
  if (body.data.error) throw new Error(body.data.error.message);
  // A proxy or non-MCP JSON body (e.g. a 503 with {}) is not a tool list.
  if (!body.data.result) throw new Error('Unexpected /mcp response');
  return body.data.result.tools ?? [];
}

function Code({ children }: { children: string }) {
  return (
    <pre className="overflow-x-auto rounded-md bg-muted p-3 text-xs whitespace-pre-wrap">
      {children}
    </pre>
  );
}

export function McpPage() {
  const [tools, setTools] = useState<ServedToolList | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    // Strict Mode runs this effect twice: abort the first request and drop its result.
    const controller = new AbortController();
    listTools(controller.signal).then(
      (served) => {
        if (!controller.signal.aborted) setTools(served);
      },
      (e: unknown) => {
        if (!controller.signal.aborted) setError(e instanceof Error ? e.message : String(e));
      },
    );
    return () => controller.abort();
  }, []);

  return (
    <div className="space-y-6 w-full max-w-4xl mx-auto">
      <div>
        <h2 className="text-2xl font-bold text-foreground">MCP Server</h2>
        <p className="text-sm text-muted-foreground mt-1">
          The app serves its tools over MCP at <code>/mcp</code>. Register it
          with Unity Gateway to share them with MCP clients.
        </p>
      </div>

      <Card className="shadow-lg">
        <CardHeader>
          <CardTitle>Served tools</CardTitle>
        </CardHeader>
        <CardContent>
          {error && (
            <div className="text-destructive bg-destructive/10 p-3 rounded-md">
              Error: {error}
            </div>
          )}
          {!tools && !error && (
            <div className="space-y-2">
              <Skeleton className="h-4 w-3/4" />
              <Skeleton className="h-4 w-1/2" />
            </div>
          )}
          {tools && (
            <ul className="space-y-3 text-sm">
              {tools.map((tool) => (
                <li key={tool.name} className="border-b pb-3 last:border-b-0 last:pb-0">
                  <div className="font-medium">
                    {tool.name}
                    {hintLabel(tool) && (
                      <span className="ml-2 text-xs text-muted-foreground">{hintLabel(tool)}</span>
                    )}
                  </div>
                  <div className="text-muted-foreground">{tool.description}</div>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <Card className="shadow-lg">
        <CardHeader>
          <CardTitle>Register with Unity Gateway</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <p className="text-muted-foreground">
            After deploying, register the app as a Unity Catalog MCP service.
            The register command prints the exact Gateway URL.
          </p>
          <Code>npx @databricks/appkit mcp register &lt;catalog.schema.name&gt; --grant &lt;group&gt;</Code>
          <p className="text-muted-foreground">
            Clients then connect to{' '}
            <code>https://&lt;workspace-host&gt;/ai-gateway/mcp-services/&lt;catalog.schema.name&gt;</code>
            , for example:
          </p>
          <Code>claude mcp add --transport http &lt;name&gt; https://&lt;workspace-host&gt;/ai-gateway/mcp-services/&lt;catalog.schema.name&gt;</Code>
        </CardContent>
      </Card>
    </div>
  );
}
{{- end}}
