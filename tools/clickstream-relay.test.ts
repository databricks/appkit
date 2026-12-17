import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  auth,
  collector,
  example,
  hasPython,
  route,
  startHost,
  type Host,
} from "./clickstream-fixture";

const prefix = "databricks.app.analytics.";
function attribute(key: string, value: object) {
  return { key: prefix + key, value };
}
function record(
  type: string,
  eventName: string,
  ...extras: ReturnType<typeof attribute>[]
) {
  return {
    timeUnixNano: "1760000000000000000",
    eventName,
    attributes: [
      attribute("schema.version", { intValue: "1" }),
      attribute("event.id", { stringValue: `event-${eventName}` }),
      attribute("event.type", { stringValue: type }),
      attribute("event.name", { stringValue: eventName }),
      attribute("session.id", { stringValue: "tab-123" }),
      ...extras,
    ],
  };
}
const action = record(
  "action",
  "report_exported",
  attribute("properties.format", { stringValue: "csv" }),
  attribute("properties.rows", { intValue: "1240" }),
);
const page = record(
  "page_view",
  "page_view",
  attribute("page.path", { stringValue: "/reports" }),
);
const vital = record(
  "web_vital",
  "cls",
  attribute("web_vital.value", { doubleValue: 0 }),
  attribute("web_vital.delta", { doubleValue: 0 }),
  attribute("web_vital.sample_id", { stringValue: "sample-1" }),
  attribute("web_vital.unit", { stringValue: "score" }),
  attribute("web_vital.rating", { stringValue: "good" }),
);
function envelope(...logRecords: object[]) {
  return { resourceLogs: [{ scopeLogs: [{ logRecords }] }] };
}
const valid = JSON.stringify(envelope(action));
const records = [
  action,
  page,
  vital,
  record(
    "action",
    "sold",
    attribute("properties.product", { stringValue: "café" }),
    attribute("properties.paid", { boolValue: true }),
    attribute("properties.cost", { doubleValue: 1.5 }),
  ),
];

it("shows the independent Analytics v1 action in the guide", () => {
  expect(JSON.parse(example("action.json"))).toEqual(envelope(action));
});

function suite(host: Host, path: string) {
  describe(`${host} ${path}`, () => {
    let receiver: Awaited<ReturnType<typeof collector>>;
    let server: Awaited<ReturnType<typeof startHost>>;
    beforeAll(async () => {
      receiver = await collector();
      server = await startHost(host, receiver.endpoint + "/v1/logs/");
    });
    afterAll(async () => {
      receiver?.close();
      await server?.close();
    });
    beforeEach(() => {
      receiver.requests.length = 0;
      Object.assign(receiver.response, {
        status: 200,
        body: "{}",
        hang: false,
      });
    });
    async function post(
      body = valid,
      media = "application/json; charset=utf-8",
      access = true,
      url = server.url,
    ) {
      const response = await fetch(url + path, {
        method: "POST",
        body,
        headers: {
          ...(access ? auth : {}),
          "content-type": media,
          authorization: "sentinel",
          cookie: "sentinel",
          "x-forwarded-access-token": "sentinel",
          "x-extra": "sentinel",
        },
      });
      expect(await response.text()).toBe("");
      return response.status;
    }
    it("rebuilds one request, including only the five collector headers", async () => {
      const body = JSON.stringify({
        resourceLogs: [
          {
            resource: { service: "sentinel" },
            scopeLogs: [
              {
                scope: { name: "sentinel" },
                logRecords: records.map((r) => ({
                  ...r,
                  body: { stringValue: "sentinel" },
                  traceId: "sentinel",
                })),
              },
            ],
          },
        ],
      });
      expect(await post(body)).toBe(204);
      expect(receiver.requests).toHaveLength(1);
      const [request] = receiver.requests;
      expect(request.method).toBe("POST");
      expect(request.path).toBe("/v1/logs");
      expect(JSON.parse(request.body)).toEqual(envelope(...records));
      expect(request.headers).toEqual({
        host: new URL(receiver.endpoint).host,
        "content-type": "application/json",
        "content-length": String(Buffer.byteLength(request.body)),
        "accept-encoding": "identity",
        connection: "close",
      });
    });
    it("rejects unauthenticated requests and unsupported media", async () => {
      expect(await post(valid, "application/json", false)).toBe(401);
      expect(await post(valid, "text/plain")).toBe(415);
      expect(receiver.requests).toEqual([]);
    });
    it.each([
      [400, "{"],
      [400, "{}"],
      [400, JSON.stringify(envelope())],
      [400, JSON.stringify({ resourceLogs: [{}, {}] })],
      [
        400,
        JSON.stringify(
          envelope({
            ...action,
            attributes: action.attributes.filter(
              (a) => a.key !== prefix + "session.id",
            ),
          }),
        ),
      ],
      [400, valid.replace('"intValue":"1"', '"intValue":"2"')],
      [400, valid.replace(prefix + "properties.rows", "identity")],
      [400, valid.replace("properties.rows", "user.id")],
      [
        400,
        valid.replace(
          '"intValue":"1240"',
          '"intValue":"1240","stringValue":"sentinel"',
        ),
      ],
      [400, valid.replace('"action"', '"unknown"')],
      [400, JSON.stringify(envelope(record("web_vital", "cls")))],
      [413, JSON.stringify(envelope(...Array(26).fill(action)))],
      [
        413,
        JSON.stringify({ padding: "x".repeat(65536), ...envelope(action) }),
      ],
    ] as const)(
      "rejects malformed or oversized input #%# (%i)",
      async (status, body) => {
        expect(await post(body)).toBe(status);
        expect(receiver.requests).toEqual([]);
      },
    );
    it("refuses absent or unsupported endpoints", async () => {
      for (const endpoint of [
        "",
        "http://example.org",
        "https://localhost:4314",
        "unix:///var/run/collector",
      ]) {
        const other = await startHost(host, endpoint);
        try {
          expect(await post(valid, undefined, true, other.url)).toBe(503);
        } finally {
          await other.close();
        }
      }
    }, 15000);
    it.each([
      [302, "", 502],
      [500, "private", 502],
      [200, "invalid", 502],
      [200, '{"partialSuccess":{"rejectedLogRecords":"1"}}', 502],
      [200, '{"partialSuccess":{"rejectedLogRecords":"0"}}', 204],
      [200, "", 204],
    ] as const)(
      "handles collector response #%#",
      async (status, body, expected) => {
        Object.assign(receiver.response, { status, body });
        expect(await post()).toBe(expected);
        expect(receiver.requests).toHaveLength(1);
      },
    );
    it("times out and recovers", async () => {
      receiver.response.hang = true;
      expect(await post()).toBe(502);
      receiver.response.hang = false;
      expect(await post()).toBe(204);
      expect(receiver.requests).toHaveLength(2);
    }, 12000);
  });
}
suite("node", route);
suite("node", "/parsed");
describe.skipIf(!hasPython())("Python", () => {
  suite("python", "/direct");
  suite("python", route);
});
