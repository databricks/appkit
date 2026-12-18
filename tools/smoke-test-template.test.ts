import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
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
    const app = scaffoldAppYaml("--all-plugins");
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
  "the rendered MCP server serves the template tools at /mcp",
  { timeout: 60_000 },
  async () => {
    const app = scaffold("--all-plugins");
    const { mcp } = await import("@databricks/appkit/beta");
    const { createTestApp } = await import("@databricks/appkit/testing");
    const { mcpConfig } = await import(`${app}/server/mcp-server.ts`);
    const booted = await createTestApp({ plugins: [mcp(mcpConfig)] });
    try {
      const response = await booted.post("/mcp", {
        headers: {
          accept: "application/json, text/event-stream",
          "mcp-protocol-version": "2025-03-26",
        },
        body: { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
      });
      const raw = await response.text();
      const payload = JSON.parse(
        raw.startsWith("event:")
          ? (
              raw.split("\n").find((line) => line.startsWith("data: ")) ?? ""
            ).slice(6)
          : raw,
      );
      expect(
        payload.result.tools.map((tool: { name: string }) => tool.name),
      ).toEqual(["app_identity", "caller_identity"]);
    } finally {
      await booted.close();
    }
  },
);

test.each([false, true])(
  "server.ts matches the Go template engine (all plugins: %s)",
  { timeout: 60_000 },
  (allPlugins) => {
    const dir = mkdtempSync(join(tmpdir(), "mcp-server-render-"));
    try {
      const program = join(dir, "render.go");
      writeFileSync(
        program,
        `package main
import ("encoding/json"; "os"; "text/template")
type Plugin struct { Stability string \`json:"stability"\` }
func main() {
  manifest, err := os.ReadFile(os.Args[2]); if err != nil { panic(err) }
  var data struct { Plugins map[string]Plugin \`json:"plugins"\` }
  if err = json.Unmarshal(manifest, &data); err != nil { panic(err) }
  if os.Args[3] == "false" { data.Plugins = map[string]Plugin{"server": data.Plugins["server"]} }
  tmpl := template.Must(template.ParseFiles(os.Args[1]))
  if err = tmpl.Execute(os.Stdout, map[string]any{"plugins": data.Plugins}); err != nil { panic(err) }
}`,
      );
      const expected = execFileSync(
        "go",
        [
          "run",
          program,
          join(root, "template/server/server.ts"),
          join(root, "template/appkit.plugins.json"),
          String(allPlugins),
        ],
        { encoding: "utf8" },
      );
      const app = allPlugins ? scaffold("--all-plugins") : scaffold();
      expect(readFileSync(join(app, "server/server.ts"), "utf8")).toBe(
        expected,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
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
