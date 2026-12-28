# Clickstream for Apps Analytics (beta)

Record page views, actions and Web Vitals on the Apps Analytics page without constructing OpenTelemetry records. After enabling app telemetry, adding the [AppKit plugin](#appkit-apps) or a [relay](#mount-a-same-origin-relay) and redeploying, initialize the browser client once, after any required consent:

```ts
import { clickstream } from "@databricks/appkit/beta/clickstream";

clickstream.init({ webVitals: true });

// In your export success handler:
clickstream.track("report_exported", { format: "csv", rows: 1240 });
```

This is separate from the [SQL Analytics plugin](./plugins/analytics.md) and [AppKit usage reporting](./privacy.mdx). An upgrade or import alone does not start collection. The collector runs alongside the app. A request to `localhost` in the browser would go to the visitor's machine instead.

## AppKit apps

Add the [`clickstream()` plugin](./plugins/clickstream.md). It receives the browser's batches at `POST /api/clickstream/logs`, validates them and forwards them to the app's telemetry collector. You copy no relay.

```ts
import { createApp, server } from "@databricks/appkit";
import { clickstream } from "@databricks/appkit/beta";

await createApp({
  plugins: [server(), clickstream({ webVitals: true })],
});
```

In the client, `clickstream.init()` reads the plugin's route and defaults from the page, so it needs no options. Options you pass win over the plugin's defaults. Without the plugin, the client posts to `/_analytics/v1/logs`.

## Install the browser client

In a frontend build project, install the full SDK and keep its lockfile. The beta import bundles only the standalone browser client and `web-vitals`. It needs no React or AppKit server. Target ES2022 module browsers with Web Crypto (HTTPS or localhost), fetch and TextEncoder.

```sh
npm install --save-dev --save-exact @databricks/appkit
```

For a Python deployment, keep the npm project **outside** the Python source tree. Before each upload, run this from that build project with `../python-app/static` already present:

```sh
npm ci
entry=$(node -p "require.resolve('@databricks/appkit/beta/clickstream')")
cp "$entry" ../python-app/static/clickstream.js
```

Deploy only `python-app/`. Include the generated JavaScript with its license notice in the artifact, not source control. Do not upload `node_modules`, the npm lockfile or a root `package.json`, which triggers a Node build on Apps. Serve the file as JavaScript and use a module script on the page:

```html
<script type="module">
  import { clickstream } from "/static/clickstream.js";
  clickstream.init({ webVitals: true });
</script>
```

## Choose what to collect

- `init()` sends one initial page view. Repeating it while running has no effect. In a single-page app, call `clickstream.page()` after each committed navigation. The client does not patch browser history or capture clicks, forms or text.
- Both options default to false. `webVitals: true` reports supported LCP, INP, CLS, FCP and TTFB measurements for the document. `includePath: true` adds the pathname only, without query, fragment or referrer. Review your routes first. Without paths, counts still work but route breakdowns do not.
- Use fixed lowercase action names and property keys beginning with a letter, with letters, digits, dots or underscores between words. Use at most 128 characters. Invalid actions such as `Report Exported` or `user_count` are dropped. Invalid paths and properties are omitted. The client keeps up to 50 valid properties in key order: booleans, finite numbers and strings up to 1,024 characters. Filters for reserved names and private-looking values are not a substitute for reviewing your data.
- A random session ID and last activity time live in tab `sessionStorage`, or memory if unavailable. The ID changes after 30 idle minutes. When a popup inherits the same ID as its same-origin opener, Clickstream starts a distinct session and keeps it across reloads. Use `noopener` when opening new windows to prevent storage copying, especially if the opener might close or navigate away before initialization. No user ID or cookie identifies the session.
- Delivery is best effort. The client holds one pending batch (25 records or 48 KiB), sends after five seconds or when the page becomes hidden and drops overflow. There is no retry or disk queue. `await clickstream.flush()` waits for a delivery attempt, not ingestion. `clickstream.shutdown()` stops collection and discards unsent records. It cannot recall a sent request. Calls before initialization or after shutdown do not buffer. You can initialize again.

To roll back, stop calling `init` and remove the import before downgrading. Refresh cached static assets and keep the relay available until old pages expire. Rows already collected follow your telemetry retention policy.

## Mount a same-origin relay

For apps without the AppKit plugin, copy **one** handler below. Mount `POST /_analytics/v1/logs` behind your app's authentication, origin checks and rate limits. Do not enable wildcard CORS. Set a 64 KiB request limit at the proxy or parser. Use fixed names and reviewed business values, never free text, personal data or credentials. The relay restricts the envelope but cannot tell whether a value is private. Clients can fabricate events. Do not use them for billing, audit or authorization.

Both examples read `OTEL_EXPORTER_OTLP_ENDPOINT` on the server only. They support a loopback HTTP receiver such as `http://localhost:4314` with an optional `/v1/logs` suffix. A Unix socket or gRPC receiver needs a different exporter. Never send a workspace token or collector address to the browser.

### Which records the relays accept

These handlers accept a subset of the [App Analytics v1 schema](https://docs.databricks.com/aws/en/dev-tools/databricks-apps/app-analytics-queries). Send a batch in `resourceLogs[0].scopeLogs[0].logRecords`, not a bare record. Although v1 makes the session optional, the Analytics reader tested with these examples requires `databricks.app.analytics.session.id` on every record. Reuse an opaque ID for the originating session. If you copy a payload from the reference, add that attribute before sending it.

The relays reject the entire batch with `400` if an action name is invalid or a Web Vital's unit or rating disagrees with its metric and cumulative value. They preserve the optional `web_vital.navigation_type` only on Web Vitals, using the six v1 values. Producers still own path and property sanitization. Check app attribution in your telemetry table, especially if several apps share it: these examples do not copy client resource metadata or set `service.name`.

### Express 4 on Node.js 22

```js title="relay.mjs"
import { request } from "node:http";

const prefix = "databricks.app.analytics.";
const limit = 65536;
const thresholds = new Map([
  ["lcp", [2500, 4000]], ["inp", [200, 500]], ["cls", [0.1, 0.25]],
  ["fcp", [1800, 3000]], ["ttfb", [800, 1800]],
]);
const navigationTypes = ["navigate", "reload", "back_forward", "back_forward_cache", "prerender", "restore"];
const reserved = /(^|[._])(analytics|identity|session|telemetry|url|user|users|email|password|passwd|secret|token|authorization|cookie|username|ip|credential|api_key|private_key|html|dom|selector|selectors|stack|stacktrace|text|input|referrer)([._]|$)/;

function validName(name) {
  return name.length <= 128 && /^[a-z][a-z0-9]*([._][a-z0-9]+)*$/.test(name) && !reserved.test(name);
}

function clean({ timeUnixNano, eventName, attributes }) {
  if (typeof timeUnixNano !== "string" || !/^[1-9]\d{0,19}$/.test(timeUnixNano) || !Array.isArray(attributes)) throw Error();
  const fields = new Map();
  for (const { key, value } of attributes) {
    if (typeof key !== "string" || !key.startsWith(prefix) || Object.keys(value).length !== 1) throw Error();
    const name = key.slice(prefix.length);
    if (fields.has(name)) throw Error();
    fields.set(name, value);
  }
  function take(key, kind = "stringValue") {
    const value = fields.get(key)?.[kind];
    fields.delete(key);
    if (kind === "stringValue" ? typeof value !== "string" || !value : !Number.isFinite(value) || value < 0) throw Error();
    return value;
  }
  if (fields.get("schema.version")?.intValue !== "1" || take("event.name") !== eventName) throw Error();
  fields.delete("schema.version");
  take("event.id");
  take("session.id");
  if (fields.has("page.path")) take("page.path");
  const type = take("event.type");
  if (type === "web_vital") {
    if (!thresholds.has(eventName)) throw Error();
    const [good, poor] = thresholds.get(eventName);
    const value = take("web_vital.value", "doubleValue");
    take("web_vital.delta", "doubleValue");
    take("web_vital.sample_id");
    if (take("web_vital.unit") !== (eventName === "cls" ? "score" : "ms")) throw Error();
    const rating = value <= good ? "good" : value > poor ? "poor" : "needs_improvement";
    if (take("web_vital.rating") !== rating) throw Error();
    if (fields.has("web_vital.navigation_type") && !navigationTypes.includes(take("web_vital.navigation_type"))) throw Error();
  } else if (type === "action") {
    if (!validName(eventName) || /\d{1,3}(\.\d{1,3}){3}|[a-z0-9_]{20,}\.[a-z0-9_]{20,}/.test(eventName)) throw Error();
    if (fields.size > 50) throw Error();
    for (const [key, v] of fields) {
      if (!key.startsWith("properties.") || !validName(key.slice("properties.".length))) throw Error();
      if (!(typeof v.stringValue === "string" || typeof v.boolValue === "boolean" || Number.isFinite(v.doubleValue) ||
        (typeof v.intValue === "string" && /^-?\d+$/.test(v.intValue) && Number.isSafeInteger(Number(v.intValue))))) throw Error();
    }
    fields.clear();
  } else if (type !== "page_view" || eventName !== "page_view") throw Error();
  if (fields.size) throw Error();
  return { timeUnixNano, eventName, attributes: attributes.map(({ key, value }) => ({ key, value })) };
}

function forward(url, data) {
  return new Promise((resolve) => {
    const req = request(url, {
      method: "POST", agent: false, signal: AbortSignal.timeout(5000),
      headers: { Host: url.host, "Content-Type": "application/json", "Content-Length": data.length,
        "Accept-Encoding": "identity", Connection: "close" },
    }, async (res) => {
      try {
        if (res.statusCode < 200 || res.statusCode >= 300) throw Error();
        const chunks = [];
        let size = 0;
        for await (const chunk of res) {
          size += chunk.length;
          if (size > limit) throw Error();
          chunks.push(chunk);
        }
        const result = size ? JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))) : {};
        const partial = result.partialSuccess === undefined ? {} : result.partialSuccess;
        if (typeof result !== "object" || Array.isArray(result) || typeof partial !== "object" || Array.isArray(partial)) throw Error();
        resolve([undefined, 0, "0"].includes(partial.rejectedLogRecords) ? 204 : 502);
      } catch {
        res.destroy();
        resolve(502);
      }
    });
    req.on("error", () => resolve(502));
    req.end(data);
  });
}

export async function relay(req, res) {
  if (!req.is("application/json")) return res.status(415).end();
  let data;
  try {
    if (Buffer.byteLength(JSON.stringify(req.body)) > limit) return res.status(413).end();
    const resources = req.body.resourceLogs;
    const scopes = resources[0].scopeLogs;
    const records = scopes[0].logRecords;
    if (!Array.isArray(resources) || resources.length !== 1 || !Array.isArray(scopes) || scopes.length !== 1 || !Array.isArray(records) || !records.length) throw Error();
    if (records.length > 25) return res.status(413).end();
    data = Buffer.from(JSON.stringify({ resourceLogs: [{ scopeLogs: [{ logRecords: records.map(clean) }] }] }));
  } catch {
    return res.status(400).end();
  }
  const endpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
  if (!/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?(\/v1\/logs)?\/?$/.test(endpoint)) return res.status(503).end();
  try {
    const url = new URL("/v1/logs", endpoint);
    if (url.port === "0") throw Error();
    res.status(await forward(url, data)).end();
  } catch {
    res.status(503).end();
  }
}
```

In Express, register it after your access checks. Handle parser errors with an empty 400 or 413 response rather than logging the request body.

```js
import express from "express";
import { relay } from "./relay.mjs";

app.post("/_analytics/v1/logs", express.json({ limit: "64kb" }), relay);
```

With the [AppKit server](./plugins/server.md), add this callback to `createApp`. The server parses JSON before extensions. Don't read the stream again. The handler checks the parsed size, but your proxy or host parser must enforce the limit before parsing.

```js
onPluginsReady(appkit) {
  appkit.server.extend((app) => {
    app.post("/_analytics/v1/logs", relay);
  });
}
```

### Python WSGI

```python title="relay.py"
import http.client
import json
import math
import os
import re
import socket
import threading
import time
from http import HTTPStatus
from urllib.parse import urlsplit

PREFIX = "databricks.app.analytics."
LIMIT = 65536
THRESHOLDS = {"lcp": (2500, 4000), "inp": (200, 500), "cls": (0.1, 0.25),
              "fcp": (1800, 3000), "ttfb": (800, 1800)}
NAVIGATION_TYPES = ("navigate", "reload", "back_forward", "back_forward_cache", "prerender", "restore")
RESERVED = re.compile(
    r"(^|[._])(analytics|identity|session|telemetry|url|user|users|email|password|passwd|secret|token|"
    r"authorization|cookie|username|ip|credential|api_key|private_key|html|dom|selector|selectors|stack|"
    r"stacktrace|text|input|referrer)([._]|$)"
)


def valid_name(name):
    return (len(name) <= 128 and re.fullmatch(r"[a-z][a-z0-9]*([._][a-z0-9]+)*", name)
            and not RESERVED.search(name))


def number(value):
    return type(value) in (int, float) and math.isfinite(value)


def clean(record):
    timestamp = record["timeUnixNano"]
    name = record["eventName"]
    if not re.fullmatch(r"[1-9][0-9]{0,19}", timestamp) or not isinstance(record["attributes"], list):
        raise ValueError
    fields, attributes = {}, []
    for item in record["attributes"]:
        key, value = item["key"], item["value"]
        if not key.startswith(PREFIX) or not isinstance(value, dict) or len(value) != 1:
            raise ValueError
        field = key[len(PREFIX):]
        if field in fields:
            raise ValueError
        fields[field] = value
        attributes.append({"key": key, "value": value})

    def take(key):
        value = fields.pop(key)["stringValue"]
        if not isinstance(value, str) or not value:
            raise ValueError
        return value

    if fields.pop("schema.version") != {"intValue": "1"} or take("event.name") != name:
        raise ValueError
    take("event.id")
    take("session.id")
    if "page.path" in fields:
        take("page.path")
    kind = take("event.type")
    if kind == "web_vital":
        good, poor = THRESHOLDS[name]
        value = fields.pop("web_vital.value")["doubleValue"]
        delta = fields.pop("web_vital.delta")["doubleValue"]
        if not number(value) or value < 0 or not number(delta) or delta < 0:
            raise ValueError
        take("web_vital.sample_id")
        if take("web_vital.unit") != ("score" if name == "cls" else "ms"):
            raise ValueError
        rating = "good" if value <= good else "poor" if value > poor else "needs_improvement"
        if take("web_vital.rating") != rating:
            raise ValueError
        if "web_vital.navigation_type" in fields and take("web_vital.navigation_type") not in NAVIGATION_TYPES:
            raise ValueError
    elif kind == "action":
        if not valid_name(name) or re.search(r"\d{1,3}(\.\d{1,3}){3}|[a-z0-9_]{20,}\.[a-z0-9_]{20,}", name):
            raise ValueError
        if len(fields) > 50:
            raise ValueError
        for key, value in fields.items():
            if not key.startswith("properties.") or not valid_name(key.removeprefix("properties.")):
                raise ValueError
            if not (isinstance(value.get("stringValue"), str) or isinstance(value.get("boolValue"), bool)
                    or number(value.get("doubleValue")) or (re.fullmatch(r"-?[0-9]+", value.get("intValue", ""))
                    and abs(int(value["intValue"])) < 2**53)):
                raise ValueError
        fields.clear()
    elif kind != "page_view" or name != "page_view":
        raise ValueError
    if fields:
        raise ValueError
    return {"timeUnixNano": timestamp, "eventName": name, "attributes": attributes}


def expire(sock):
    try:
        sock.shutdown(socket.SHUT_RDWR)
    except OSError:
        pass


def relay(content_type: str, body: bytes) -> int:
    if content_type.split(";")[0].strip().lower() != "application/json":
        return 415
    if len(body) > LIMIT:
        return 413
    try:
        resources = json.loads(body.decode("utf-8"))["resourceLogs"]
        scopes = resources[0]["scopeLogs"]
        records = scopes[0]["logRecords"]
        if len(resources) != 1 or len(scopes) != 1 or not isinstance(records, list) or not records:
            return 400
        if len(records) > 25:
            return 413
        logs = {"resourceLogs": [{"scopeLogs": [{"logRecords": [clean(r) for r in records]}]}]}
        data = json.dumps(logs, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode()
    except (ValueError, KeyError, TypeError, IndexError, AttributeError, OverflowError, RecursionError):
        return 400
    endpoint = os.environ.get("OTEL_EXPORTER_OTLP_ENDPOINT", "")
    if not re.fullmatch(r"http://(localhost|127\.0\.0\.1|\[::1\])(:[0-9]{1,5})?(/v1/logs)?/?", endpoint):
        return 503
    try:
        url = urlsplit(endpoint)
        if url.port == 0:
            return 503
        conn = http.client.HTTPConnection(url.hostname, url.port, timeout=5)
    except ValueError:
        return 503
    deadline = time.monotonic() + 5
    timer = None
    try:
        conn.connect()
        timer = threading.Timer(deadline - time.monotonic(), expire, args=(conn.sock,))
        timer.start()
        conn.request("POST", "/v1/logs", data, {"Host": url.netloc, "Content-Type": "application/json",
                     "Content-Length": str(len(data)), "Accept-Encoding": "identity", "Connection": "close"})
        with conn.getresponse() as response:
            if not 200 <= response.status < 300:
                return 502
            raw = response.read(LIMIT + 1)
            if len(raw) > LIMIT or response.length or time.monotonic() >= deadline:
                return 502
            result = json.loads(raw.decode("utf-8")) if raw else {}
            rejected = result.get("partialSuccess", {}).get("rejectedLogRecords", 0)
            return 204 if rejected == "0" or (number(rejected) and rejected == 0) else 502
    except (http.client.HTTPException, OSError, ValueError, AttributeError, RecursionError, OverflowError):
        return 502
    finally:
        if timer:
            timer.cancel()
        conn.close()


def application(env, start_response):
    if env["PATH_INFO"] != "/_analytics/v1/logs":
        status = 404
    elif env["REQUEST_METHOD"] != "POST":
        status = 405
    else:
        try:
            size = int(env.get("CONTENT_LENGTH") or "0")
            if size > LIMIT:
                status = 413
            elif size <= 0:
                status = 400
            else:
                body = env["wsgi.input"].read(size)
                status = relay(env.get("CONTENT_TYPE", ""), body) if len(body) == size else 400
        except ValueError:
            status = 400
    start_response(f"{status} {HTTPStatus(status).phrase}", [("Content-Length", "0")])
    return []
```

Mount `application` behind your WSGI access checks with the full path and a content length. In Flask (including Dash's Flask server), you can instead call `relay(request.content_type or "", request.get_data())` inside an authenticated POST route with a 64 KiB body limit and return `"", status`. FastAPI needs its own bounded ASGI route. Run the blocking `relay` function off the event loop. The WSGI wrapper is not a Streamlit or Gradio integration.

## Verify delivery

For a manual test, replace the example IDs and timestamp with fresh values (Unix nanoseconds as a decimal string). POST this JSON from an authenticated page to `/_analytics/v1/logs` with `Content-Type: application/json`.

```json title="action.json"
{"resourceLogs":[{"scopeLogs":[{"logRecords":[{
  "timeUnixNano":"1760000000000000000",
  "eventName":"report_exported",
  "attributes":[
    {"key":"databricks.app.analytics.schema.version","value":{"intValue":"1"}},
    {"key":"databricks.app.analytics.event.id","value":{"stringValue":"event-report_exported"}},
    {"key":"databricks.app.analytics.event.type","value":{"stringValue":"action"}},
    {"key":"databricks.app.analytics.event.name","value":{"stringValue":"report_exported"}},
    {"key":"databricks.app.analytics.session.id","value":{"stringValue":"tab-123"}},
    {"key":"databricks.app.analytics.properties.format","value":{"stringValue":"csv"}},
    {"key":"databricks.app.analytics.properties.rows","value":{"intValue":"1240"}}
  ]
}]}]}]}
```

A `204` means the collector accepted the batch, not that Analytics displayed it. Find the event ID in your configured telemetry logs table and match the session, time and name under **Analytics > Live Events**. Check **Analytics > Web Vitals** for metrics. A table row alone does not prove the reader accepted the event.

Expect `415` for non-JSON, `413` over 64 KiB or 25 records, `400` for malformed data and `503` for missing or unsupported receiver configuration. A five-second timeout, redirect, rejection, unreadable response or partial rejection returns `502`. The relay never returns the collector body.
