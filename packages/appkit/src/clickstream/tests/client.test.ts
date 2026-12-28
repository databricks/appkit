// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// Independent Analytics v1 expectations from the Apps reader at de19ed6e397.
type Report = { name: string; id: string; value: number; delta: number };
const observers = vi.hoisted(() => new Map<string, (metric: Report) => void>());
const registered = vi.hoisted(() => vi.fn());
vi.mock("web-vitals", () =>
  Object.fromEntries(
    ["CLS", "LCP", "INP", "FCP", "TTFB"].map((name) => [
      "on" + name,
      (report: (metric: Report) => void) => {
        registered(name);
        observers.set(name, report);
      },
    ]),
  ),
);
const send = vi.fn(async (_url: string, _init: RequestInit) => new Response());
const prefix = "databricks.app.analytics.";
const id = { stringValue: expect.stringMatching(/^[a-f0-9-]{32,36}$/) };
let client: typeof import("../index").clickstream;
function batches(): {
  eventName: string;
  attributes: { key: string; value: object }[];
}[][] {
  return send.mock.calls.map(
    ([, options]) =>
      JSON.parse(String(options.body)).resourceLogs[0].scopeLogs[0].logRecords,
  );
}
function attributes(index: number) {
  return Object.fromEntries(
    batches()
      .flat()
      [index].attributes.map(({ key, value }) => [
        key.slice(prefix.length),
        value,
      ]),
  );
}
function metric(name: string, value: number, delta = value) {
  const report = observers.get(name);
  if (!report) throw Error(`Missing ${name}`);
  report({ name, value, delta, id: "sample-1" });
}
beforeEach(async () => {
  vi.useFakeTimers();
  vi.resetModules();
  observers.clear();
  send.mockReset();
  vi.stubGlobal("fetch", send);
  sessionStorage.clear();
  history.replaceState({}, "", "/reports/?private=yes#fragment");
  client = (await import("../index")).clickstream;
});
afterEach(() => {
  client?.shutdown();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("does nothing on import, starts once, and drops unsent events on shutdown", async () => {
  client.page();
  client.track("ignored");
  await client.flush();
  expect(vi.getTimerCount()).toBe(0);
  expect(sessionStorage.length).toBe(0);
  expect(send).not.toHaveBeenCalled();
  client.init();
  client.init({ webVitals: true, includePath: true });
  expect(observers.size).toBe(0);
  await client.flush();
  expect(send).toHaveBeenCalledExactlyOnceWith(
    "/_analytics/v1/logs",
    expect.objectContaining({
      method: "POST",
      mode: "same-origin",
      redirect: "error",
      referrerPolicy: "no-referrer",
    }),
  );
  expect(JSON.parse(String(send.mock.calls[0][1].body))).toEqual({
    resourceLogs: [
      {
        scopeLogs: [
          {
            logRecords: [
              {
                timeUnixNano: `${Date.now()}000000`,
                eventName: "page_view",
                attributes: expect.arrayContaining([
                  { key: prefix + "event.id", value: id },
                  { key: prefix + "session.id", value: id },
                  { key: prefix + "schema.version", value: { intValue: "1" } },
                  {
                    key: prefix + "event.type",
                    value: { stringValue: "page_view" },
                  },
                  {
                    key: prefix + "event.name",
                    value: { stringValue: "page_view" },
                  },
                ]),
              },
            ],
          },
        ],
      },
    ],
  });
  expect(batches()[0][0].attributes).toHaveLength(5);
  client.track("unsent");
  client.shutdown();
  client.page();
  client.track("ignored");
  await vi.advanceTimersByTimeAsync(6000);
  expect(send).toHaveBeenCalledTimes(1);
  client.init();
  await client.flush();
  expect(batches()[1]).toHaveLength(1);
});
it("does not fabricate measurements when a performance API is unavailable", async () => {
  registered.mockImplementationOnce(() => {
    throw Error("unsupported");
  });
  client.init({ webVitals: true });
  metric("TTFB", 25);
  await client.flush();
  expect(batches()[0].map((row) => row.eventName)).toEqual([
    "page_view",
    "ttfb",
  ]);
});

it("keeps the tab session on reload and rotates after 30 idle minutes", async () => {
  client.init();
  await client.flush();
  client.shutdown();
  expect(sessionStorage.length).toBe(1);
  vi.resetModules();
  client = (await import("../index")).clickstream;
  vi.setSystemTime(Date.now() + 1799999);
  client.init();
  await client.flush();
  vi.setSystemTime(Date.now() + 1800000);
  client.page();
  await client.flush();
  expect(attributes(1)["session.id"]).toEqual(attributes(0)["session.id"]);
  expect(attributes(2)["session.id"]).not.toEqual(attributes(1)["session.id"]);
});
it("keeps its own session when the opener's storage is inaccessible", async () => {
  client.init();
  await client.flush();
  client.shutdown();
  vi.stubGlobal("opener", {
    get sessionStorage() {
      throw new DOMException("Cross-origin opener", "SecurityError");
    },
  });
  client.init();
  await client.flush();
  expect(attributes(1)["session.id"]).toEqual(attributes(0)["session.id"]);
});

it("discards invalid storage and works in memory when access is denied", async () => {
  vi.spyOn(Storage.prototype, "getItem").mockReturnValue(
    JSON.stringify({ id: "bad", last: Date.now() }),
  );
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw Error("blocked");
  });
  client.init();
  client.page();
  await client.flush();
  expect(attributes(0)["session.id"]).toEqual(id);
  expect(attributes(0)["session.id"]).toEqual(attributes(1)["session.id"]);
});
it("filters names, property keys and private values before encoding typed attributes", async () => {
  client.init({ includePath: true });
  for (const name of [
    "Report Exported",
    "api_key",
    "user_count",
    "export.private_key",
    "a".repeat(129),
    "a1.2.3.4",
    "a..b",
  ])
    client.track(name);
  const rejected = [
    "a@b",
    "?",
    "&",
    "#",
    "<",
    ">",
    "\x00",
    "\x1f",
    "\x7f",
    "HTTP://",
    "https://",
    "bEaRer abc",
    "x127.0.0.1x",
    "x".repeat(20) + "." + "a".repeat(20),
    "😀".repeat(1025),
    Infinity,
    NaN,
    null,
    [],
    {},
  ];
  client.track("report_exported", {
    ...Object.fromEntries(rejected.map((value, i) => ["bad" + i, value])),
    api_key: "x",
    user_count: 4,
    keyboard: true,
    api_keys: 0,
    total: 1.25,
    label: "user",
    size: "😀".repeat(1024),
  });
  await client.flush();
  expect(batches()[0]).toHaveLength(2);
  expect(attributes(1)).toEqual({
    "event.type": { stringValue: "action" },
    "event.name": { stringValue: "report_exported" },
    "event.id": id,
    "session.id": id,
    "schema.version": { intValue: "1" },
    "page.path": { stringValue: "/reports/" },
    "properties.api_keys": { intValue: "0" },
    "properties.keyboard": { boolValue: true },
    "properties.total": { doubleValue: 1.25 },
    "properties.label": { stringValue: "user" },
    "properties.size": { stringValue: "😀".repeat(1024) },
  });
});
it("selects 50 valid own properties in key order", async () => {
  const keys = Array.from({ length: 55 }, (_, i) => `k${i + 10}`);
  client.init();
  client.track("a".repeat(128), {
    bad: "@",
    ...Object.fromEntries([...keys].reverse().map((k) => [k, 1])),
  });
  await client.flush();
  expect(
    Object.keys(attributes(1)).filter((k) => k.startsWith("properties.")),
  ).toEqual(keys.slice(0, 50).map((k) => "properties." + k));
});
it("keeps page counts while omitting unreviewable paths", async () => {
  const max = ("/" + "a".repeat(127)).repeat(16);
  client.init({ includePath: true });
  for (const path of [
    "/User/orders",
    "/a//b",
    "/a%20b",
    "/" + "a".repeat(129),
    max + "/",
    "/api_key",
    "/127.0.0.1",
    max,
  ]) {
    history.pushState({}, "", path);
    client.page();
  }
  await client.flush();
  expect(batches()[0]).toHaveLength(9);
  expect(attributes(0)["page.path"]).toEqual({ stringValue: "/reports/" });
  for (let i = 1; i <= 7; i++)
    expect(attributes(i)["page.path"]).toBeUndefined();
  expect(attributes(8)["page.path"]).toEqual({ stringValue: max });
});
it.each([
  ["CLS", 0.1, 0.25],
  ["FCP", 1800, 3000],
  ["LCP", 2500, 4000],
  ["INP", 200, 500],
  ["TTFB", 800, 1800],
] as const)(
  "rates %s at reader thresholds and keeps navigation attribution",
  async (name, good, poor) => {
    client.init({ webVitals: true, includePath: true });
    history.pushState({}, "", "/later");
    for (const value of [0, good, poor, poor + 1, -1, NaN, Infinity])
      metric(name, value);
    metric(name, 1, -1);
    await client.flush();
    expect(batches()[0]).toHaveLength(5);
    for (const [i, value] of [0, good, poor, poor + 1].entries()) {
      expect(attributes(i + 1)).toEqual({
        "schema.version": { intValue: "1" },
        "event.type": { stringValue: "web_vital" },
        "event.name": { stringValue: name.toLowerCase() },
        "session.id": id,
        "event.id": id,
        "page.path": { stringValue: "/reports/" },
        "web_vital.value": { doubleValue: value },
        "web_vital.delta": { doubleValue: value },
        "web_vital.unit": { stringValue: name === "CLS" ? "score" : "ms" },
        "web_vital.sample_id": { stringValue: "sample-1" },
        "web_vital.rating": {
          stringValue: ["good", "good", "needs_improvement", "poor"][i],
        },
      });
    }
    expect(attributes(1)["event.id"]).not.toEqual(attributes(2)["event.id"]);
    client.shutdown();
    metric(name, 1);
    client.init({ webVitals: true });
    metric(name, 2);
    await client.flush();
    expect(batches()[1]).toHaveLength(2);
    expect(registered).toHaveBeenCalledTimes(5);
  },
);
it("uses document navigation rather than a route already changed before init", async () => {
  vi.stubGlobal("performance", {
    getEntriesByType: () => [
      { name: `${location.origin}/first?private=yes#fragment` },
    ],
  });
  client.init({ webVitals: true, includePath: true });
  metric("FCP", 10);
  await client.flush();
  expect(attributes(0)["page.path"]).toEqual({ stringValue: "/reports/" });
  expect(attributes(1)["page.path"]).toEqual({ stringValue: "/first" });
});

