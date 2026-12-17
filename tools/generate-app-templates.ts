#!/usr/bin/env tsx

/**
 * Generates static app template variants using `databricks apps init` with the local template.
 * Each entry in APP_TEMPLATES produces one output app in the output directory.
 *
 * Output directory: ../app-templates (relative to repo root) by default.
 * Override with the APP_TEMPLATES_OUTPUT_DIR environment variable.
 *
 * The Databricks CLI binary defaults to "databricks".
 * Override with the DATABRICKS_CLI environment variable (e.g. DATABRICKS_CLI=dbx).
 *
 * Usage:
 *   tsx tools/generate-app-templates.ts
 *   APP_TEMPLATES_OUTPUT_DIR=/tmp/my-apps tsx tools/generate-app-templates.ts
 *   DATABRICKS_CLI=dbx tsx tools/generate-app-templates.ts
 */

import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { preservePackageManagerArtifacts } from "./template-artifacts";

const ROOT = resolve(import.meta.dirname, "..");

const OUTPUT_DIR = process.env.APP_TEMPLATES_OUTPUT_DIR
  ? resolve(process.env.APP_TEMPLATES_OUTPUT_DIR)
  : resolve(ROOT, "../app-templates");

const TEMPLATE_PATH = join(ROOT, "template");

const DATABRICKS_CLI = process.env.DATABRICKS_CLI ?? "databricks";

const APPKIT_SECTION_START = "<!-- appkit-start -->";
const APPKIT_SECTION_END = "<!-- appkit-end -->";

interface AppTemplate {
  /** Output directory name and --name passed to databricks apps init */
  name: string;
  /** Plugin features to enable (--features) */
  features: string[];
  /** Resource values as plugin.resourceKey.field → value (each becomes a --set flag) */
  set?: Record<string, string>;
  /** App description — passed to --description and used in the README table */
  description: string;
}

const FEATURE_DEPENDENCIES: Record<string, string> = {
  analytics: "SQL warehouse",
  files: "Volume",
  genie: "Genie Space",
  lakebase: "Database",
  serving: "Serving Endpoint",
};

const APP_TEMPLATES: AppTemplate[] = [
  {
    name: "appkit-all-in-one",
    features: ["analytics", "files", "genie", "lakebase", "serving"],
    set: {
      "analytics.sql-warehouse.id": "placeholder",
      "files.files.path": "placeholder",
      "genie.genie-space.id": "placeholder",
      "genie.genie-space.name": "placeholder",
      "lakebase.postgres.branch": "placeholder",
      "lakebase.postgres.database": "placeholder",
      "serving.serving-endpoint.name": "placeholder",
    },
    description:
      "Full-stack Node.js app with SQL analytics dashboards, file browser, Genie AI conversations, Lakebase Autoscaling (Postgres) CRUD, and Model Serving",
  },
  {
    name: "appkit-analytics",
    features: ["analytics"],
    set: {
      "analytics.sql-warehouse.id": "placeholder",
    },
    description: "Node.js app with SQL analytics dashboards and charts",
  },
  {
    name: "appkit-genie",
    features: ["genie"],
    set: {
      "genie.genie-space.id": "placeholder",
      "genie.genie-space.name": "placeholder",
    },
    description:
      "Node.js app with AI/BI Genie for natural language data queries",
  },
  {
    name: "appkit-mcp-server",
    features: ["mcp"],
    description:
      "Node.js app serving its tools as an MCP server on /mcp, for Unity Gateway and MCP clients",
  },
  {
    name: "appkit-files",
    features: ["files"],
    set: {
      "files.files.path": "placeholder",
    },
    description: "Node.js app with file browser for Databricks Volumes",
  },
  {
    name: "appkit-serving",
    features: ["serving"],
    set: {
      "serving.serving-endpoint.name": "placeholder",
    },
    description:
      "Node.js app with Databricks Model Serving endpoint integration",
  },
  {
    name: "appkit-lakebase",
    features: ["lakebase"],
    set: {
      "lakebase.postgres.branch": "placeholder",
      "lakebase.postgres.database": "placeholder",
    },
    description:
      "Node.js app with Lakebase Autoscaling (Postgres) CRUD operations",
  },
  {
    name: "ui-only",
    features: ["design"],
    description:
      "Empty UI-only app (server + dev-only design pages) for quick PoCs",
  },
];

