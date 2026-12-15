import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";

import { afterEach, beforeEach, expect, test, vi } from "vitest";

const root = resolve(import.meta.dirname, "..");

let scratch: string;
beforeEach(() => {
  // npm pack leaves bundled node_modules out when given a symlinked path
  // (macOS: /var/folders -> /private/var/folders).
  scratch = realpathSync(mkdtempSync(join(tmpdir(), "verify-bundled-test-")));
  mkdirSync(join(scratch, "bin"));
  mkdirSync(join(scratch, "tmp"));
});
afterEach(() => rmSync(scratch, { recursive: true, force: true }));

/** Writes `files` into `<scratch>/<dir>/tmp`, where `pnpm tarball` packs. */
function writeTmp(dir: string, files: Record<string, string>) {
  for (const [file, content] of Object.entries(files)) {
    const target = join(scratch, dir, "tmp", file);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
}

const fakeAppkit = () =>
  writeTmp("appkit", {
    "package.json": JSON.stringify({
      name: "example",
      bundledDependencies: ["patched"],
    }),
    "example.tgz": "",
  });

/** Replaces `npm` and `pnpm` with a script that runs `body` and exits `code`. */
function fakePackageManagers(body: string, code = 42) {
  for (const pm of ["npm", "pnpm"]) {
    writeFileSync(
      join(scratch, "bin", pm),
      `#!${process.execPath}\n${body}\nprocess.exitCode = ${code};\n`,
      { mode: 0o755 },
    );
  }
}

const verifierArgs = () => [
  "--import",
  "tsx",
  join(root, "tools/verify-bundled-patches.ts"),
  join(scratch, "appkit"),
];
const verifierEnv = (env: NodeJS.ProcessEnv = {}) => ({
  ...process.env,
  PATH: `${join(scratch, "bin")}${delimiter}${process.env.PATH}`,
  ...env,
});

/** Runs the verifier; `timeout` (ms) kills it, so a hang fails the test. */
function runVerifier(env: NodeJS.ProcessEnv = {}, timeout?: number) {
  const result = spawnSync(process.execPath, verifierArgs(), {
    cwd: root,
    env: verifierEnv(env),
    encoding: "utf-8",
    timeout,
  });
  return { status: result.status, output: result.stdout + result.stderr };
}

test.each(["stdout", "stderr"] as const)(
  "reports npm %s when bundled-patch installation fails",
  (stream) => {
    fakeAppkit();
    fakePackageManagers(
      "process.stdout.write('npm stdout detail');\nprocess.stderr.write('npm stderr detail');",
    );
    const { status, output } = runVerifier();
    expect(status).toBe(1);
    expect(output).toContain(`npm ${stream} detail`);
  },
);

test("reports only the end of a huge failing install's output", () => {
  fakeAppkit();
  fakePackageManagers(
    "process.stdout.write('x'.repeat(2 * 1024 * 1024));\nprocess.stderr.write('npm error at the end');",
  );
  const { status, output } = runVerifier();
  expect(status).toBe(1);
  expect(output).toContain("npm error at the end");
  expect(output).toContain("earlier bytes omitted");
  // Two failures (npm, pnpm), each a bounded tail of the 2 MiB output.
  expect(output.length).toBeLessThan(200_000);
});

test("keeps no copy of a noisy install's output on disk", () => {
  fakeAppkit();
  // After 2 MiB of output, report the bytes on disk under the verifier's TMPDIR.
  fakePackageManagers(
    [
      "process.stdout.write('x'.repeat(2 * 1024 * 1024));",
      "const fs = require('node:fs'), path = require('node:path'), t = process.env.TMPDIR;",
      "const bytes = fs.readdirSync(t, { recursive: true }).map((f) => fs.statSync(path.join(t, f))).filter((s) => s.isFile()).reduce((n, s) => n + s.size, 0);",
      "process.stderr.write(`bytes on disk: ${bytes}`);",
    ].join("\n"),
  );
  const { status, output } = runVerifier({ TMPDIR: join(scratch, "tmp") });
  expect(status).toBe(1);
  const bytes = Number(/bytes on disk: (\d+)/.exec(output)?.[1]);
  expect(bytes).toBeLessThan(64 * 1024);
});

test("passes a successful install that prints more than 1 MiB", () => {
  writeTmp("appkit", {
    "package.json": JSON.stringify({
      name: "example",
      bundledDependencies: ["patched"],
    }),
    "example.tgz": "",
    "bin/appkit.js": "",
    "node_modules/patched/package.json": JSON.stringify({ name: "patched" }),
  });
  // Installs by copying the unpacked package, after verbose-sized output.
  const unpacked = JSON.stringify(join(scratch, "appkit", "tmp"));
  fakePackageManagers(
    `process.stdout.write("x".repeat(2 * 1024 * 1024));\nrequire("node:fs").cpSync(${unpacked}, "node_modules/example", { recursive: true });`,
    0,
  );
  const { status, output } = runVerifier();
  expect(output).not.toContain("install failed");
  expect(output).toContain(
    "✓ pnpm: patched resolves to the bundled patched copy",
  );
  expect(status).toBe(0);
});

test.each([
  {
    packs: undefined,
    expected: "using registry @databricks/lakebase@99.0.0",
  },
  {
    packs: ["databricks-lakebase-98.0.0.tgz"],
    expected: "expected exactly one databricks-lakebase-99.0.0[-pr.<sha>].tgz",
  },
  {
    packs: [
      "databricks-lakebase-99.0.0.tgz",
      "databricks-lakebase-99.0.0-pr.abc1234.tgz",
    ],
    expected:
      "found [databricks-lakebase-99.0.0-pr.abc1234.tgz, databricks-lakebase-99.0.0.tgz]",
  },
])("picks the lakebase source: $packs", ({ packs, expected }) => {
  writeTmp("appkit", {
    "package.json": JSON.stringify({
      name: "example",
      dependencies: { "@databricks/lakebase": "99.0.0" },
      bundledDependencies: ["patched"],
    }),
    "example.tgz": "",
  });
  if (packs)
    writeTmp("lakebase", Object.fromEntries(packs.map((f) => [f, ""])));
  fakePackageManagers("");
  const { status, output } = runVerifier();
  expect(status).toBe(1);
  expect(output).toContain(expected);
});

test(
  "stops a hanging install and reports its output",
  { timeout: 30_000 },
  () => {
    fakeAppkit();
    fakePackageManagers(
      "process.stdout.write('npm output before the hang');\nsetTimeout(() => {}, 10_000);",
    );
    const { status, output } = runVerifier({
      VERIFY_INSTALL_TIMEOUT_MS: "1000",
    });
    expect(status).toBe(1);
    expect(output).toContain("npm install failed (timed out after 1000 ms)");
    expect(output).toContain("npm output before the hang");
  },
);

test(
  "stops an install that ignores SIGTERM and whose child holds its output",
  { timeout: 60_000 },
  () => {
    fakeAppkit();
    const holder =
      "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000); // verify-bundled-holder";
    const holders = join(scratch, "holders");
    fakePackageManagers(
      [
        "process.on('SIGTERM', () => {});",
        "process.stdout.write('npm output before the hang');",
        `const { pid } = require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(holder)}], { stdio: ['ignore', 'inherit', 'inherit'] });`,
        `require('node:fs').appendFileSync(${JSON.stringify(holders)}, pid + '\\n');`,
        "setInterval(() => {}, 1000);",
      ].join("\n"),
    );
    const { status, output } = runVerifier(
      { VERIFY_INSTALL_TIMEOUT_MS: "1000" },
      30_000,
    );
    expect(status).toBe(1);
    expect(output).toContain("npm install failed (timed out after 1000 ms)");
    expect(output).toContain("npm output before the hang");
    // The escalation to SIGKILL reached the child that held the output.
    for (const pid of readFileSync(holders, "utf-8").trim().split("\n")) {
      expect(() => process.kill(Number(pid), 0)).toThrow();
    }
  },
);

test("Ctrl-C stops the running install and exits 130", async () => {
  fakeAppkit();
  const pidFile = join(scratch, "install-pid");
  fakePackageManagers(
    `require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));\nsetInterval(() => {}, 1000);`,
  );
  const verifier = spawn(process.execPath, verifierArgs(), {
    cwd: root,
    env: verifierEnv(),
    stdio: "ignore",
  });
  await vi.waitFor(() => expect(existsSync(pidFile)).toBe(true), {
    timeout: 15_000,
  });
  verifier.kill("SIGINT");
  const [code] = await once(verifier, "exit");
  expect(code).toBe(130);
  const pid = Number(readFileSync(pidFile, "utf-8"));
  await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow());
});

