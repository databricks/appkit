---
sidebar_position: 21
---

# Clickstream plugin

<!-- AUTO-GENERATED: stability-banner-start -->
:::warning Beta plugin
This plugin is currently **beta**. APIs may change between minor releases. Import from `@databricks/appkit/beta`. See [Plugin Stability Tiers](./stability.md).
:::
<!-- AUTO-GENERATED: stability-banner-end -->

Receives [Clickstream](../clickstream.md) page views, actions and Web Vitals from `@databricks/appkit/beta/clickstream` and forwards them to the app's telemetry collector, so they appear on the Apps Analytics page.

## Basic usage

```ts
import { createApp, server } from "@databricks/appkit";
import { clickstream } from "@databricks/appkit/beta";

await createApp({
  plugins: [server(), clickstream({ webVitals: true })],
});
```

```ts
// client/src/main.tsx, after any required consent
import { clickstream } from "@databricks/appkit/beta/clickstream";

clickstream.init();
```

Enable app telemetry and redeploy. The plugin is opt-in: an app that does not add it exposes no route, and the browser collects nothing until it calls `init()`.

## Configuration

| Option | Default | Description |
| --- | --- | --- |
| `webVitals` | `false` | Default for `clickstream.init()`: report LCP, INP, CLS, FCP and TTFB. |
| `includePath` | `false` | Default for `clickstream.init()`: add the pathname only. Review your routes first. |
| `maxBatchesPerMinute` | `60` | Batches accepted per caller per minute before `429`. |

The plugin publishes `{ endpoint, webVitals, includePath }` to the page, where `clickstream.init()` reads it without importing AppKit. Options passed to `init()` win.

## Route

`POST /api/clickstream/logs` accepts the same Analytics v1 subset as the [copied relays](../clickstream.md#which-records-the-relays-accept), and forwards the same bytes and headers. The same test suite covers all three handlers.

- Reads the unparsed body and stops at 64 KiB (`413`), before parsing. The server's 1 MB JSON limit does not apply.
- Requires `application/json` (`415`). Because a cross-site page cannot send that without a CORS preflight, which AppKit does not grant, the type check also blocks cross-site form posts. A browser's `Sec-Fetch-Site` other than `same-origin` gets `403`.
- Counts batches per caller, keyed on the Apps proxy's `x-forwarded-user` header, falling back to the socket address (`429`).
- Forwards to a loopback `http://` `OTEL_EXPORTER_OTLP_ENDPOINT` with a five-second limit. Without one, it logs a warning at startup and answers `503`. Collector rejection, partial success or a timeout gives `502`. Success is `204`. Responses have no body, and the plugin never logs payloads.

The plugin sends OTLP/HTTP JSON itself rather than through AppKit's OpenTelemetry log exporter. That exporter encodes integral numbers as `intValue`, and Analytics v1 requires `doubleValue` for Web Vital values such as a zero CLS.

Clients can fabricate events. Do not use them for billing, audit or authorization, and use fixed names and reviewed values only.
