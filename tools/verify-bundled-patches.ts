/**
 * End-to-end check that a built tarball's bundled patched dependencies survive
 * a real consumer install, with both npm and pnpm.
 *
 * Usage (after `pnpm tarball` / `pnpm tarball:prerelease`):
 *   tsx tools/verify-bundled-patches.ts packages/appkit [packages/appkit-ui ...]
 *
 * For each package it installs `<dir>/tmp/*.tgz` into a scratch project and,
 * from the installed package's real directory, asserts every
 * `bundledDependencies` entry resolves to the bundled (patched) copy and that
 * each of that copy's dependencies resolves too.
 *
 * When the package pins `@databricks/lakebase` and a sibling `../lakebase/tmp`
 * holds a pack of that version (`pnpm pack:prerelease` builds it), the scratch
 * project overrides `@databricks/lakebase` with it instead of fetching the
 * pinned version from the registry. On failure, the package manager's own
 * output is printed.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { findInstalledPackage, hashPackageDir } from "./bundle-patched-deps";

const packageDirs = process.argv.slice(2);
if (packageDirs.length === 0) {
  console.error("usage: verify-bundled-patches.ts <package-dir> [...]");
  process.exit(2);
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
  // that version (or its -pr. prerelease) instead, as
  // tools/prepare-template-artifact.ts does.
  const lakebaseVersion: string | undefined =
    manifest.dependencies?.["@databricks/lakebase"];
  const lakebasePrefix = `databricks-lakebase-${lakebaseVersion}`;
  const lakebaseDir = path.resolve(packageDir, "../lakebase/tmp");
  const lakebaseTarball =
    lakebaseVersion && fs.existsSync(lakebaseDir)
      ? fs
          .readdirSync(lakebaseDir)
          .find(
            (f) =>
              f === `${lakebasePrefix}.tgz` ||
              (f.startsWith(`${lakebasePrefix}-pr.`) && f.endsWith(".tgz")),
          )
      : undefined;
  const overrides = lakebaseTarball
    ? {
        "@databricks/lakebase": `file:${path.join(lakebaseDir, lakebaseTarball)}`,
      }
    : undefined;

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
      try {
        execFileSync(pm, ["install", "--ignore-scripts"], {
          cwd: scratch,
          encoding: "utf-8",
          stdio: "pipe",
          // The default 1 MiB cap would kill a successful but verbose install.
          maxBuffer: Infinity,
        });
      } catch (error) {
        // CI's only clue: the package manager's output, and the message's first
        // line for one that never started (ENOENT).
        const { message, stdout, stderr } = error as Error & {
          stdout?: string;
          stderr?: string;
        };
        fail(
          `${pm} install failed (${message.split("\n", 1)[0]}):\n${stdout ?? ""}${stderr ?? ""}`,
        );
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
  process.exit(1);
}
