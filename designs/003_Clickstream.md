# 003 - Clickstream for Databricks App Analytics

Status: draft · Author: Victor Ditadi · 2026-12-17

## Goal

Let a developer add page views, named actions and Web Vitals to the existing Apps Analytics page with one browser
import from AppKit. An AppKit app adds the opt-in `clickstream()` plugin. Other Express or Python WSGI backends copy
a tested handler.

Developers should not have to measure browser performance, construct OpenTelemetry records or adopt React. Running
AppKit on the server is optional: it removes the copied handler. AppKit should not need a new npm package or a new release pipeline.

## Background

The Apps Analytics page reads schema v1 events from the app's Unity Catalog telemetry logs table. The app owner
must enable app telemetry and redeploy the app. The collector runs alongside the app. Calling `localhost` from
JavaScript would contact the visitor's computer. There is no built-in browser ingestion route.

The Apps quickstart describes an HTTP receiver on `localhost:4314`. AppKit's existing
[logs exporter](../packages/appkit/src/telemetry/telemetry-manager.ts) uses protobuf. Neither that exporter nor
#612's fake collector proves that Apps accepts our JSON and displays the result. Both PRs require live evidence.

This is separate from the [SQL Analytics plugin](../docs/docs/plugins/analytics.md), which executes warehouse
queries, and [AppKit usage reporting](../docs/docs/privacy.mdx), which reports SDK usage to Databricks.
Neither should change when an app upgrades.

