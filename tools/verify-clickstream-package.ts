import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { gzipSync } from "node:zlib";

import { build } from "esbuild";

const root = resolve(import.meta.dirname, "..");
const appkit = join(root, "packages/appkit");
const archives = readdirSync(join(appkit, "tmp")).filter((file) =>
  file.endsWith(".tgz"),
);
assert.equal(archives.length, 1, "Run pnpm pack:prerelease first");
const archive = join(appkit, "tmp", archives[0]);
const cwd = realpathSync(mkdtempSync(join(tmpdir(), "appkit-clickstream-")));
const specifier = "@databricks/appkit/beta/clickstream";
const digest = (bytes: Buffer) =>
  createHash("sha256").update(bytes).digest("hex");
try {
  const pkg = join(cwd, "node_modules/@databricks/appkit");
  mkdirSync(pkg, { recursive: true });
  execFileSync("tar", ["-xzf", archive, "-C", pkg, "--strip-components=1"]);
  const entry = join(cwd, "consumer.ts");
  const module = createRequire(entry).resolve(specifier);
  assert.equal(module, join(pkg, "dist/clickstream/index.js"));
  const bytes = readFileSync(module);
  assert.deepEqual(
    bytes,
    readFileSync(join(appkit, "dist/clickstream/index.js")),
  );
  assert.match(
    bytes.toString(),
    /web-vitals 6\.1\.1, Copyright 2020 Google LLC\. Apache License 2\.0/,
  );
  assert.match(
    readFileSync(join(pkg, "NOTICE.md"), "utf8"),
    /web-vitals.*6\.1\.1.*Apache-2.0/,
  );
  assert.match(
    readFileSync(join(pkg, "docs/clickstream.md"), "utf8"),
    /@databricks\/appkit\/beta\/clickstream/,
  );
  assert.match(
    readFileSync(join(pkg, "dist/clickstream/index.d.ts"), "utf8"),
    /clickstream/,
  );
  writeFileSync(
    entry,
    `import { clickstream } from "${specifier}";
clickstream.init({ webVitals: true, includePath: false });
clickstream.page();
clickstream.track("report_exported", { format: "csv", rows: 1240, cached: false });
await clickstream.flush();
clickstream.shutdown();
`,
  );
  writeFileSync(
    join(cwd, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        strict: true,
        noEmit: true,
        module: "ESNext",
        target: "ES2022",
        moduleResolution: "bundler",
        types: [],
      },
    }),
  );
  execFileSync(join(root, "node_modules/.bin/tsc"), [], {
    cwd,
    stdio: "inherit",
  });
  const browser = await build({
    absWorkingDir: cwd,
    entryPoints: [entry],
    platform: "browser",
    format: "esm",
    bundle: true,
    metafile: true,
    write: false,
  });
  const inputs = browser.metafile.inputs;
  assert.deepEqual(Object.keys(inputs).sort(), [
    "consumer.ts",
    "node_modules/@databricks/appkit/dist/clickstream/index.js",
  ]);
  assert.deepEqual(
    inputs["node_modules/@databricks/appkit/dist/clickstream/index.js"].imports,
    [],
  );
  assert.deepEqual(
    Object.values(browser.metafile.outputs).flatMap((output) => output.imports),
    [],
  );
  for (const name of ["index", "beta"]) {
    const graph = await build({
      entryPoints: [join(appkit, `dist/${name}.js`)],
      platform: "node",
      format: "esm",
      bundle: true,
      packages: "external",
      metafile: true,
      write: false,
    });
    // The beta entry ships the clickstream() server plugin (dist/plugins/clickstream),
    // never the browser client (dist/clickstream) or web-vitals.
    const browserClient =
      /(^|\/)dist\/clickstream\/|beta\/clickstream|web-vitals/;
    for (const [file, input] of Object.entries(graph.metafile.inputs)) {
      assert.doesNotMatch(file, browserClient);
      for (const dep of input.imports)
        assert.doesNotMatch(dep.path, browserClient);
    }
  }
  console.log(`${archives[0]} sha256=${digest(readFileSync(archive))}`);
  console.log(
    `Standalone browser module: ${bytes.length} bytes, ${gzipSync(bytes).length} gzip, sha256=${digest(bytes)}`,
  );
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
