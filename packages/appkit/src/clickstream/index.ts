import { delivery } from "./delivery";
import { encode, type AnalyticsEvent, type Properties } from "./events";
import { subscribe } from "./vitals";

type Options = { webVitals?: boolean; includePath?: boolean };
type Session = { id: string; last: number };
const key = "databricks.app.clickstream.session";
function storedSession(owner: Window): Session | undefined {
  try {
    const data: unknown = JSON.parse(
      owner.sessionStorage.getItem(key) ?? "null",
    );
    if (
      data &&
      typeof data === "object" &&
      "id" in data &&
      "last" in data &&
      typeof data.id === "string" &&
      /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
        data.id,
      ) &&
      typeof data.last === "number" &&
      Number.isSafeInteger(data.last)
    )
      return { id: data.id, last: data.last };
  } catch {
    // Storage can be malformed, blocked or owned by a cross-origin opener.
  }
}

function start(options: Options) {
  const queue = delivery();
  let current = storedSession(window);
  // A popup inherits a copy of the opener's storage. Its own ID must survive reloads.
  if (
    current &&
    window.opener &&
    storedSession(window.opener)?.id === current.id
  ) {
    current = undefined;
  }
  const includePath = options.includePath === true;
  function session() {
    const last = Date.now();
    const id =
      current && last >= current.last && last - current.last < 30 * 60000
        ? current.id
        : crypto.randomUUID();
    current = { id, last };
    try {
      sessionStorage.setItem(key, JSON.stringify(current));
    } catch {
      // Storage access can be denied independently of reads.
    }
    return id;
  }
  function record(event: AnalyticsEvent, path?: string) {
    try {
      const row = encode(
        event,
        includePath ? (path ?? location.pathname) : undefined,
        session,
      );
      if (row) queue.enqueue(row);
    } catch {
      // Missing browser capabilities or throwing property getters must not break the app.
    }
  }
  const page = () => record({ type: "page_view", name: "page_view" });
  page();
  const unsubscribe =
    options.webVitals === true ? subscribe(record, includePath) : undefined;
  return {
    page,
    record,
    flush: queue.flush,
    stop() {
      unsubscribe?.();
      queue.stop();
    },
  };
}

let running: ReturnType<typeof start> | undefined;
export const clickstream = {
  init(options: Options = {}): void {
    if (
      !running &&
      typeof window !== "undefined" &&
      typeof document !== "undefined" &&
      typeof TextEncoder !== "undefined"
    )
      running = start(options);
  },
  track(name: string, properties?: Properties): void {
    running?.record({ type: "action", name, properties });
  },
  page(): void {
    running?.page();
  },
  async flush(): Promise<void> {
    await running?.flush();
  },
  shutdown(): void {
    running?.stop();
    running = undefined;
  },
};
