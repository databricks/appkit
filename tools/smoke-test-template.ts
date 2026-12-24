#!/usr/bin/env tsx
/**
 * Smoke test for the committed template.
 *
 * Scaffolds the template into a scratch directory with rendered placeholders,
 * then optionally installs with the selected package manager, exercises the
 * native parser, builds, and checks HTTP startup.
 *
 * Go template placeholders are rendered with simple values:
 * - {{.projectName}} → smoke-test-app
 * - {{.appDescription}} → Smoke test app
 * - {{.appEnv}} → (empty, which means the conditional block is omitted)
 *
 * Usage:
 *   tsx tools/smoke-test-template.ts [--output-dir <path>] [--package-manager <pm>] [--run] [--all-plugins]
 *
 * Options:
 *   --output-dir        Optional. Scratch directory for the scaffolded app.
 *                       Must be under .smoke-test. Defaults to ".smoke-test/app".
 *   --package-manager   Optional. Package manager to scaffold (pnpm or npm).
 *                       Defaults to "pnpm". (short: -p)
 *   --run              Install, build with prebuild, and check HTTP startup.
 *   --all-plugins      Register all compatible plugins (database instead of lakebase).
 *                      With --run, install, then typecheck and lint instead of building.
 *   --postgres-plugin  With --all-plugins, select database (default) or lakebase.
 *   --local-sdk        Use locally packed SDKs for the pnpm all-plugins run.
 */

