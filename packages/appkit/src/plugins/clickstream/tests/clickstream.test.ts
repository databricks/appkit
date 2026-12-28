import { once } from "node:events";
import { createServer, request, type Server } from "node:http";

import { afterEach, describe, expect, test, vi } from "vitest";

import { createTestApp, type TestApp } from "../../../testing";
import { clickstream } from "../index";
import { batchBudget, relayHandler } from "../relay";

// Full Analytics v1 acceptance and forwarding run in tools/clickstream-relay.test.ts,
// against this handler and both guide relays. These cases cover the plugin's own gates.

const page = JSON.stringify({
  resourceLogs: [
    {
      scopeLogs: [
        {
          logRecords: [
            {
              timeUnixNano: "1760000000000000000",
              eventName: "page_view",
              attributes: [
                ["schema.version", { intValue: "1" }],
                ["event.id", { stringValue: "event-1" }],
                ["event.type", { stringValue: "page_view" }],
                ["event.name", { stringValue: "page_view" }],
                ["session.id", { stringValue: "tab-1" }],
              ].map(([key, value]) => ({
                key: `databricks.app.analytics.${key}`,
                value,
              })),
            },
          ],
        },
      ],
    },
  ],
});

async function listen(server: Server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected TCP");
  return `http://127.0.0.1:${address.port}`;
}

const servers: Server[] = [];
let app: TestApp<never> | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    server.close();
  }
  vi.restoreAllMocks();
});

async function collector() {
  const bodies: string[] = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req.setEncoding("utf8")) body += chunk;
    if (body.includes("databricks.app.analytics.")) bodies.push(body);
    res.end();
  });
  servers.push(server);
  return { endpoint: await listen(server), bodies };
}

async function relay(endpoint: string | undefined, perMinute = 100) {
  const handler = relayHandler({
    endpoint: () => endpoint,
    allow: batchBudget(perMinute),
  });
  const server = createServer((req, res) => void handler(req, res));
  servers.push(server);
  return listen(server);
}

function post(
  url: string,
  body: string,
  headers: Record<string, string> = {},
): Promise<number> {
  return fetch(url, {
    method: "POST",
    body,
    headers: { "content-type": "application/json", ...headers },
  }).then(async (res) => {
    expect(await res.text()).toBe("");
    return res.status;
  });
}

describe("clickstream plugin", () => {
  test("mounts POST /api/clickstream/logs and publishes the client defaults", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    app = (await createTestApp({
      plugins: [clickstream({ webVitals: true })],
      env: { OTEL_EXPORTER_OTLP_ENDPOINT: "" },
    })) as unknown as TestApp<never>;
    const res = await app.post("/api/clickstream/logs", {
      body: page,
      headers: { "content-type": "application/json" },
    });
    expect(res.status).toBe(503);
    expect(warn.mock.calls.flat().join(" ")).toContain(
      "OTEL_EXPORTER_OTLP_ENDPOINT",
    );
    const { plugin: Clickstream } = clickstream();
    expect(new Clickstream({ webVitals: true }).clientConfig()).toEqual({
      endpoint: "/api/clickstream/logs",
      webVitals: true,
      includePath: false,
    });
  });

  test("rejects an invalid batch budget", () => {
    const { plugin: Clickstream } = clickstream();
    for (const value of [0, 1.5, Number.NaN]) {
      expect(() => new Clickstream({ maxBatchesPerMinute: value })).toThrow(
        /maxBatchesPerMinute/,
      );
    }
  });
});

describe("relay handler", () => {
  test("forwards a valid batch to the loopback collector", async () => {
    const receiver = await collector();
    const url = await relay(receiver.endpoint);
    expect(await post(url, page)).toBe(204);
    expect(receiver.bodies).toEqual([page]);
  });

  test("refuses cross-site requests before reading the body", async () => {
    const receiver = await collector();
    const url = await relay(receiver.endpoint);
    expect(await post(url, page, { "sec-fetch-site": "cross-site" })).toBe(403);
    expect(await post(url, page, { "sec-fetch-site": "same-site" })).toBe(403);
    expect(await post(url, page, { "sec-fetch-site": "same-origin" })).toBe(
      204,
    );
    expect(receiver.bodies).toHaveLength(1);
  });

  test("limits batches per caller", async () => {
    const receiver = await collector();
    const url = await relay(receiver.endpoint, 2);
    const alice = { "x-forwarded-user": "alice" };
    expect(await post(url, page, alice)).toBe(204);
    expect(await post(url, page, alice)).toBe(204);
    expect(await post(url, page, alice)).toBe(429);
    expect(await post(url, page, { "x-forwarded-user": "bob" })).toBe(204);
    expect(receiver.bodies).toHaveLength(3);
  });

  test("resets the budget each minute", () => {
    let now = 0;
    const allow = batchBudget(1, () => now);
    expect(allow("a")).toBe(true);
    expect(allow("a")).toBe(false);
    now = 60000;
    expect(allow("a")).toBe(true);
  });

  test("stops reading a chunked body above 64 KiB", async () => {
    const receiver = await collector();
    const url = new URL(await relay(receiver.endpoint));
    const status = await new Promise<number>((resolve, reject) => {
      const req = request(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "transfer-encoding": "chunked",
        },
      });
      req.on("response", (res) => resolve(res.statusCode ?? 0));
      req.on("error", reject);
      for (let i = 0; i < 9; i++) req.write("x".repeat(8192));
      req.end();
    });
    expect(status).toBe(413);
    expect(receiver.bodies).toEqual([]);
  });

  test("answers 413 from Content-Length without reading", async () => {
    const url = await relay("http://127.0.0.1:1");
    expect(await post(url, " ".repeat(65537))).toBe(413);
  });
});
