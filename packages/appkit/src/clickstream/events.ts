export type Properties = Record<string, string | number | boolean>;
export type Vital = {
  type: "web_vital";
  name: "lcp" | "inp" | "cls" | "fcp" | "ttfb";
  value: number;
  delta: number;
  sampleId: string;
  rating: "good" | "needs_improvement" | "poor";
};
export type AnalyticsEvent =
  | { type: "page_view"; name: "page_view" }
  | { type: "action"; name: string; properties?: Properties }
  | Vital;

// Apps Analytics reader, appAnalyticsContract.ts and appAnalyticsSql.ts at de19ed6e397.
const sensitive =
  /(?:^|[._/ -])(?:analytics|identity|session|telemetry|url|user|users|email|password|passwd|secret|token|authorization|cookie|username|ip|credential|api_key|private_key|html|dom|selector|selectors|stack|stacktrace|text|input|referrer)(?:$|[._/ -])/i;
const privateValue =
  /[@?&#<>]|[^\x20-\x7e\u0080-\uffff]|https?:\/\/|bearer |\d{1,3}(?:\.\d{1,3}){3}|[a-z0-9_-]{20,}\.[a-z0-9_-]{20,}/i;

function validName(name: string) {
  return (
    typeof name === "string" &&
    name.length <= 128 &&
    /^[a-z][a-z0-9]*([._][a-z0-9]+)*$/.test(name) &&
    !sensitive.test(name)
  );
}

function validPath(path: string) {
  return (
    path.length <= 2048 &&
    /^\/(?:[A-Za-z0-9_.-]{1,128}\/)*[A-Za-z0-9_.-]{0,128}$/.test(path) &&
    !path.split("/").some((segment) => segment === "." || segment === "..") &&
    !sensitive.test(path) &&
    !privateValue.test(path)
  );
}

type Value =
  | { stringValue: string }
  | { intValue: string }
  | { doubleValue: number }
  | { boolValue: boolean };
function scalar(value: unknown): Value | undefined {
  if (typeof value === "boolean") return { boolValue: value };
  if (typeof value === "number" && Number.isFinite(value))
    return Number.isSafeInteger(value)
      ? { intValue: String(value) }
      : { doubleValue: value };
  if (
    typeof value === "string" &&
    value.length <= 2048 &&
    [...value].length <= 1024 &&
    !privateValue.test(value)
  )
    return { stringValue: value };
}

export function encode(
  event: AnalyticsEvent,
  path: string | undefined,
  session: () => string,
) {
  if (
    event.type === "action" &&
    (!validName(event.name) || privateValue.test(event.name))
  )
    return;
  const attributes: { key: string; value: Value }[] = [];
  function add(key: string, value: Value) {
    attributes.push({ key: `databricks.app.analytics.${key}`, value });
  }
  add("schema.version", { intValue: "1" });
  add("event.id", { stringValue: crypto.randomUUID() });
  add("event.type", { stringValue: event.type });
  add("event.name", { stringValue: event.name });
  add("session.id", { stringValue: session() });
  if (path && validPath(path)) add("page.path", { stringValue: path });
  if (event.type === "action" && event.properties) {
    let count = 0;
    for (const key of Object.keys(event.properties).sort()) {
      if (!validName(key)) continue;
      const value = scalar(event.properties[key]);
      if (value === undefined) continue;
      add(`properties.${key}`, value);
      if (++count === 50) break;
    }
  } else if (event.type === "web_vital") {
    add("web_vital.value", { doubleValue: event.value });
    add("web_vital.delta", { doubleValue: event.delta });
    add("web_vital.unit", {
      stringValue: event.name === "cls" ? "score" : "ms",
    });
    add("web_vital.sample_id", { stringValue: event.sampleId });
    add("web_vital.rating", { stringValue: event.rating });
  }
  return {
    timeUnixNano: `${Date.now()}000000`,
    eventName: event.name,
    attributes,
  };
}

export type LogRecord = NonNullable<ReturnType<typeof encode>>;
export function envelope(logRecords: LogRecord[]) {
  return JSON.stringify({ resourceLogs: [{ scopeLogs: [{ logRecords }] }] });
}
