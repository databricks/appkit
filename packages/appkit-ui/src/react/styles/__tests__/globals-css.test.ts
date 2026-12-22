import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, test } from "vitest";

const css = readFileSync(resolve(__dirname, "../globals.css"), "utf-8");

describe("globals.css radius scale", () => {
  test("every --radius-* step falls back to the default radius", () => {
    const steps = [...css.matchAll(/--radius-(\w+):\s*([^;]+);/g)];
    expect(steps.map(([, name]) => name)).toEqual([
      "xs",
      "sm",
      "md",
      "lg",
      "xl",
      "2xl",
      "3xl",
      "4xl",
    ]);
    for (const [, , value] of steps) {
      expect(value).toMatch(/^calc\(var\(--radius, 0\.625rem\) \* [\d.]+\)$/);
    }
  });

  test("the .rounded utility falls back to the default radius", () => {
    expect(css).toMatch(
      /\.rounded \{\s*border-radius: var\(--radius, 0\.625rem\);/,
    );
  });
});