[PR #611](https://github.com/databricks/appkit/pull/611) prototyped a private browser package.
[#612](https://github.com/databricks/appkit/pull/612) added a server relay,
[#613](https://github.com/databricks/appkit/pull/613) exposed the client through AppKit UI, and
[#614](https://github.com/databricks/appkit/pull/614) injected a startup script. The
[guide in #615](https://github.com/databricks/appkit/pull/615) is closed. These are references, not dependencies.
Start from `main` at `38c2de1e2`. Do not change those PRs or assume any of them will merge.

Two checks inform the design:

- Bundling `packages/app-analytics/src/index.ts` from #611 at `9a6897d73` with esbuild 0.25.10 for the browser
  produced one minified ESM file, 41,130 bytes or 13,180 bytes gzipped, including `web-vitals` 6.1.1.
  The bundle contained no React or Node SDK and had no external imports.
  This measures the prototype, not the future export. The npm install still includes the entire AppKit package.
- In Chromium 149 the prototype made no POST on import. After initialization, intercepted POSTs contained a page
  view, an action and real FCP, TTFB, LCP and INP reports. The Apps reader's `validateAnalyticsRecord` at
  `de19ed6e397` accepted projected rows for `report_exported` and those metrics, but rejected `Report Exported`
  and rows without a session ID. A synthetic CLS at zero passed. This exercised validation, not live ingestion.
  Keep the session ID even where examples call it optional. Do not port the prototype's permissive name rules.

## Decisions

| ID | Decision | Reason and evidence | Door |
| --- | --- | --- | --- |
| D1 | Ship `@databricks/appkit/beta/clickstream`. | Reuse AppKit's release and signal beta status. | one-way |
| D2 | Non-AppKit apps own the route and access checks. | Both languages can adopt it without AppKit server. | one-way |
| D3 | POST Analytics v1 to `/_analytics/v1/logs`. | Keep the reader and copied handlers compatible. | one-way |
| D4 | Require `init` and opt in to Web Vitals. | An upgrade must not start collection. | two-way |
| D5 | Inline `web-vitals` in one browser module. | Python can serve it without a Node runtime. | two-way |
| D6 | Bound the in-memory batch. | Delivery must not block the app or grow without limit. | two-way |
| D7 | AppKit apps opt in to a `clickstream()` plugin. | The server owns the route; the client reads its config. | one-way |

The brief chose an AppKit import, delegated naming and specified the existing Apps Analytics reader. D1 covers the
beta client below. For D2 the operator chose "Copy a tested Node or Python handler" over a new server export or
plugin setting. D3 keeps the OTLP/HTTP JSON format and route convention from #611 and #612 for those examples.
This path belongs to the app, not a new Databricks service. The path comes from the prototype, not a separate
operator instruction. Include D3 in the plan-gate decision before developers start copying the route.

D7 revises the first plan after review: in an AppKit app the AppKit server is the relay, so copying a handler
into it is redundant work with a weaker body limit (the server parses JSON up to 1 MB before an extension runs).
Clickstream needs a route, client configuration and a config schema, which is the plugin contract, not a core
service such as telemetry or cache. The plugin is opt-in, so an upgrade still exposes no route (D4). It mounts
`POST /api/clickstream/logs` and publishes that path through `window.__appkit__`, so D3's
`/_analytics/v1/logs` remains the default for copied handlers only. It reuses the server's
`OTEL_EXPORTER_OTLP_ENDPOINT`, but forwards the validated OTLP/HTTP JSON itself instead of emitting through the
core `LoggerProvider`: the OpenTelemetry JS transformer encodes every integral number as `intValue`, and v1 requires
`doubleValue` for `web_vital.value` and `.delta` (for example a zero CLS). Its accepted records, outgoing body and
headers are the same as the copied Node handler's, and one test table covers all three.

## Alternatives considered

- A Lakebase-style standalone package would reduce install weight, but needs separate distribution and review.
  The subpath accepts a larger build-time install in exchange for one release and an isolated browser download.
- An AppKit UI export makes a plain JavaScript app install a package with React peers. Re-exporting through
  AppKit's Node entry instead makes safety depend on tree shaking. A dedicated entry imports neither.
- Script injection or a route on every AppKit server would change which routes or data an upgrade can expose.
  D7's opt-in plugin avoids both. It does nothing for a Python backend, which keeps the copied handler.
- A `server({ clickstream })` option or a core service would put a route into the server or core instead of
  using the plugin contract (routes, `clientConfig`, manifest), and would be harder to graduate out of beta.
- Emitting through AppKit's `LoggerProvider` would share batching and resource attributes, but cannot produce
  `doubleValue` for integral Web Vitals. Revisit when the transformer or the reader changes.

## Design

### What a developer does

Enable app telemetry. In an AppKit app, add the plugin:

```ts
import { createApp, server } from "@databricks/appkit";
import { clickstream } from "@databricks/appkit/beta";

await createApp({ plugins: [server(), clickstream({ webVitals: true })] });
```

Otherwise, copy the Node or Python example behind the app's existing authentication and request limits. Then install `@databricks/appkit` in the frontend build and initialize once, after any required consent:

```ts
import { clickstream } from "@databricks/appkit/beta/clickstream";

clickstream.init({ webVitals: true });

// In the success handler for an export:
clickstream.track("report_exported", { format: "csv", rows: 1240 });
```

For a Python-only deployment, generate the asset **before upload**, outside the Python source tree. For example,
use a separate npm build project next to `python-app/`. Pin AppKit there once and keep its lockfile there.
From that build directory, with `../python-app/static/` already present:

```sh
npm ci
entry=$(node -p "require.resolve('@databricks/appkit/beta/clickstream')")
cp "$entry" ../python-app/static/clickstream.js
```

The generated file goes in the deployment artifact, not source control. Deploy only `python-app/`, without the
npm project, lockfile or `node_modules`. Apps runs Node build steps when it finds a root `package.json`.
Use `import { clickstream } from "/static/clickstream.js"` in a module script, adjusting the URL to the static
mount. Serve it as JavaScript with its license notice. The Python host must allow JavaScript in the page and a
same-origin POST. It needs neither a Node runtime nor a separate Python SDK.

### Browser lifecycle

`clickstream` is the only runtime export. Keep the client and option types structural. Do not expose OTLP types.

- `init({ webVitals?: boolean, includePath?: boolean, endpoint?: string } = {}): void` changes an idle client to
  running. Unset options fall back to the AppKit plugin's `window.__appkit__.plugins.clickstream`, read without an
  import, then to the defaults. `endpoint` accepts a same-origin absolute path only. Record one
  initial page view. Both options default to false. Only enable paths for apps that have reviewed their routes.
  A repeated call while running does nothing. Import and calls outside the browser have no effects.
- `track(name, properties?): void` records a named action. Properties are a flat map of strings, numbers and
  booleans. `page(): void` records a subsequent page view, for example on a committed client-side navigation.
  No History API patches, DOM click listeners, form capture or automatic React integration.
- `flush(): Promise<void>` resolves after attempting the queued batch, not after table ingestion.
  `shutdown(): void` stops collection, detaches subscribers, clears timers and drops unsent data. It cannot recall
  a POST already sent. Call `await clickstream.flush()` first if delivery is wanted. Calls before initialization or
  after shutdown do not buffer events. Initialization can restart the client without duplicating observers.

Register the five standard `web-vitals` callbacks at most once per document. The library has no public unregister
API. Disconnect the client subscriber on shutdown. Omit unsupported measurements rather than sending zero.
Attribute measurements to document navigation, not the route active when a delayed callback fires.

### What reaches Analytics

One internal discriminated union represents `page_view`, `action` and `web_vital`. The browser validates input
before queuing it. One encoder owns the `databricks.app.analytics.` prefix, typed attributes and the OTLP envelope.
Use `resourceLogs[0].scopeLogs[0].logRecords` with no caller-provided resource or identity fields. Each record has:

- `timeUnixNano` as a decimal string from the event time, `eventName` matching `event.name`, `schema.version` as
  `intValue: "1"`, and string attributes `event.id`, `event.type`, `event.name` and `session.id`. Create opaque
  IDs with Web Crypto. Store only the random session ID and last activity time in tab `sessionStorage`. Validate
  on read, renew after 30 idle minutes and fall back to memory if unavailable. Never use a user ID or cookie.
- `page_view` as both type and name for page views. Only `includePath: true` enables `page.path`. Use the
  pathname, never the query, fragment or referrer. Without a path, counts work but route breakdowns do not.
- `action` for explicit application events. Encode accepted `properties.<key>` values as decimal `intValue`
  strings for safe integers, `doubleValue` for other finite numbers, `stringValue` for strings and `boolValue`
  for booleans.
- Only for vitals, encode `web_vital.value` and `.delta` as nonnegative finite `doubleValue` numbers, including
  zero. Use strings for `.unit`, `.sample_id` and `.rating`. Reuse the sample ID for reports of the same
  measurement but give each report a fresh event ID. Omit optional navigation metadata in the first version.

#### Reader compatibility

Use the Apps reader at `de19ed6e397`, `appAnalyticsContract.ts` and `appAnalyticsSql.ts`, as the reference for
these rules. Filter before sending. A query that hides a field does not erase it from the telemetry table.

- `ANALYTICS_SENSITIVE_PATTERN` at `de19ed6e397` matches any of the following terms case-insensitively, with
  string ends or a dot, underscore, slash, space or hyphen on both sides. Match whole terms including internal
  underscores, not arbitrary substrings. `api_key` matches, `keyboard` does not.

  `analytics`, `identity`, `session`, `telemetry`, `url`, `user`, `users`, `email`, `password`, `passwd`, `secret`,
  `token`, `authorization`, `cookie`, `username`, `ip`, `credential`, `api_key`, `private_key`, `html`, `dom`,
  `selector`, `selectors`, `stack`, `stacktrace`, `text`, `input`, `referrer`.
- `isAnalyticsPrivateValue` rejects any occurrence of `@`, `?`, `&`, `#`, `<`, `>`, ASCII codes 0 through 31 or
  127, `http://`, `https://` or `bearer` followed by one ASCII space, ignoring case. It also rejects a match
  anywhere for `[0-9]{1,3}([.][0-9]{1,3}){3}` or `[A-Za-z0-9_-]{20,}[.][A-Za-z0-9_-]{20,}`.
- `isAnalyticsName` requires `^[a-z][a-z0-9]*([._][a-z0-9]+)*$`, at most 128 characters and no sensitive term.
  Apply it to action names and property keys. `validField` also excludes private values from event names.
  Drop an invalid action, but only omit a bad property. Do not reinterpret invalid names by lowercasing them.
- `sanitizeAnalyticsProperties` sorts the object's own entries by ascending key. Keep the first 50 valid pairs.
  Values must be booleans, finite numbers or strings of at most 1,024 Unicode code points that pass the private
  value check. Reject arrays, objects and nulls as values. Do not apply the reserved-term list to string values.
- `sanitizeAnalyticsPath` requires `^/([A-Za-z0-9_.-]+/)*[A-Za-z0-9_.-]*$` and at most 2,048 characters. Exclude
  `.` and `..` segments, segments longer than 128, sensitive terms and private values. Omit the entire invalid
  path, not the event. The UI can still count it.

The reader's `ANALYTICS_VITAL_THRESHOLDS` defines these metrics:

| Metric | Unit | `good` at or below | `poor` above |
| --- | --- | ---: | ---: |
| `lcp` | ms | 2500 | 4000 |
| `inp` | ms | 200 | 500 |
| `cls` | score | 0.1 | 0.25 |
| `fcp` | ms | 1800 | 3000 |
| `ttfb` | ms | 800 | 1800 |

Use `needs_improvement` between the bounds. A successful POST cannot make an invalid record appear in Analytics.

### Delivery and the two examples

Keep one pending batch of at most 25 records and 48 KiB of encoded UTF-8 JSON. Flush before an addition would
exceed either limit, after five seconds, on explicit flush or when the document becomes hidden. Use same-origin
`fetch` with JSON, no redirects and `keepalive` on exit. Allow one normal request in flight with a ten-second
limit. If busy, retain one pending batch and drop overflow. When hidden, also flush any late vital reports with
`keepalive` rather than waiting for a timer. Drop a single oversized event without blocking the next event.
Do not retry, persist events or throw into application code. A final delivery can be lost.

The guide contains the exact handlers exercised by tests:

- Node: export a handler using only Node built-ins. The host supplies Express and its JSON parser. An AppKit
  app can register it with `appkit.server.extend` in `onPluginsReady` as in the
  [server guide](../docs/docs/plugins/server.md).
- Python: `relay(content_type: str, body: bytes) -> int` uses the standard library and returns an HTTP status.
  A thin WSGI wrapper handles routing, bounded reads and the empty response. This fits Flask and Dash's Flask
  server. A FastAPI app needs its own ASGI route to read the bounded request and call the synchronous function
  off the event loop. The WSGI wrapper is not a FastAPI, Streamlit or Gradio integration.

1. The app author mounts `POST /_analytics/v1/logs` behind existing access controls. Require JSON and bound
   input to 64 KiB. In AppKit, `ServerPlugin.start()` parses JSON before extensions. Check the parsed payload size
   again and document that the host parser or proxy owns the pre-parse limit. Do not re-read a consumed stream.
2. Accept one resource, one scope and 1 to 25 analytics records. Check v1, event type, required scalar fields and
   the permitted attribute namespace. Construct a fresh envelope containing only time, event name and allowed
   attributes. Never forward arbitrary resource, scope, identity, body or header data from the browser.
3. Use the server's `OTEL_EXPORTER_OTLP_ENDPOINT` for a loopback HTTP receiver, for example
   `http://localhost:4314`, and append `/v1/logs` once. No destination from the request, no redirects. The examples
   cover TCP OTLP/HTTP only. A Unix socket or gRPC-only deployment needs a compatible backend exporter.
   Send only `Host` from the collector URL, `Content-Type: application/json`, `Content-Length` in UTF-8 bytes,
   `Accept-Encoding: identity` and `Connection: close`. Both clients construct this set from scratch.
4. Return `415` for unsupported media, `413` for size or count overflow and `400` for malformed records. Return
   `503` when the receiver is missing or unsupported. Respond `204` only for collector acceptance. Treat a timeout,
   non-success status, unreadable success response or nonzero `partialSuccess.rejectedLogRecords` as `502`.
   Allow an empty success body. Limit the forward to five seconds. Do not echo the upstream body or log payloads.

### Packaging

Put the code in `packages/appkit/src/clickstream/`. Add a browser target to `packages/appkit/tsdown.config.ts`
with its own DOM type environment. Emit `dist/clickstream/index.js` and `index.d.ts`. Inline `web-vitals` with
attribution and no external or lazy imports. Register `./beta/clickstream` in both `exports` and
`publishConfig.exports`. [The packer](../tools/dist-appkit.ts) replaces the former with the latter and copies
`dist`. Do not add the browser module to either Node barrel, the plugin registry, AppKit UI or the app template.

The D7 plugin lives in `packages/appkit/src/plugins/clickstream/` with a beta manifest, so the generator exports it
from `@databricks/appkit/beta` only. Its handler module imports Node built-ins only. The plugin reads the body
itself with `skipBodyParsing`, enforcing 64 KiB before parsing. It answers `403` to a non-same-origin
`Sec-Fetch-Site` and `429` above a per-caller batch budget (60 per minute by default, keyed on the Apps proxy's
`x-forwarded-user`, falling back to the socket address). Without a supported endpoint it warns once at startup and
answers `503`.

## Phases

### 1. Send browser events through either backend (first usable phase)

1. **PR 1.1.** Provide tested Node.js and Python relays for Analytics v1.
2. **PR 1.2.** Ship the isolated browser import with page views, actions and Web Vitals.
3. **PR 1.3.** Add the opt-in `clickstream()` AppKit plugin and client discovery (D7).

Works when both local hosts deliver the same release's events without developers writing OTLP JSON **and** the
live checks below show the new events on the Apps Analytics page. No app starts collecting on upgrade. Neither
local receipt nor a `204` completes this phase. See the [implementation plan](003_Clickstream-plan.md).

## Validation

PR 1.1 runs both guide examples against the same local HTTP collector fixture, including rejection and partial
success. PR 1.2 adds Vitest cases for every record kind, Playwright delivery through both handlers, and an isolated
consumer check of the actual npm archive. Compare the collector's typed records to independent v1 fixtures, not
to the encoder's own output. The existing size report treats AppKit as Node and cannot prove browser isolation.

Both CI jobs that use the examples must prove `python3` is available on their actual runners. Probe the version,
install a pinned fallback if needed and fail CI if the interpreter is still missing or too old. A skipped local
Python case cannot count as a passing check.

**Required live checks before merge.** Each deployment and test write requires explicit operator approval for the
specific non-production workspace, preview app, source and test scope. The plan gate does not grant it. Use an
Analytics-enrolled app with telemetry enabled, a queryable logs table and a warehouse. Until the operator names
and authorizes the targets, local work may continue but the corresponding PR cannot pass its merge gate.

1. Before PR 1.1 merges, deploy the documented Node handler. POST a hand-built `report_exported` record with fresh
   IDs and time. Find that event in the configured `otel_logs` table and in **Analytics > Live Events**.
2. Before PR 1.2 merges, deploy the Python WSGI example with the static module from the candidate tarball. Verify
   the deployment used no Node install. Trigger a real browser page view, `report_exported` and a Web Vital.
   Match the new events in the table and Live Events and the metric in **Analytics > Web Vitals** for the run.
3. Before PR 1.3 merges, deploy an AppKit preview app with `clickstream({ webVitals: true })` and a page that
   calls `clickstream.init()` without options. Match the same three event kinds in the table, Live Events and
   Web Vitals.

Keep redacted evidence against each tested revision. An inaccessible dashboard, missing event, unsupported
receiver or absent approval blocks that PR. Fix the cause and repeat the affected check before merge.

## Security

Review round 1 identified two data risks: filtering only in the reader would leave raw input in storage, and
checking a few inbound headers would miss others. The browser applies the pinned reader rules before enqueueing.
The relay rebuilds the envelope and sends only the five headers above. Tests compare the full outgoing set.

The app owns consent, access control, rate limits and retention. Keep the route under the app's normal origin and
request protections. Do not enable wildcard CORS. A client can fabricate measurements. Never use these events for
billing, audit or authorization. The handlers constrain what a browser may forward. They cannot decide whether a
business value contains personal data. Use fixed event names and reviewed values only, never user-entered text.
No workspace token, collector address or infrastructure credential belongs in the browser. The SDK sends nothing
to AppKit's internal reporter. Document how to stop collection separately from that reporter's opt-outs.

Pin `web-vitals` 6.1.1 as an AppKit dependency for production license and SBOM coverage even though it is inlined.
This adds install weight for non-users but no imports to their runtime graph. Keep Apache attribution in the
standalone file and `NOTICE.md`. Normal dependency, privacy and release reviews still apply.

## Rollout

- Require each PR's live evidence before merge. AppKit's paired release process starts on `main`, so checking
  only after release is too late. The feature commit triggers a minor version and generated changelog. Document
  the beta path and opt-in behavior. No separate package, permanent service rollout, flags or migrations.
- Target modern ES2022 module browsers with fetch, Web Crypto and TextEncoder. Test with Node 22 and Express 4,
  plus standard-library WSGI on Python 3.10 or newer. This test floor includes the stock Ubuntu 22.04 interpreter.
  Target Python 3.11 for the Apps preview, matching the default Apps Python environment. The SDK itself needs no
  Python interpreter. No React peer or Node runtime is needed for the static file.
- Install the handler before serving the new client. An older page sends nothing. A new page with no route loses
  telemetry without breaking the app. Keep the v1 route compatible while old static assets remain cached.
- Stop calling `init` or remove the module script to disable collection. Remove the import before pinning an older
  AppKit without the export. Refresh copied assets, then retire the handler after old pages expire. No deprecation
  of `analytics()` or data rollback is needed. Existing rows follow the app's telemetry retention policy.

## Open questions

- Release number: TBD by the existing release workflow. Keep the beta label until compatibility is established.

## Later

- Check for reader drift automatically if a shared, releasable contract becomes available. A changed word list
  or threshold could otherwise hide valid-looking telemetry. Until then, keep the reference SHA with the tests.
- Dedicated ASGI, Streamlit and Gradio examples would prevent developers copying a WSGI wrapper into hosts that
  cannot mount it directly. They are not part of the first release.
- A lower-install-weight package would help teams that cannot install the whole SDK in frontend CI.
- A maintained Node export of the handler could reduce drift for non-AppKit Express apps.
- Automatic router integration could prevent missing SPA page views in apps that forget to call `page()`.
- Bounded retry could recover transient failures. Preserve IDs and event times to avoid counting retries twice.