import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  rmSync,
  readdirSync,
} from "node:fs";
import { join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";

import {
  checkAllPluginsTemplate,
  runTemplateSmoke,
  selectSmokePackageManager,
} from "./template-smoke-runner";

const ROOT = process.cwd();

const { values } = parseArgs({
  options: {
    "output-dir": { type: "string", default: ".smoke-test/app" },
    "package-manager": { type: "string", default: "pnpm", short: "p" },
    run: { type: "boolean", default: false },
    "all-plugins": { type: "boolean", default: false },
    "postgres-plugin": { type: "string" },
    "local-sdk": { type: "boolean", default: false },
  },
  strict: true,
});

// oxlint-disable-next-line typescript/no-non-null-assertion -- default value guarantees this is defined
const outputDir = values["output-dir"]!;
// oxlint-disable-next-line typescript/no-non-null-assertion -- default value guarantees this is defined
const packageManager = values["package-manager"]!;
const SCRATCH_DIR = resolve(ROOT, outputDir);

if (packageManager !== "npm" && packageManager !== "pnpm") {
  throw new Error(`Unsupported package manager: ${packageManager}`);
}
if (!SCRATCH_DIR.startsWith(`${join(ROOT, ".smoke-test")}/`)) {
  throw new Error("Smoke output must be a subdirectory of .smoke-test");
}
if (
  values["local-sdk"] &&
  (!values.run || !values["all-plugins"] || packageManager !== "pnpm")
) {
  throw new Error(
    "--local-sdk requires --run --all-plugins --package-manager pnpm",
  );
}

const postgresPlugin = values["postgres-plugin"] ?? "database";
if (postgresPlugin !== "database" && postgresPlugin !== "lakebase") {
  throw new Error("--postgres-plugin must be database or lakebase");
}
if (values["postgres-plugin"] && !values["all-plugins"]) {
  throw new Error("--postgres-plugin requires --all-plugins");
}

// Clean up any prior run
if (existsSync(SCRATCH_DIR)) {
  rmSync(SCRATCH_DIR, { recursive: true });
}
mkdirSync(SCRATCH_DIR, { recursive: true });

if (values["local-sdk"]) {
  execFileSync(
    process.execPath,
    [
      "--import",
      "tsx",
      "tools/prepare-template-artifact.ts",
      "--output-dir",
      relative(ROOT, SCRATCH_DIR),
    ],
    { cwd: ROOT, stdio: "inherit" },
  );
} else {
  cpSync(join(ROOT, "template"), SCRATCH_DIR, { recursive: true });
  console.log(`✓ Copied template → ${outputDir}`);
}

selectSmokePackageManager(SCRATCH_DIR, packageManager);

// Render placeholders in key files
const placeholders = {
  "{{.projectName}}": "smoke-test-app",
  "{{.appDescription}}": "Smoke test app",
  // js-escaped for a JS string literal (template/server/mcp-server.ts)
  "{{js .appDescription}}": "Smoke test app",
  '{{or .packageManager "pnpm"}}': packageManager,
};

const keepPluginBlocks = values["all-plugins"];
// Both Postgres plugins claim the same resource. Exercise each in a separate run.
const includePlugin = (name: string) =>
  keepPluginBlocks &&
  ((name !== "database" && name !== "lakebase") || name === postgresPlugin);
const GO_CONDITIONALS: Record<
  string,
  { pattern: RegExp; render: (block: string, ...groups: string[]) => string }
> = {
  ifOrAppEnvOrPlugin: {
    pattern:
      /{{-?\s*if\s+or((?:\s+\.(?:appEnv|plugins\.[a-zA-Z0-9_-]+))+)\s*-?\s*}}([\s\S]*?){{-?\s*end\s*-?\s*}}/g,
    render: (_block, terms, body) =>
      [...terms.matchAll(/\.plugins\.([a-zA-Z0-9_-]+)/g)].some(([, name]) =>
        includePlugin(name),
      )
        ? body
        : "",
  },
  ifAppEnv: {
    pattern: /{{-?\s*if\s+\.appEnv\s*}}[\s\S]*?{{-?\s*end\s*}}/g,
    render: () => "",
  },
  ifPlugin: {
    pattern:
      /{{-?\s*if\s+\.plugins\.([a-zA-Z0-9_-]+)\s*-?\s*}}([\s\S]*?){{-?\s*end\s*-?\s*}}/g,
    render: (_block, name, body) => (includePlugin(name) ? body : ""),
  },
};

/**
 * Recursively process all files in the scaffold directory to:
 * 1. Replace simple placeholders ({{.projectName}}, {{.appDescription}})
 * 2. Remove Go template conditionals for plugins and appEnv, or with --all-plugins keep the plugin blocks' content
 */
function processAllFiles(dir: string): void {
  const entries = readdirSync(dir, { withFileTypes: true });

  for (const entry of entries) {
    const fullPath = join(dir, entry.name);

    // Skip node_modules, dist, and hidden directories
    if (
      entry.name === "node_modules" ||
      entry.name === "dist" ||
      (entry.isDirectory() && entry.name.startsWith("."))
    ) {
      continue;
    }

    if (entry.isDirectory()) {
      processAllFiles(fullPath);
    } else if (
      entry.isFile() &&
      (fullPath.endsWith(".tsx") ||
        fullPath.endsWith(".ts") ||
        fullPath.endsWith(".json") ||
        fullPath.endsWith(".html") ||
        fullPath.endsWith(".tmpl") ||
        fullPath.endsWith(".yaml") ||
        fullPath.endsWith(".yml") ||
        fullPath.endsWith(".sql") ||
        fullPath.endsWith(".md"))
    ) {
      let content = readFileSync(fullPath, "utf-8");
      let modified = false;

      // Replace simple placeholders
      for (const [key, value] of Object.entries(placeholders)) {
        if (content.includes(key)) {
          content = content.replaceAll(key, value);
          modified = true;
        }
      }

      for (const { pattern, render } of Object.values(GO_CONDITIONALS)) {
        const rendered = content.replace(pattern, render);
        if (rendered !== content) {
          content = rendered;
          modified = true;
        }
      }

      if (modified) {
        if (content.trim()) writeFileSync(fullPath, content);
        else rmSync(fullPath);
      }
    }
  }
}

processAllFiles(SCRATCH_DIR);

// Substitute the Go plugin loops, but exercise the template's own startup and rejection handler.
const serverTsPath = join(SCRATCH_DIR, "server/server.ts");
if (existsSync(serverTsPath)) {
  const { plugins } = JSON.parse(
    readFileSync(join(SCRATCH_DIR, "appkit.plugins.json"), "utf-8"),
  ) as { plugins: Record<string, { stability?: string }> };
  const names = keepPluginBlocks
    ? Object.keys(plugins).filter(includePlugin).sort()
    : ["server"];
  const beta = names.filter((name) => plugins[name]?.stability === "beta");
  const stable = names.filter((name) => !beta.includes(name));
  // Apps set the AI Search index columns after scaffolding, as the plugin's setup steps say.
  // Apps set the AI Search index columns after scaffolding, as the plugin's setup steps say.
  // The MCP server needs its config; a bare mcp() discovers server/mcp/, which the template has none of.
  const register = (name: string) =>
    name === "aiSearch"
      ? "aiSearch({ indexes: { default: { columns: ['id'] } } })"
      : name === "mcp"
        ? "mcp(mcpConfig)"
        : `${name}()`;
  const imports = [
    `import { ${["createApp", ...stable].join(", ")} } from '@databricks/appkit';`,
    ...(beta.length
      ? [`import { ${beta.join(", ")} } from '@databricks/appkit/beta';`]
      : []),
  ];
  const source = readFileSync(serverTsPath, "utf8")
    .replace(
      /^[\s\S]*?from '@databricks\/appkit\/beta';\s*{{- end}}/,
      imports.join("\n"),
    )
    .replace(
      // The loop's body holds one nested `{{if eq $name "mcp"}}`, so its own
      // `{{- end}}` comes first; the pair of `{{- end}}`s closes the range.
      /{{- range \$name, \$_ := \.plugins}}[\s\S]*?{{- end}}\s*{{- end}}/,
      names.map((name) => `    ${register(name)},`).join("\n"),
    );
  writeFileSync(serverTsPath, source);
}

// A Go template construct the conditionals above don't handle would ship as broken code.
const unrendered = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.name === "node_modules" || entry.name.startsWith(".")) return [];
    if (entry.isDirectory()) return unrendered(path);
    return /\.(tsx?|json|sql)$/.test(entry.name) &&
      readFileSync(path, "utf-8").includes("{{")
      ? [path]
      : [];
  });
