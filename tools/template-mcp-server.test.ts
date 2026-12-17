import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import { join, resolve } from "node:path";

import { afterAll } from "vitest";

const root = resolve(import.meta.dirname, "..");
const output = join(root, ".smoke-test", `mcp-server-test-${process.pid}`);
execFileSync(
  process.execPath,
  [
    "--import",
    join(root, "node_modules/tsx/dist/loader.mjs"),
    join(root, "tools/smoke-test-template.ts"),
    "--output-dir",
    output,
    "--all-plugins",
  ],
  { cwd: root, timeout: 60_000 },
);
afterAll(() => rmSync(output, { recursive: true, force: true }));
await import(`${output}/server/mcp-server.test.ts`);
