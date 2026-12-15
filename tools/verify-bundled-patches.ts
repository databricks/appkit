/**
 * End-to-end check that a built tarball's bundled patched dependencies survive
 * a real consumer install, with both npm and pnpm.
 *
 * Usage (after `pnpm tarball` / `pnpm tarball:prerelease`):
 *   tsx tools/verify-bundled-patches.ts packages/appkit [packages/appkit-ui ...]
 *
 * Each install is stopped after VERIFY_INSTALL_TIMEOUT_MS (default 10 min).
 *
 * For each package it installs `<dir>/tmp/*.tgz` into a scratch project and,
 * from the installed package's real directory, asserts every
 * `bundledDependencies` entry resolves to the bundled (patched) copy and that
 * each of that copy's dependencies resolves too.
 *
 * When the package pins `@databricks/lakebase` and a sibling `../lakebase/tmp`
 * exists (`pnpm pack:prerelease` builds it), the scratch project overrides
 * `@databricks/lakebase` with the one pack of that version there, instead of
 * fetching the pinned version from the registry; it fails if there is not
 * exactly one. The source used is logged. On failure, the end of the package
 * manager's own output is printed: only its last 64 KiB is kept, in memory.
 */
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { findInstalledPackage, hashPackageDir } from "./bundle-patched-deps";

const packageDirs = process.argv.slice(2);
if (packageDirs.length === 0) {
  console.error("usage: verify-bundled-patches.ts <package-dir> [...]");
  process.exit(2);
}

// Generous (an install in CI took 3.5 min): a hang then fails with its output
// so far instead of being cut off by the job's own timeout.
const installTimeoutMs =
  Number(process.env.VERIFY_INSTALL_TIMEOUT_MS) || 10 * 60_000;

/** Keeps the last 64 KiB of `stream`, where a package manager prints its error. */
function keepTail(stream: NodeJS.ReadableStream) {
  let kept = Buffer.alloc(0);
  let omitted = 0;
  stream.on("data", (chunk: Buffer) => {
    kept = Buffer.concat([kept, chunk]);
    if (kept.length > 64 * 1024) {
      omitted += kept.length - 64 * 1024;
      kept = kept.subarray(-64 * 1024);
    }
  });
  return () =>
    `${omitted ? `[${omitted} earlier bytes omitted]\n` : ""}${kept.toString("utf-8")}`;
}

/**
 * Runs `<pm> install --ignore-scripts` in `cwd`, keeping only the tails of its
 * stdout and stderr, in memory and not on disk, so any amount of output is
 * fine. Resolves to why it failed (undefined if it did not) and those tails.
 */
function install(pm: string, cwd: string) {
  return new Promise<{ failure?: string; output: string }>((resolve) => {
    // Its own process group, so a timeout stops it and everything it started.
    // shortcut: POSIX process groups (CI, macOS).
    const child = spawn(pm, ["install", "--ignore-scripts"], {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    });
    const stdout = keepTail(child.stdout);
    const stderr = keepTail(child.stderr);
    let settled = false;
    const done = (failure?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      process.off("SIGINT", forward);
      process.off("SIGTERM", forward);
      resolve({ failure, output: stdout() + stderr() });
    };
    const killGroup = (signal: NodeJS.Signals) => {
      try {
        if (child.pid) process.kill(-child.pid, signal);
      } catch {
        // The whole group has already exited.
      }
    };
    // The group no longer gets the terminal's Ctrl-C (or a CI cancel's
    // SIGTERM): pass it on, then exit as that signal would (130 for SIGINT).
    const forward = (signal: NodeJS.Signals) => {
      killGroup(signal);
      process.exit(128 + os.constants.signals[signal]);
    };
    process.on("SIGINT", forward);
    process.on("SIGTERM", forward);
    const timer = setTimeout(() => {
      killGroup("SIGTERM");
      // For one that ignores SIGTERM, or a child of it.
      setTimeout(() => killGroup("SIGKILL"), 5_000);
      // Report now: a child holding the pipes would delay "close" forever.
      child.stdout.destroy();
      child.stderr.destroy();
      done(`timed out after ${installTimeoutMs} ms`);
    }, installTimeoutMs);
    // A package manager that never started (ENOENT) says why here.
    child.on("error", (error) => done(error.message));
    child.on("close", (code, signal) =>
      done(code === 0 ? undefined : `exit ${code ?? signal}`),
    );
  });
}