it("flushes after five seconds, on hide and for late metrics even during a blocked request", async () => {
  send.mockImplementationOnce(() => new Promise(() => {}));
  client.init({ webVitals: true });
  await vi.advanceTimersByTimeAsync(4999);
  expect(send).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(send).toHaveBeenCalledTimes(1);
  client.page();
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  document.dispatchEvent(new Event("visibilitychange"));
  metric("CLS", 0);
  expect(send.mock.calls.map((call) => call[1].keepalive)).toEqual([
    false,
    true,
    true,
  ]);
});
it("bounds the blocked queue to one batch, times out and does not retry", async () => {
  send.mockImplementationOnce(
    (_url, init) =>
      new Promise((_resolve, reject) =>
        init.signal?.addEventListener("abort", () => reject(Error("timeout"))),
      ),
  );
  client.init();
  for (let i = 0; i < 54; i++) client.page();
  expect(send).toHaveBeenCalledTimes(1);
  const flushing = client.flush();
  await vi.advanceTimersByTimeAsync(10000);
  await flushing;
  expect(batches().map((b) => b.length)).toEqual([25, 25]);
  send.mockRejectedValueOnce(Error("offline"));
  client.page();
  await client.flush();
  await client.flush();
  expect(send).toHaveBeenCalledTimes(3);
});
it("bounds UTF-8 bytes, dropping a single oversized event without losing its neighbors", async () => {
  const fields = (n: number) =>
    Object.fromEntries(
      Array.from({ length: n }, (_, i) => [`k${i}`, "😀".repeat(1024)]),
    );
  client.init();
  client.track("first", fields(7));
  client.track("oversized", fields(13));
  client.track("last", fields(7));
  await client.flush();
  expect(
    batches()
      .flat()
      .map((row) => row.eventName),
  ).toEqual(["page_view", "first", "last"]);
  expect(send).toHaveBeenCalledTimes(2);
  for (const [, init] of send.mock.calls)
    expect(
      new TextEncoder().encode(String(init.body)).length,
    ).toBeLessThanOrEqual(49152);
});

