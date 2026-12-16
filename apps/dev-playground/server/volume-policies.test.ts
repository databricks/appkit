import { describe, expect, test } from "vitest";

import { readInsideVolume } from "./volume-policies";

const user = { id: "someone" };
const allowed = (action: "list" | "read" | "upload", path: string) =>
  readInsideVolume(action, { path, volume: "public_read" }, user);

describe("readInsideVolume", () => {
  test("reads the volume root and relative paths", async () => {
    expect(await allowed("list", "/")).toBe(true);
    expect(await allowed("list", "reports")).toBe(true);
    expect(await allowed("read", "reports/2026.csv")).toBe(true);
  });

  test("refuses absolute paths, which could name another volume", async () => {
    expect(await allowed("list", "/Volumes/other/schema/volume")).toBe(false);
    expect(await allowed("read", "/Volumes/other/schema/volume/a.csv")).toBe(
      false,
    );
  });

  test("refuses every write", async () => {
    expect(await allowed("upload", "notes.txt")).toBe(false);
  });
});