const leftover = unrendered(SCRATCH_DIR);
if (leftover.length) {
  throw new Error(
    `Unrendered Go template code in:\n  ${leftover.join("\n  ")}`,
  );
}

// Handle .tmpl file renaming
const tmplRenames = [
  ["app.yaml.tmpl", "app.yaml"],
  ["README.md.tmpl", "README.md"],
  [".env.tmpl", ".env"],
  [".env.example.tmpl", ".env.example"],
  ["databricks.yml.tmpl", "databricks.yml"],
  ["server/mcp-server.test.ts.tmpl", "server/mcp-server.test.ts"],
];

for (const [src, dst] of tmplRenames) {
  const srcPath = join(SCRATCH_DIR, src);
  const dstPath = join(SCRATCH_DIR, dst);
  if (existsSync(srcPath)) {
    writeFileSync(dstPath, readFileSync(srcPath, "utf-8"));
    rmSync(srcPath);
  }
}

// The server-only fixture has no workspace resources or local credentials.
writeFileSync(join(SCRATCH_DIR, ".env"), "");

// Rename _gitignore to .gitignore
const gitignoreSrc = join(SCRATCH_DIR, "_gitignore");
const gitignoreDst = join(SCRATCH_DIR, ".gitignore");
if (existsSync(gitignoreSrc)) {
  writeFileSync(gitignoreDst, readFileSync(gitignoreSrc, "utf-8"));
  rmSync(gitignoreSrc);
}

console.log(
  "✓ Rendered placeholders, stripped Go template conditionals, and renamed .tmpl files",
);
console.log(`\nTemplate scaffolded to ${SCRATCH_DIR}`);
if (values.run) {
  if (values["all-plugins"]) {
    await checkAllPluginsTemplate(
      SCRATCH_DIR,
      packageManager,
      values["local-sdk"],
    );
  } else {
    await runTemplateSmoke(SCRATCH_DIR, packageManager);
  }
} else if (packageManager === "pnpm") {
  console.log("Next step: pnpm install --frozen-lockfile in that directory");
} else if (packageManager === "npm") {
  console.log("Next step: npm install in that directory");
}