test("reports why a package manager could not start", () => {
  fakeAppkit();
  const { status, output } = runVerifier({ PATH: join(scratch, "bin") });
  expect(status).toBe(1);
  expect(output).toContain("npm install failed (spawn npm ENOENT)");
});

test(
  "installs the locally packed lakebase with real npm and pnpm",
  { timeout: 120_000 },
  () => {
    // Offline, so the pinned lakebase version can only come from the local
    // pack, as right after a release the registry does not serve yet.
    const offline = {
      npm_config_offline: "true",
      pnpm_config_offline: "true",
      npm_config_cache: join(scratch, "npm-cache"),
      // Keep the scratch packs out of the developer's global pnpm store.
      // pnpm 11 reads pnpm_config_*, pnpm 10 (a global one, outside `pnpm test`)
      // reads npm_config_*.
      pnpm_config_store_dir: join(scratch, "pnpm-store"),
      npm_config_store_dir: join(scratch, "pnpm-store"),
      TMPDIR: join(scratch, "tmp"),
    };
    writeTmp("appkit", {
      "package.json": JSON.stringify({
        name: "example",
        version: "1.0.0",
        dependencies: { "@databricks/lakebase": "99.0.0", patched: "1.0.0" },
        bundledDependencies: ["patched"],
      }),
      "bin/appkit.js": "",
      "node_modules/patched/package.json": JSON.stringify({
        name: "patched",
        version: "1.0.0",
      }),
    });
    writeTmp("lakebase", {
      "package.json": JSON.stringify({
        name: "@databricks/lakebase",
        version: "99.0.0-pr.abc1234",
      }),
      // A stale pack of another version, unusable if picked.
      "databricks-lakebase-98.0.0.tgz": "",
    });
    for (const dir of ["appkit", "lakebase"]) {
      const tmp = join(scratch, dir, "tmp");
      execFileSync("npm", ["pack", tmp, "--pack-destination", tmp], {
        env: { ...process.env, ...offline },
        stdio: "pipe",
      });
    }
    // Outside a project, corepack's pnpm shim would fetch "latest"; pin ours.
    const { packageManager } = JSON.parse(
      readFileSync(join(root, "package.json"), "utf-8"),
    );
    writeFileSync(
      join(scratch, "package.json"),
      JSON.stringify({ packageManager }),
    );

    const { status, output } = runVerifier(offline);
    expect(output).toContain(
      `using local @databricks/lakebase: ${join(scratch, "lakebase", "tmp", "databricks-lakebase-99.0.0-pr.abc1234.tgz")}`,
    );
    expect(output).toContain(
      "✓ npm: patched resolves to the bundled patched copy",
    );
    expect(output).toContain(
      "✓ pnpm: patched resolves to the bundled patched copy",
    );
    expect(status).toBe(0);
    expect(existsSync(join(scratch, "pnpm-store"))).toBe(true);
  },
);
