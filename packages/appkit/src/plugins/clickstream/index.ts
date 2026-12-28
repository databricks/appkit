import type express from "express";
import type { BasePluginConfig } from "shared";

import { createLogger } from "../../logging";
import { Plugin, toPlugin } from "../../plugin";
import { defineManifest } from "../../registry";
import manifest from "./manifest.json";
import { batchBudget, collectorUrl, relayHandler } from "./relay";

const logger = createLogger("clickstream");

interface ClickstreamConfig extends BasePluginConfig {
  /** Default for `clickstream.init()` in the browser. Defaults to false. */
  webVitals?: boolean;
  /** Default for `clickstream.init()` in the browser. Defaults to false. */
  includePath?: boolean;
  /** Batches accepted per caller per minute before `429`. Defaults to 60. */
  maxBatchesPerMinute?: number;
}

/**
 * Same-origin receiver for `@databricks/appkit/beta/clickstream`. Mounts
 * `POST /api/clickstream/logs`, validates Analytics v1 records and forwards
 * them as OTLP/HTTP JSON to the loopback `OTEL_EXPORTER_OTLP_ENDPOINT`.
 * Publishes the route and defaults so `clickstream.init()` needs no options.
 */
class ClickstreamPlugin extends Plugin<ClickstreamConfig> {
  static manifest = defineManifest<"clickstream">(manifest);

  protected static description =
    "Apps Analytics page views, actions and Web Vitals at /api/clickstream/logs";

  constructor(config: ClickstreamConfig = {} as ClickstreamConfig) {
    super(config);
    const limit = config.maxBatchesPerMinute;
    if (limit !== undefined && !(Number.isSafeInteger(limit) && limit >= 1)) {
      throw new Error(
        `clickstream(): maxBatchesPerMinute must be a positive integer, got ${limit}`,
      );
    }
  }

  async setup() {
    if (!collectorUrl(process.env.OTEL_EXPORTER_OTLP_ENDPOINT)) {
      logger.warn(
        "OTEL_EXPORTER_OTLP_ENDPOINT is not a loopback http:// receiver; /api/clickstream/logs will answer 503. Enable app telemetry and redeploy.",
      );
    }
  }

  injectRoutes(router: express.Router) {
    const handler = relayHandler({
      endpoint: () => process.env.OTEL_EXPORTER_OTLP_ENDPOINT,
      allow: batchBudget(this.config.maxBatchesPerMinute ?? 60),
    });
    this.route(router, {
      name: "logs",
      method: "post",
      path: "/logs",
      skipBodyParsing: true,
      handler: (req, res) => handler(req, res),
    });
  }

  clientConfig() {
    return {
      endpoint: "/api/clickstream/logs",
      webVitals: this.config.webVitals === true,
      includePath: this.config.includePath === true,
    };
  }
}

/** @beta Opt-in receiver for `@databricks/appkit/beta/clickstream`. */
export const clickstream = toPlugin(ClickstreamPlugin);
