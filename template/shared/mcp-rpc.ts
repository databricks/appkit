{{if .plugins.mcp -}}
import { z } from 'zod';

const RpcMessage = z.looseObject({
  jsonrpc: z.literal('2.0'),
  id: z.union([z.string(), z.number(), z.null()]).optional(),
});

function parseMessage(data: string): z.output<typeof RpcMessage> {
  const parsed = RpcMessage.safeParse(JSON.parse(data));
  if (!parsed.success) throw new Error('Unexpected /mcp response');
  return parsed.data;
}

/** Read a JSON-RPC response, including from an SSE stream that stays open. */
export async function readRpcResponse(response: Response, id: number | string): Promise<unknown> {
  if (!response.ok) throw new Error(`/mcp responded ${response.status}`);
  if (!response.headers.get('content-type')?.toLowerCase().includes('text/event-stream')) {
    const message = parseMessage(await response.text());
    if (message.id !== id) throw new Error('Unexpected /mcp response ID');
    return message;
  }

  if (!response.body) throw new Error('Empty /mcp event stream');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let skipLF = false;
  let data: string[] = [];
  const line = (text: string): z.output<typeof RpcMessage> | undefined => {
    if (text === '') {
      if (!data.length) return undefined;
      const message = parseMessage(data.join('\n'));
      data = [];
      return message.id === id ? message : undefined;
    }
    if (text.startsWith('data:')) data.push(text.slice(5).replace(/^ /, ''));
    return undefined;
  };
  try {
    while (true) {
      const { value, done } = await reader.read();
      let chunk = decoder.decode(value, { stream: !done });
      if (skipLF && chunk) {
        if (chunk.startsWith('\n')) chunk = chunk.slice(1);
        skipLF = false;
      }
      buffer += chunk;
      let newline = buffer.search(/[\r\n]/);
      while (newline !== -1) {
        const isCR = buffer[newline] === '\r';
        const message = line(buffer.slice(0, newline));
        let width = 1;
        if (isCR && buffer[newline + 1] === '\n') width = 2;
        else if (isCR && newline + 1 === buffer.length) skipLF = true;
        buffer = buffer.slice(newline + width);
        if (message) return message;
        newline = buffer.search(/[\r\n]/);
      }
      if (done) {
        if (buffer) line(buffer);
        const message = line('');
        if (message) return message;
        throw new Error('/mcp event stream ended before a matching response');
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}
{{- end}}
