import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";

import { afterEach, beforeEach, expect, test } from "vitest";

const root = resolve(import.meta.dirname, "..");

let scratch: string;
beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), "verify-bundled-test-"));
  mkdirSync(join(scratch, "bin"));
  const pkg = join(scratch, "appkit", "tmp");
  mkdirSync(pkg, { recursive: true });
  writeFileSync(
    join(pkg, "package.json"),
    JSON.stringify({ name: "example", bundledDependencies: ["patched"] }),
  );
  writeFileSync(join(pkg, "example.tgz"), "");
});
afterEach(() => rmSync(scratch, { recursive: true, force: true }));

/** Replaces `npm` and `pnpm` with a script that runs `body` and exits 42. */
function fakePackageManagers(body: string) {
  for (const pm of ["npm", "pnpm"]) {
    writeFileSync(
      join(scratch, "bin", pm),
      `#!${process.execPath}\nconst fs = require("node:fs");\n${body}\nprocess.exit(42);\n`,
      { mode: 0o755 },
    );
  }
}

function runVerifier() {
  const result = spawnSync(
    process.execPath,
    [
      "--import",
      "tsx",
      join(root, "tools/verify-bundled-patches.ts"),
      join(scratch, "appkit"),
    ],
    {
      cwd: root,
      env: {
        ...process.env,
        PATH: `${join(scratch, "bin")}${delimiter}${process.env.PATH}`,
      },
      encoding: "utf-8",
    },
  );
  expect(result.status).toBe(1);
  return result.stdout + result.stderr;
}

test.each(["stdout", "stderr"] as const)(
  "reports npm %s when bundled-patch installation fails",
  (stream) => {
    fakePackageManagers(
      "process.stdout.write('npm stdout detail');\nprocess.stderr.write('npm stderr detail');",
    );
    expect(runVerifier()).toContain(`npm ${stream} detail`);
  },
);

test("installs the locally packed lakebase instead of the registry's", () => {
  // The appkit tarball pins the workspace lakebase version, which the registry
  // may not serve yet right after a lakebase release.
  const lakebaseDir = join(scratch, "lakebase", "tmp");
  mkdirSync(lakebaseDir, { recursive: true });
  const lakebase = join(
    lakebaseDir,
    "databricks-lakebase-1.2.3-pr.abc1234.tgz",
  );
  writeFileSync(lakebase, "");
  // npm reads overrides from package.json, pnpm only from pnpm-workspace.yaml.
  fakePackageManagers(
    "for (const f of ['package.json', 'pnpm-workspace.yaml']) if (fs.existsSync(f)) console.log(f, JSON.stringify(JSON.parse(fs.readFileSync(f, 'utf-8')).overrides));",
  );

  const output = runVerifier();
  const override = JSON.stringify({
    "@databricks/lakebase": `file:${lakebase}`,
  });
  expect(output).toContain(`package.json ${override}`);
  expect(output).toContain(`pnpm-workspace.yaml ${override}`);
});
