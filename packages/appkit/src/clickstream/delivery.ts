import { envelope, type LogRecord } from "./events";

async function post(endpoint: string, body: string, keepalive: boolean) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);
  try {
    await fetch(endpoint, {
      method: "POST",
      mode: "same-origin",
      redirect: "error",
      referrerPolicy: "no-referrer",
      headers: { "Content-Type": "application/json" },
      body,
      keepalive,
      signal: controller.signal,
    });
  } catch {
    // Delivery is best effort. Never retry a batch that might have been accepted.
  } finally {
    clearTimeout(timeout);
  }
}

export function delivery(endpoint: string) {
  const encoder = new TextEncoder();
  const emptyBytes = encoder.encode(envelope([])).length;
  const pending: LogRecord[] = [];
  let bytes = emptyBytes;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let sending: Promise<void> | undefined;

  function clear() {
    clearTimeout(timer);
    timer = undefined;
    bytes = emptyBytes;
    pending.length = 0;
  }
  async function flush(
    keepalive = document.visibilityState === "hidden",
  ): Promise<void> {
    if (!keepalive && sending) {
      await sending;
      if (pending.length) await flush();
      return;
    }
    if (!pending.length) return;
    const body = envelope(pending);
    clear();
    if (keepalive) return post(endpoint, body, true);
    sending = post(endpoint, body, false).finally(() => {
      sending = undefined;
    });
    await sending;
  }
  function visibilityChanged() {
    if (document.visibilityState === "hidden") void flush(true);
  }
  document.addEventListener("visibilitychange", visibilityChanged);
  return {
    enqueue(record: LogRecord) {
      const size = encoder.encode(JSON.stringify(record)).length;
      if (emptyBytes + size > 49152) return;
      if (pending.length === 25 || bytes + size + 1 > 49152) {
        if (sending) return;
        void flush();
      }
      bytes += size + (pending.length ? 1 : 0);
      pending.push(record);
      if (document.visibilityState === "hidden") void flush(true);
      else timer ??= setTimeout(() => void flush(), 5000);
    },
    flush,
    stop() {
      document.removeEventListener("visibilitychange", visibilityChanged);
      clear();
    },
  };
}