let failures = 0;
const fail = (message: string) => {
  failures++;
  console.error(`  ✗ ${message}`);
};

for (const packageDir of packageDirs) {
  const tmpDir = path.resolve(packageDir, "tmp");
  const manifest = JSON.parse(
    fs.readFileSync(path.join(tmpDir, "package.json"), "utf-8"),
  );
  const bundled: string[] = manifest.bundledDependencies ?? [];
  const tarball = fs.readdirSync(tmpDir).find((f) => f.endsWith(".tgz"));
  if (!tarball) throw new Error(`no tarball in ${tmpDir}; build it first`);
  console.log(
    `${manifest.name} (${tarball}): bundled ${bundled.join(", ") || "none"}`,
  );
  if (bundled.length === 0) continue;

  // The tarball pins the workspace's lakebase version, which the registry may
  // not serve yet right after a lakebase release: install the local pack of
  // that version (or its -pr. prerelease) instead. Like
  // tools/prepare-template-artifact.ts, require exactly one.
  const lakebaseVersion: string | undefined =
    manifest.dependencies?.["@databricks/lakebase"];
  const lakebaseDir = path.resolve(packageDir, "../lakebase/tmp");
  let overrides: Record<string, string> | undefined;
  if (lakebaseVersion && !fs.existsSync(lakebaseDir)) {
    console.log(
      `  using registry @databricks/lakebase@${lakebaseVersion} (no ${lakebaseDir})`,
    );
  } else if (lakebaseVersion) {
    const prefix = `databricks-lakebase-${lakebaseVersion}`;
    const packs = fs
      .readdirSync(lakebaseDir)
      .filter(
        (f) =>
          f.startsWith(prefix) &&
          /^(-pr\.[0-9a-f]+)?\.tgz$/.test(f.slice(prefix.length)),
      )
      .sort();
    if (packs.length !== 1) {
      fail(
        `expected exactly one ${prefix}[-pr.<sha>].tgz in ${lakebaseDir}, found [${packs.join(", ")}]`,
      );
      continue;
    }
    const pack = path.join(lakebaseDir, packs[0]);
    console.log(`  using local @databricks/lakebase: ${pack}`);
    overrides = { "@databricks/lakebase": `file:${pack}` };
  }

  for (const pm of ["npm", "pnpm"] as const) {
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), `verify-${pm}-`));
    try {
      fs.writeFileSync(
        path.join(scratch, "package.json"),
        JSON.stringify({
          name: "verify-consumer",
          private: true,
          dependencies: {
            [manifest.name]: `file:${path.join(tmpDir, tarball)}`,
          },
          overrides,
        }),
      );
      if (overrides) {
        // pnpm ignores package.json overrides; JSON is valid YAML.
        fs.writeFileSync(
          path.join(scratch, "pnpm-workspace.yaml"),
          JSON.stringify({ overrides }),
        );
      }
      const { failure, output } = await install(pm, scratch);
      if (failure) {
        // CI's only clue: why it failed and the end of its output.
        fail(`${pm} install failed (${failure}):\n${output}`);
        continue;
      }
      const installedDir = fs.realpathSync(
        path.join(scratch, "node_modules", manifest.name),
      );
      execFileSync(process.execPath, ["bin/appkit.js", "db", "--help"], {
        cwd: installedDir,
        stdio: "pipe",
      });
      for (const name of bundled) {
        const resolved = findInstalledPackage(installedDir, name);
        if (!resolved) {
          fail(`${pm}: ${name} does not resolve from ${manifest.name}`);
          continue;
        }
        const expected = hashPackageDir(
          path.join(tmpDir, "node_modules", name),
        );
        if (hashPackageDir(resolved.dir) !== expected) {
          fail(
            `${pm}: ${name} resolves to an unpatched copy (${resolved.dir})`,
          );
          continue;
        }
        for (const dep of Object.keys(resolved.dependencies)) {
          if (!findInstalledPackage(resolved.dir, dep)) {
            fail(`${pm}: ${name}'s dependency ${dep} does not resolve`);
          }
        }
        console.log(`  ✓ ${pm}: ${name} resolves to the bundled patched copy`);
      }
    } finally {
      fs.rmSync(scratch, { recursive: true, force: true });
    }
  }
}

if (failures > 0) {
  console.error(`${failures} bundled-patch check(s) failed`);
  // Not process.exit(): a timed-out install's SIGKILL is still pending.
  process.exitCode = 1;
}
