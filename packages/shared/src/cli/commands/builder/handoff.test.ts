import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  bothSidesMoved,
  isNeverUploaded,
  readState,
  renderNote,
  writeState,
} from "./handoff";

describe("isNeverUploaded", () => {
  it.each([
    ".env",
    ".env.local",
    ".env.production",
    ".envrc",
    ".env-local",
    "server/.env",
    "node_modules/react/index.js",
    "client/node_modules/x/package.json",
    "dist/index.js",
    "client/dist/assets/app.js",
    "build/out.js",
    ".next/cache/x",
    "server/__pycache__/m.pyc",
  ])("blocks %s", (p) => expect(isNeverUploaded(p)).toBe(true));

  it.each([
    ".env.example",
    ".env.sample",
    "client/.env.template",
    "environment.ts",
    "server/index.ts",
    "src/distance.ts",
    "docs/build.md",
    "dist",
    ".gitignore",
    ".appkit/handoff.md",
  ])("allows %s", (p) => expect(isNeverUploaded(p)).toBe(false));
});

describe("bothSidesMoved", () => {
  // History: a <- b <- c (one line) and a <- x (a fork of a).
  const parents: Record<string, string | undefined> = {
    a: undefined,
    b: "a",
    c: "b",
    x: "a",
  };
  const contains = (tip: string, other: string) => {
    for (let c: string | undefined = tip; c; c = parents[c])
      if (c === other) return true;
    return false;
  };

  it("is false when only one side moved", () => {
    expect(bothSidesMoved("a", "c", ["a"], contains)).toBe(false);
    expect(bothSidesMoved("a", "a", ["c"], contains)).toBe(false);
  });

  it("is false when neither side moved", () => {
    expect(bothSidesMoved("b", "b", ["b"], contains)).toBe(false);
  });

  it("is true when both sides have commits past the handoff", () => {
    expect(bothSidesMoved("a", "c", ["x"], contains)).toBe(true);
  });

  it("counts any moved remote tip, such as a session branch", () => {
    expect(bothSidesMoved("a", "x", ["a", "b"], contains)).toBe(true);
  });

  it("treats a side behind the handoff as not moved", () => {
    expect(bothSidesMoved("c", "b", ["x"], contains)).toBe(false);
  });

  it("ignores a remote tip that is the local commit itself", () => {
    expect(bothSidesMoved("a", "c", ["c"], contains)).toBe(false);
  });

  it("is true for unrelated histories, with no handoff to compare to", () => {
    expect(bothSidesMoved(undefined, "c", ["x"], contains)).toBe(true);
  });

  it("is false when there is no remote yet", () => {
    expect(bothSidesMoved(undefined, "c", [], contains)).toBe(false);
  });
});

describe("handoff state", () => {
  it("round-trips and ignores a missing or malformed file", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "handoff-"));
    try {
      expect(readState(root)).toBeUndefined();
      const state = {
        app: "poc-app",
        commit: "abc",
        direction: "push" as const,
        at: "2026-12-21T00:00:00.000Z",
      };
      writeState(root, state);
      expect(readState(root)).toEqual(state);
      fs.writeFileSync(path.join(root, ".appkit/handoff.json"), "{");
      expect(readState(root)).toBeUndefined();
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("renderNote", () => {
  it("lists commits, changed files and the note", () => {
    expect(
      renderNote({
        direction: "pull",
        app: "poc-app",
        from: "1111111111111111",
        to: "2222222222222222",
        commits: [{ sha: "3333333333333333", subject: "Add a chart" }],
        files: [
          { status: "M", path: "client/src/App.tsx" },
          { status: "A", path: "config/queries/sales.sql" },
        ],
        note: "  Check the chart colors.  ",
      }),
    ).toMatchInlineSnapshot(`
      "# AppKit Builder handoff

      - Direction: App Builder → laptop (pull)
      - App: poc-app
      - Since: \`111111111111\`
      - Up to: \`222222222222\`

      ## Note

      Check the chart colors.

      ## Commits since the last handoff

      - \`333333333333\` Add a chart

      ## Changed files

      - M \`client/src/App.tsx\`
      - A \`config/queries/sales.sql\`
      "
    `);
  });

  it("says so on the first handoff and when nothing changed", () => {
    const text = renderNote({
      direction: "push",
      app: "poc-app",
      to: "2222222222222222",
      commits: [],
      files: [],
    });
    expect(text).toContain("- Direction: laptop → App Builder (push)");
    expect(text).toContain("the start of the history (first handoff)");
    expect(text).not.toContain("## Note");
    expect(text.match(/_None\._/g)).toHaveLength(2);
  });
});
