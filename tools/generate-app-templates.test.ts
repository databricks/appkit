import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, expect, test, vi } from "vitest";

const root = resolve(import.meta.dirname, "..");
const template = join(root, "template");
const sourcePath = join(template, "server/mcp-server.ts");
const source = readFileSync(sourcePath, "utf8");
const scratch: string[] = [];

afterEach(() => {
  vi.doUnmock("node:fs");
  vi.doUnmock("node:child_process");
  vi.unstubAllEnvs();
  vi.resetModules();
  for (const dir of scratch.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

async function variantWithSource(templateSource: string) {
  const dir = mkdtempSync(join(tmpdir(), "mcp-post-process-"));
  scratch.push(dir);
  const variant = join(dir, "variant");
  cpSync(template, variant, { recursive: true });
  // A previously rendered variant's server keeps its original metadata.
  writeFileSync(
    join(variant, "server/mcp-server.ts"),
    source
      .replace("{{if .plugins.mcp -}}\n", "")
      .replace("{{- end}}", "")
      .replace("{{.projectName}}", "original-app")
      .replace("{{js .appDescription}}", "Original description"),
  );
  writeFileSync(
    join(variant, "server/server.ts"),
    "import { createApp, server } from '@databricks/appkit';\n" +
      "import { mcp } from '@databricks/appkit/beta';\n" +
      "import { mcpConfig } from './mcp-server';\n" +
      "createApp({ plugins: [server(), mcp(mcpConfig)] });\n",
  );
  writeFileSync(
    join(variant, "databricks.yml"),
    "host: https://example.test\n",
  );
  vi.stubEnv("APP_TEMPLATES_OUTPUT_DIR", join(dir, "output"));

  // postProcess reads its source from the fixed template directory.
  vi.doMock("node:fs", async (importOriginal) => {
    const actual = await importOriginal<typeof import("node:fs")>();
    return {
      ...actual,
      readFileSync: (...args: Parameters<typeof actual.readFileSync>) =>
        args[0] === sourcePath ? templateSource : actual.readFileSync(...args),
    };
  });
  const sync = vi.fn(() => {
    const pluginsPath = join(variant, "appkit.plugins.json");
    const manifest = JSON.parse(readFileSync(pluginsPath, "utf8"));
    delete manifest.plugins.mcp;
    writeFileSync(pluginsPath, JSON.stringify(manifest));
    return { status: 0 };
  });
  vi.doMock("node:child_process", async (importOriginal) => {
    const actual = await importOriginal<typeof import("node:child_process")>();
    return {
      ...actual,
      spawnSync: (cmd: string, args: string[], options: object) => {
        if (args[0] === "apps") throw new Error("generator ran on import");
        if (cmd === "node" && args.includes("sync")) {
          return sync();
        }
        return actual.spawnSync(cmd, args, options);
      },
    };
  });
  const { postProcess } = await import("./generate-app-templates");
  return {
    variant,
    sync,
    run: () =>
      postProcess(variant, {
        name: "original-app",
        features: ["mcp"],
        description: "Original description",
      }),
  };
}

// `go run` compiles the renderer first, which is slow on a cold Go build cache.
test(
  "a published MCP variant keeps the plugin and renders new metadata after sync",
  { timeout: 60_000 },
  async () => {
    const { variant, run, sync } = await variantWithSource(source);
    run();
    expect(sync).toHaveBeenCalledOnce();
    const plugins = JSON.parse(
      readFileSync(join(variant, "appkit.plugins.json"), "utf8"),
    );
    expect(plugins.plugins.mcp.requiredByTemplate).toBe(true);
    const { renderGoTemplate } = await vi.importActual<{
      renderGoTemplate: (
        templatePath: string,
        data: Record<string, unknown>,
      ) => string;
    }>("./go-template");
    const rendered = renderGoTemplate(
      join(variant, "server/mcp-server.ts.tmpl"),
      {
        projectName: "renamed-app",
        appDescription: `A "double" 'single' \\ slash`,
      },
    );
    expect(rendered).toContain("name: 'renamed-app'");
    expect(rendered).toContain(
      String.raw`description: 'A \"double\" \'single\' \\ slash'`,
    );
    expect(rendered).not.toContain("original-app");
  },
);

test.each([
  ["standard", "{{if .plugins.mcp -}}", "{{- end}}"],
  ["spaced", "{{ if .plugins.mcp -}}", "{{ end }}"],
  ["trimmed and spaced", "{{- if   .plugins.mcp -}}", "{{- end}}"],
  ["right-trimmed end", "{{if .plugins.mcp -}}", "{{- end -}}"],
])("postProcess strips the %s MCP guard", async (_name, start, end) => {
  const { variant, run } = await variantWithSource(
    source.replace("{{if .plugins.mcp -}}", start).replace("{{- end}}", end),
  );
  run();
  const emitted = readFileSync(
    join(variant, "server/mcp-server.ts.tmpl"),
    "utf8",
  );
  expect(emitted).not.toContain(start);
  expect(emitted.trimEnd().endsWith(end)).toBe(false);
  expect(emitted).toContain("const app_identity = tool(");
});

test("postProcess rejects a missing MCP guard", async () => {
  const { run } = await variantWithSource(
    source.replace("{{if .plugins.mcp -}}\n", "").replace("{{- end}}", ""),
  );
  expect(run).toThrow(/wrapped|guard/i);
});
