import { type IncomingMessage, request, type ServerResponse } from "node:http";

// The accepted subset of Analytics v1 and the forwarded bytes must match the
// guide's Node relay (docs/docs/clickstream.md). tools/clickstream-relay.test.ts
// runs one table against both. Node built-ins only.

const prefix = "databricks.app.analytics.";
const BODY_LIMIT = 65536;
const MAX_RECORDS = 25;
const thresholds = new Map<string, [number, number]>([
  ["lcp", [2500, 4000]],
  ["inp", [200, 500]],
  ["cls", [0.1, 0.25]],
  ["fcp", [1800, 3000]],
  ["ttfb", [800, 1800]],
]);
const navigationTypes = [
  "navigate",
  "reload",
  "back_forward",
  "back_forward_cache",
  "prerender",
  "restore",
];
const reserved =
  /(^|[._])(analytics|identity|session|telemetry|url|user|users|email|password|passwd|secret|token|authorization|cookie|username|ip|credential|api_key|private_key|html|dom|selector|selectors|stack|stacktrace|text|input|referrer)([._]|$)/;

type Value = Record<string, unknown>;
type Attribute = { key: string; value: Value };
type LogRecord = {
  timeUnixNano: string;
  eventName: string;
  attributes: Attribute[];
};

class Invalid extends Error {
  constructor(readonly status = 400) {
    super();
  }
}

function fail(): never {
  throw new Invalid();
}

function validName(name: string) {
  return (
    name.length <= 128 &&
    /^[a-z][a-z0-9]*([._][a-z0-9]+)*$/.test(name) &&
    !reserved.test(name)
  );
}

function clean(input: unknown): LogRecord {
  const { timeUnixNano, eventName, attributes } = input as Partial<LogRecord>;
  if (
    typeof timeUnixNano !== "string" ||
    typeof eventName !== "string" ||
    !/^[1-9]\d{0,19}$/.test(timeUnixNano) ||
    !Array.isArray(attributes)
  )
    fail();
  const fields = new Map<string, Value>();
  for (const { key, value } of attributes as Attribute[]) {
    if (
      typeof key !== "string" ||
      !key.startsWith(prefix) ||
      Object.keys(value).length !== 1
    )
      fail();
    const name = key.slice(prefix.length);
    if (fields.has(name)) fail();
    fields.set(name, value);
  }
  function take(key: string, kind = "stringValue") {
    const value = fields.get(key)?.[kind];
    fields.delete(key);
    if (
      kind === "stringValue"
        ? typeof value !== "string" || !value
        : typeof value !== "number" || !Number.isFinite(value) || value < 0
    )
      fail();
    return value as string & number;
  }
  if (
    fields.get("schema.version")?.intValue !== "1" ||
    take("event.name") !== eventName
  )
    fail();
  fields.delete("schema.version");
  take("event.id");
  take("session.id");
  if (fields.has("page.path")) take("page.path");
  const type = take("event.type");
  if (type === "web_vital") {
    const bounds = thresholds.get(eventName);
    if (!bounds) fail();
    const [good, poor] = bounds;
    const value = take("web_vital.value", "doubleValue");
    take("web_vital.delta", "doubleValue");
    take("web_vital.sample_id");
    if (take("web_vital.unit") !== (eventName === "cls" ? "score" : "ms"))
      fail();
    const rating =
      value <= good ? "good" : value > poor ? "poor" : "needs_improvement";
    if (take("web_vital.rating") !== rating) fail();
    if (
      fields.has("web_vital.navigation_type") &&
      !navigationTypes.includes(take("web_vital.navigation_type"))
    )
      fail();
  } else if (type === "action") {
    if (
      !validName(eventName) ||
      /\d{1,3}(\.\d{1,3}){3}|[a-z0-9_]{20,}\.[a-z0-9_]{20,}/.test(eventName)
    )
      fail();
    if (fields.size > 50) fail();
    for (const [key, v] of fields) {
      if (
        !key.startsWith("properties.") ||
        !validName(key.slice("properties.".length))
      )
        fail();
      if (
        !(
          typeof v.stringValue === "string" ||
          typeof v.boolValue === "boolean" ||
          (typeof v.doubleValue === "number" &&
            Number.isFinite(v.doubleValue)) ||
          (typeof v.intValue === "string" &&
            /^-?\d+$/.test(v.intValue) &&
            Number.isSafeInteger(Number(v.intValue)))
        )
      )
        fail();
    }
    fields.clear();
  } else if (type !== "page_view" || eventName !== "page_view") fail();
  if (fields.size) fail();
  return {
    timeUnixNano,
    eventName,
    attributes: (attributes as Attribute[]).map(({ key, value }) => ({
      key,
      value,
    })),
  };
}

