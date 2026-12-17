import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";

import { afterEach, expect, test } from "vitest";
import { parse } from "yaml";

const root = resolve(import.meta.dirname, "..");
const outputs: string[] = [];
afterEach(() => {
  for (const output of outputs.splice(0))
    rmSync(join(root, output), { recursive: true, force: true });
});

function scaffold(...flags: string[]): string {
  const output = `.smoke-test/app-yaml-${process.pid}-${outputs.length}`;
  outputs.push(output);
  execFileSync(
    process.execPath,
    [
      "--import",
      join(root, "node_modules/tsx/dist/loader.mjs"),
      join(root, "tools/smoke-test-template.ts"),
      "--output-dir",
      output,
      ...flags,
    ],
    { cwd: root, stdio: "pipe", timeout: 60_000 },
  );
  return join(root, output);
}

function scaffoldAppYaml(...flags: string[]): Record<string, unknown> {
  return parse(readFileSync(join(scaffold(...flags), "app.yaml"), "utf-8"));
}

test(
  "with --all-plugins, app.yaml sets the database plugin's env beside the health check",
  {
    timeout: 60_000,
  },
  () => {
    const dir = scaffold("--all-plugins");
    const app = parse(readFileSync(join(dir, "app.yaml"), "utf-8"));
    const server = readFileSync(join(dir, "server/server.ts"), "utf-8");
    expect(server).toContain("database()");
    expect(server).not.toContain("lakebase()");
    expect(server).not.toContain("setupSampleLakebaseRoutes");
    expect(app.health_check).toEqual({ path: "/health" });
    expect(app.env).toEqual([
      { name: "APPKIT_DB_MIGRATE_ON_START", value: "true" },
    ]);
  },
);

test(
  "failed startup exits with an open HTTP listener",
  { timeout: 60_000 },
  () => {
    const app = scaffold();
    const sdk = join(app, "node_modules/@databricks/appkit");
    mkdirSync(sdk, { recursive: true });
    writeFileSync(
      join(sdk, "package.json"),
      JSON.stringify({ type: "module", exports: "./index.js" }),
    );
    writeFileSync(
      join(sdk, "index.js"),
      `import { createServer } from 'node:http';
export const server = () => ({});
export async function createApp() {
  await new Promise(resolve => createServer().listen(0, '127.0.0.1', resolve));
  throw new Error('migration refused after listen');
}`,
    );
    const result = spawnSync(process.execPath, ["server/server.ts"], {
      cwd: app,
      encoding: "utf8",
      timeout: 3000,
    });
    expect(result.stderr).toContain("migration refused after listen");
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(1);
  },
);

test(
  "without plugins, app.yaml has the health check and no env",
  {
    timeout: 60_000,
  },
  () => {
    const app = scaffoldAppYaml();
    expect(app.health_check).toEqual({ path: "/health" });
    expect(app).not.toHaveProperty("env");
  },
);

test(
  "with --all-plugins, the MCP server registers with its config and ships its test",
  {
    timeout: 60_000,
  },
  () => {
    const app = scaffold("--all-plugins");
    const server = readFileSync(join(app, "server/server.ts"), "utf-8");
    expect(server).toContain("mcp(mcpConfig),");
    expect(server).toContain("import { mcpConfig } from './mcp-server';");
    expect(
      readFileSync(join(app, "server/mcp-server.test.ts"), "utf-8"),
    ).toBeTruthy();
    const mcpServer = readFileSync(join(app, "server/mcp-server.ts"), "utf-8");
    expect(mcpServer).toContain("app_identity");
    expect(mcpServer).toContain("caller_identity");
    expect(mcpServer).not.toContain("{{");
  },
);

test(
  "without plugins, no MCP files render",
  {
    timeout: 60_000,
  },
  () => {
    const app = scaffold();
    expect(
      existsSync(join(app, "server/mcp-server.ts")),
      "mcp-server.ts must not render",
    ).toBe(false);
    expect(
      existsSync(join(app, "client/src/pages/mcp/McpPage.tsx")),
      "McpPage.tsx must not render",
    ).toBe(false);
    expect(readFileSync(join(app, "server/server.ts"), "utf-8")).not.toContain(
      "mcp",
    );
  },
);
