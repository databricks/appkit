import { expect, it, vi } from "vitest";

it("imports and runs without a DOM or network side effects", async () => {
  const send = vi.spyOn(globalThis, "fetch");
  try {
    const { clickstream } = await import("../index");
    clickstream.init({ webVitals: true });
    clickstream.track("exported");
    clickstream.page();
    await clickstream.flush();
    clickstream.shutdown();
    expect(send).not.toHaveBeenCalled();
  } finally {
    send.mockRestore();
  }
});