/** Validate a parsed Analytics v1 batch and rebuild it from allowed fields only. */
function rebuild(body: unknown): Buffer {
  try {
    const resources = (body as { resourceLogs: unknown[] }).resourceLogs;
    const scopes = (resources[0] as { scopeLogs: unknown[] }).scopeLogs;
    const records = (scopes[0] as { logRecords: unknown[] }).logRecords;
    if (
      !Array.isArray(resources) ||
      resources.length !== 1 ||
      !Array.isArray(scopes) ||
      scopes.length !== 1 ||
      !Array.isArray(records) ||
      !records.length
    )
      fail();
    if (records.length > MAX_RECORDS) throw new Invalid(413);
    return Buffer.from(
      JSON.stringify({
        resourceLogs: [{ scopeLogs: [{ logRecords: records.map(clean) }] }],
      }),
    );
  } catch (error) {
    throw error instanceof Invalid ? error : new Invalid();
  }
}

/** The loopback OTLP/HTTP logs URL, or undefined for an absent or unsupported endpoint. */
export function collectorUrl(endpoint: string | undefined): URL | undefined {
  if (
    !endpoint ||
    !/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?(\/v1\/logs)?\/?$/.test(
      endpoint,
    )
  )
    return;
  try {
    const url = new URL("/v1/logs", endpoint);
    return url.port === "0" ? undefined : url;
  } catch {
    return;
  }
}

function forward(url: URL, data: Buffer): Promise<number> {
  return new Promise((resolve) => {
    const req = request(
      url,
      {
        method: "POST",
        agent: false,
        signal: AbortSignal.timeout(5000),
        headers: {
          Host: url.host,
          "Content-Type": "application/json",
          "Content-Length": data.length,
          "Accept-Encoding": "identity",
          Connection: "close",
        },
      },
      async (res) => {
        try {
          const status = res.statusCode ?? 0;
          if (status < 200 || status >= 300) fail();
          const chunks: Buffer[] = [];
          let size = 0;
          for await (const chunk of res as AsyncIterable<Buffer>) {
            size += chunk.length;
            if (size > BODY_LIMIT) fail();
            chunks.push(chunk);
          }
          const result: unknown = size
            ? JSON.parse(
                new TextDecoder("utf-8", { fatal: true }).decode(
                  Buffer.concat(chunks),
                ),
              )
            : {};
          if (typeof result !== "object" || !result || Array.isArray(result))
            fail();
          const partial =
            (result as { partialSuccess?: unknown }).partialSuccess ?? {};
          if (typeof partial !== "object" || !partial || Array.isArray(partial))
            fail();
          const rejected = (partial as { rejectedLogRecords?: unknown })
            .rejectedLogRecords;
          resolve(
            rejected === undefined || rejected === 0 || rejected === "0"
              ? 204
              : 502,
          );
        } catch {
          res.destroy();
          resolve(502);
        }
      },
    );
    req.on("error", () => resolve(502));
    req.end(data);
  });
}

async function readBody(req: IncomingMessage): Promise<Buffer | undefined> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > BODY_LIMIT) return;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/** A fixed one-minute budget of batches per caller. Returns false once spent. */
export function batchBudget(perMinute: number, now = () => Date.now()) {
  let window = 0;
  const counts = new Map<string, number>();
  return (key: string) => {
    const current = Math.floor(now() / 60000);
    if (current !== window || counts.size > 10000) {
      window = current;
      counts.clear();
    }
    const count = (counts.get(key) ?? 0) + 1;
    counts.set(key, count);
    return count <= perMinute;
  };
}

export interface RelayOptions {
  /** Read per request, so a missing endpoint answers 503 rather than failing startup. */
  endpoint: () => string | undefined;
  /** Return false to answer 429. */
  allow?: (key: string) => boolean;
}

/**
 * Handle `POST` of an Analytics v1 batch from the app's own pages. Reads the
 * unparsed body (at most 64 KiB) and answers with an empty status only.
 */
export function relayHandler({ endpoint, allow }: RelayOptions) {
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const send = (status: number) => {
      if (status === 413) res.setHeader("Connection", "close");
      res.statusCode = status;
      res.end();
    };
    const media = String(req.headers["content-type"] ?? "")
      .split(";")[0]
      .trim()
      .toLowerCase();
    if (media !== "application/json") return send(415);
    const site = req.headers["sec-fetch-site"];
    if (site !== undefined && site !== "same-origin") return send(403);
    const caller = req.headers["x-forwarded-user"];
    const key =
      (typeof caller === "string" && caller) ||
      req.socket.remoteAddress ||
      "unknown";
    if (allow && !allow(key)) return send(429);
    if (Number(req.headers["content-length"]) > BODY_LIMIT) return send(413);
    let data: Buffer;
    try {
      const raw = await readBody(req);
      if (!raw) return send(413);
      data = rebuild(
        JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw)),
      );
    } catch (error) {
      return send(error instanceof Invalid ? error.status : 400);
    }
    const url = collectorUrl(endpoint());
    if (!url) return send(503);
    send(await forward(url, data));
  };
}