function run(cmd: string, args: string[], opts?: { cwd?: string }): number {
  const result = spawnSync(cmd, args, { stdio: "inherit", cwd: opts?.cwd });
  return result.status ?? 1;
}

function generateTemplates(): void {
  console.log(`Output directory: ${OUTPUT_DIR}\n`);
  mkdirSync(OUTPUT_DIR, { recursive: true });

  for (const app of APP_TEMPLATES) {
    const appDir = join(OUTPUT_DIR, app.name);

    console.log(`\n── Generating ${app.name} ──`);

    // Remove existing output so databricks apps init doesn't complain the dir exists
    rmSync(appDir, { recursive: true, force: true });

    const args = [
      "apps",
      "init",
      "--template",
      TEMPLATE_PATH,
      "--name",
      app.name,
      "--features",
      app.features.join(","),
      "--output-dir",
      OUTPUT_DIR,
    ];

    args.push("--description", app.description);

    for (const [key, value] of Object.entries(app.set ?? {})) {
      args.push("--set", `${key}=${value}`);
    }

    const status = run(DATABRICKS_CLI, args);
    if (status !== 0) {
      console.error(`\nFailed to generate ${app.name} (exit code ${status})`);
      process.exit(status);
    }

    postProcess(appDir, app);
  }

  updateReadme();

  console.log(
    `\n✓ Generated ${APP_TEMPLATES.length} app templates in ${OUTPUT_DIR}`,
  );
}

/**
 * Post-processes a generated template to clean it up for publishing:
 * - Deletes .env (contains resolved credentials from the generator's CLI profile)
 * - Syncs appkit.plugins.json via `appkit plugin sync --write`
 * - Replaces the resolved workspace host URL in databricks.yml with a placeholder
 */
