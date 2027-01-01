import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { assertClean, assertUploadable } from "./index";

let root: string;
// No user hooks or identity: the test repo must behave the same on every machine.
const git = (...args: string[]) =>
  execFileSync(
    "git",
    [
      "-c",
      "core.hooksPath=/dev/null",
      "-c",
      "user.name=test",
      "-c",
      "user.email=test@example.com",
      ...args,
    ],
    { cwd: root, stdio: "pipe" },
  );
const write = (file: string, text = "x") => {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), text);
};

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "builder-git-"));
  git("init", "-q", "-b", "main");
  write("a.ts");
  git("add", "a.ts");
  git("commit", "-q", "-m", "init");
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe("assertClean", () => {
  it("passes a clean tree, untracked never-uploaded files and the handoff files", () => {
    write(".env", "SECRET=1");
    write("dist/out.js");
    write(".appkit/handoff.md");
    expect(() => assertClean(root)).not.toThrow();
  });

  it("refuses uncommitted changes and untracked files that a push would upload", () => {
    write("b.ts");
    expect(() => assertClean(root)).toThrow(/b\.ts/);
  });

  it("refuses a modified tracked file even if it is never uploaded", () => {
    write(".env.local", "A=1");
    git("add", "-f", ".env.local");
    git("commit", "-q", "-m", "env");
    write(".env.local", "A=2");
    expect(() => assertClean(root)).toThrow(/\.env\.local/);
  });

  it("refuses a staged rename into a never-uploaded folder", () => {
    fs.mkdirSync(path.join(root, "dist"));
    git("mv", "a.ts", "dist/a.ts");
    expect(() => assertClean(root)).toThrow(/a\.ts/);
  });
});

describe("assertUploadable", () => {
  it("passes a history without never-uploaded files", () => {
    expect(() => assertUploadable(root)).not.toThrow();
  });

  it("refuses a .env that was committed and later deleted", () => {
    write(".env", "SECRET=1");
    git("add", "-f", ".env");
    git("commit", "-q", "-m", "oops");
    git("rm", "-q", "--cached", ".env");
    git("commit", "-q", "-m", "remove");
    expect(() => assertUploadable(root)).toThrow(/\.env/);
  });
});