it("uses the AppKit plugin's route and defaults, with explicit options winning", async () => {
  vi.stubGlobal("__appkit__", {
    plugins: {
      clickstream: {
        endpoint: "/api/clickstream/logs",
        webVitals: true,
        includePath: true,
      },
    },
  });
  client.init({ includePath: false });
  expect(registered).toHaveBeenCalled();
  await client.flush();
  expect(send.mock.calls[0][0]).toBe("/api/clickstream/logs");
  expect(attributes(0)["page.path"]).toBeUndefined();
});

it.each([
  "https://example.org/logs",
  "//example.org/logs",
  "/a/../logs",
  "/a\\logs",
  "logs",
])("ignores the non-same-origin-path endpoint %s", async (endpoint) => {
  vi.stubGlobal("__appkit__", { plugins: { clickstream: { endpoint } } });
  client.init({ endpoint });
  await client.flush();
  expect(send.mock.calls[0][0]).toBe("/_analytics/v1/logs");
});

it("ignores malformed AppKit configuration", async () => {
  vi.stubGlobal("__appkit__", {
    plugins: { clickstream: { endpoint: 1, webVitals: "yes" } },
  });
  client.init();
  await client.flush();
  expect(send.mock.calls[0][0]).toBe("/_analytics/v1/logs");
  expect(observers.size).toBe(0);
});