export function postProcess(appDir: string, app: AppTemplate): void {
  console.log(`  Post-processing ${app.name}...`);

  preservePackageManagerArtifacts(TEMPLATE_PATH, appDir);

  // 1. Delete .env (contains resolved credentials from the generator's CLI profile)
  //    and write .env.tmpl with a header comment so that `databricks apps init`
  //    can render it for end users when they scaffold from the published template.
  rmSync(join(appDir, ".env"), { force: true });

  const envTmplHeader = [
    "# This file is a Go template processed by `databricks apps init --template <path>`.",
    "# Template variables are substituted and the result is written as .env.",
    "",
  ].join("\n");
  const envTmplBody = readFileSync(join(TEMPLATE_PATH, ".env.tmpl"), "utf-8");
  writeFileSync(join(appDir, ".env.tmpl"), envTmplHeader + envTmplBody);

  // 2. Copy databricks.yml.tmpl from the source template so that
  //    `databricks apps init --template <pre-rendered>` can render it
  //    with the user's project name, workspace host, and --set values.
  //    The static databricks.yml remains as a readable reference;
  //    copyTemplate()'s lexical walk order ensures the .tmpl version
  //    overwrites it in the output.
  const databricksYmlTmpl = readFileSync(
    join(TEMPLATE_PATH, "databricks.yml.tmpl"),
    "utf-8",
  );
  writeFileSync(join(appDir, "databricks.yml.tmpl"), databricksYmlTmpl);

  // The rendered mcp-server.ts keeps THIS scaffold's name and description, so
  // also ship the source template's file as .tmpl: on a second
  // `apps init --template <variant>`, the CLI's lexical walk lets the .tmpl
  // overwrite the rendered file with the new project's values. The wrapper is
  // stripped so the file always renders, matching the static server.ts, which
  // already registers mcp — a later `appkit plugin sync --write` in a
  // scaffolded variant drops the requiredByTemplate flag below, so the re-init
  // may not select mcp, and a wrapped .tmpl would render empty and be dropped,
  // leaving the stale rendered file in place.
  if (existsSync(join(appDir, "server/mcp-server.ts"))) {
    const source = readFileSync(
      join(TEMPLATE_PATH, "server/mcp-server.ts"),
      "utf-8",
    );
    const start = /^{{-?\s*if\s+\.plugins\.mcp\s*-?}}\r?\n?/;
    const end = /\r?\n?{{-?\s*end\s*-?}}\s*$/;
    if (!start.test(source) || !end.test(source)) {
      throw new Error(
        "template/server/mcp-server.ts must be wrapped in `{{if .plugins.mcp -}}…{{- end}}` so postProcess can strip the wrapper for the variant's .tmpl copy",
      );
    }
    const body = source.replace(start, "").replace(end, "\n");
    writeFileSync(join(appDir, "server/mcp-server.ts.tmpl"), body);
  }

  // 3. Sync appkit.plugins.json based on server imports (discovers available plugins
  //    and marks the ones used in the plugins array as required).
  const syncStatus = run(
    "node",
    [join(ROOT, "packages/shared/bin/appkit.js"), "plugin", "sync", "--write"],
    { cwd: appDir },
  );
  if (syncStatus !== 0) {
    console.error(`  Failed to sync plugins for ${app.name}`);
    process.exit(syncStatus);
  }

  // 3b. The installed SDK's manifest may still hide mcp until a release ships
  // it un-hidden, so the sync above can drop the entry entirely. A second
  // `apps init --template <variant>` selects what requiredByTemplate marks
  // (server has it), so restore mcp from the source template if needed and
  // mark it for the MCP variants.
  if (app.features.includes("mcp")) {
    const pluginsPath = join(appDir, "appkit.plugins.json");
    const plugins = JSON.parse(readFileSync(pluginsPath, "utf-8")) as {
      plugins: Record<string, Record<string, unknown>>;
    };
    const templatePlugins = JSON.parse(
      readFileSync(join(TEMPLATE_PATH, "appkit.plugins.json"), "utf-8"),
    ) as { plugins: Record<string, Record<string, unknown>> };
    const entry = plugins.plugins.mcp ?? templatePlugins.plugins.mcp;
    if (!entry) {
      throw new Error(
        "No mcp entry in the variant's or the source template's appkit.plugins.json",
      );
    }
    plugins.plugins.mcp = { ...entry, requiredByTemplate: true };
    writeFileSync(pluginsPath, `${JSON.stringify(plugins, null, 2)}\n`);
  }

  // 4. Replace the resolved workspace host URL with a placeholder.
  const databricksYmlPath = join(appDir, "databricks.yml");
  const yml = readFileSync(databricksYmlPath, "utf-8");
  const fixedYml = yml.replace(
    /host:\s+https:\/\/\S+/g,
    "host: https://your-workspace.cloud.databricks.com",
  );
  writeFileSync(databricksYmlPath, fixedYml);
}

/**
 * Updates the AppKit section in the output directory's README.md.
 * The section is delimited by HTML comment markers for idempotent replacement.
 * If the markers don't exist yet, the section is appended at the end.
 */
function updateReadme(): void {
  const readmePath = join(OUTPUT_DIR, "README.md");
  if (!existsSync(readmePath)) {
    console.log("  Skipping README update (file not found)");
    return;
  }

  console.log("\nUpdating AppKit section in README.md...");

  const rows = APP_TEMPLATES.map((app) => {
    const deps = app.features
      .map((f) => FEATURE_DEPENDENCIES[f])
      .filter(Boolean)
      .join(", ");
    return `| \`${app.name}\` | ${app.description} | ${deps || "None"} |`;
  });

  const section = [
    APPKIT_SECTION_START,
    "",
    "| Template | Description | Dependencies |",
    "|----------|-------------|--------------|",
    ...rows,
    "",
    APPKIT_SECTION_END,
  ].join("\n");

  const readme = readFileSync(readmePath, "utf-8");
  const startIdx = readme.indexOf(APPKIT_SECTION_START);
  const endIdx = readme.indexOf(APPKIT_SECTION_END);

  let updated: string;
  if (startIdx !== -1 && endIdx !== -1) {
    updated =
      readme.slice(0, startIdx) +
      section +
      readme.slice(endIdx + APPKIT_SECTION_END.length);
  } else {
    updated = `${readme.trimEnd()}\n\n### AppKit\n\n${section}\n`;
  }

  writeFileSync(readmePath, updated);
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  generateTemplates();
}
