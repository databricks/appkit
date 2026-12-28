import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type IncomingHttpHeaders } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

import { relayHandler } from "../packages/appkit/src/plugins/clickstream/relay";

const root = fileURLToPath(new URL("../", import.meta.url));
export const route = "/_analytics/v1/logs";
export const auth = { "x-fixture-access": "allowed" };
export type Host = "node" | "python" | "appkit";
export const appkitRoute = "/api/clickstream/logs";

export function hasPython() {
  const result = spawnSync("python3", [
    "-c",
    "import sys; sys.exit(42 if sys.version_info < (3,10) else 0)",
  ]);
  if (result.status === 0) return true;
  const message =
    "Install Python 3.10+ as python3 to run Clickstream relay tests";
  const missing =
    result.error && "code" in result.error && result.error.code === "ENOENT";
  if (process.env.CI || (!missing && result.status !== 42))
    throw new Error(message, { cause: result.error });
  console.warn(message);
  return false;
}

export function example(title: string) {
  const guide = readFileSync(join(root, "docs/docs/clickstream.md"), "utf8");
  const matches = [
    ...guide.matchAll(/^```\w+ title="([^"]+)"\n([\s\S]*?)^```$/gm),
  ].filter((match) => match[1] === title);
  if (matches.length !== 1)
    throw new Error(`Expected one ${title} example, found ${matches.length}`);
  return matches[0][2];
}

export async function collector() {
  const requests: {
    method?: string;
    path?: string;
    headers: IncomingHttpHeaders;
    body: string;
  }[] = [];
  const response = { status: 200, body: "{}", hang: false };
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req.setEncoding("utf8")) body += chunk;
    requests.push({
      method: req.method,
      path: req.url,
      headers: req.headers,
      body,
    });
    if (response.hang) return;
    res
      .writeHead(response.status, { location: "/redirected" })
      .end(response.body);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Expected TCP listener");
  return {
    endpoint: `http://127.0.0.1:${address.port}`,
    requests,
    response,
    close() {
      server.close();
      server.closeAllConnections();
    },
  };
}

const nodeHost = `
import express from ${JSON.stringify(createRequire(join(root, "packages/appkit/package.json")).resolve("express"))};
import { relay } from './relay.mjs';
const app = express();
app.use((req,res,next) => req.headers['x-fixture-access'] === 'allowed' ? next() : res.status(401).end());
app.use(express.static('public'));
app.post('${route}', express.json({limit:'64kb'}), relay);
app.use(express.json({limit:'1mb'}));
app.post('/parsed', relay);
app.use((err,req,res,next) => res.status(err.status || 500).end());
const server = app.listen(0,'127.0.0.1', () => console.log(server.address().port));
`;

const pythonHost = `
from pathlib import Path
from wsgiref.simple_server import make_server
from relay import application, relay

def host(env, start):
    if env.get('HTTP_X_FIXTURE_ACCESS') != 'allowed':
        start('401 Unauthorized', [])
        return []
    if env['REQUEST_METHOD'] == 'GET' and env['PATH_INFO'] in ('/', '/clickstream.js'):
        js = env['PATH_INFO'] == '/clickstream.js'
        start('200 OK', [('Content-Type', 'text/javascript' if js else 'text/html')])
        return [Path('public', 'clickstream.js' if js else 'index.html').read_bytes()]
    if env['PATH_INFO'] == '/direct':
        body = env['wsgi.input'].read(int(env['CONTENT_LENGTH']))
        status = relay(env.get('CONTENT_TYPE', ''), body)
        start(f'{status} Test', [])
        return []
    return application(env, start)

with make_server('127.0.0.1', 0, host) as server:
    print(server.server_port, flush=True)
    server.serve_forever()
`;

export async function startHost(
  host: Host,
  endpoint: string,
  page?: { html: string; script: Uint8Array },
) {
  if (host === "appkit") {
    if (page) throw new Error("The appkit host serves no page");
    return appkitHost(endpoint);
  }
  const node = host === "node";
  const filename = node ? "relay.mjs" : "relay.py";
  const source = example(filename);
  const cwd = mkdtempSync(join(tmpdir(), "clickstream-"));
  writeFileSync(join(cwd, filename), source);
  if (page) {
    mkdirSync(join(cwd, "public"));
    writeFileSync(join(cwd, "public/index.html"), page.html);
    writeFileSync(join(cwd, "public/clickstream.js"), page.script);
  }
  const script = node ? "host.mjs" : "host.py";
  writeFileSync(join(cwd, script), node ? nodeHost : pythonHost);
  const child = spawn(node ? process.execPath : "python3", [script], {
    cwd,
    env: { PATH: process.env.PATH, OTEL_EXPORTER_OTLP_ENDPOINT: endpoint },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  const closed = new Promise<void>((resolve) =>
    child.once("close", () => resolve()),
  );
  async function close() {
    child.kill();
    await closed;
    rmSync(cwd, { recursive: true, force: true });
  }
  try {
    const lines = createInterface({ input: child.stdout });
    const [port] = await Promise.race([
      once(lines, "line", { signal: AbortSignal.timeout(5000) }),
      closed.then(() => {
        throw new Error(`Host failed: ${stderr}`);
      }),
      once(child, "error").then(([error]) => {
        throw error;
      }),
    ]);
    return { url: `http://127.0.0.1:${port}`, close };
  } catch (error) {
    await close();
    throw error;
  }
}

// The clickstream() plugin's handler, in process behind the same test-only auth gate.
async function appkitHost(endpoint: string) {
  const handler = relayHandler({ endpoint: () => endpoint });
  const server = createServer((req, res) => {
    if (req.headers["x-fixture-access"] !== "allowed") {
      res.statusCode = 401;
      return res.end();
    }
    if (req.method !== "POST" || req.url !== appkitRoute) {
      res.statusCode = 404;
      return res.end();
    }
    void handler(req, res);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Expected TCP listener");
  return {
    url: `http://127.0.0.1:${address.port}`,
    async close() {
      server.closeAllConnections();
      server.close();
    },
  };
}
