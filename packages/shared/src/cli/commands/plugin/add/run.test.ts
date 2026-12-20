import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, test, vi } from "vitest";

import {
  createPluginAddCommand,
  requestsFromArgs,
  requestsFromPlan,
} from "./add";

// bundle validate would shell out to the Databricks CLI.
const validateBundle = vi.hoisted(() => vi.fn(() => true));
vi.mock("../../registry/config-writer", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../registry/config-writer")>()),
  validateBundle,
}));

const MANIFEST = path.resolve(
  __dirname,
  "../../../../../../../template/appkit.plugins.json",
);
const dirs: string[] = [];

const BUNDLE =
  "bundle:\n  name: app\nresources:\n  apps:\n    app:\n      name: app\n";
const DATABASE_FLAGS = Object.entries({
  project: "projects/p",
  branch: "projects/p/branches/b",
  database: "projects/p/branches/b/databases/db",
  host: "db.invalid",
  databaseName: "appdb",
  endpointPath: "projects/p/branches/b/endpoints/e",
}).flatMap(([key, value]) => ["--set", `database.postgres.${key}=${value}`]);

function makeApp({ bundle = true } = {}): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "plugin-add-run-"));
  dirs.push(dir);
  fs.copyFileSync(MANIFEST, path.join(dir, "appkit.plugins.json"));
  if (bundle) fs.writeFileSync(path.join(dir, "databricks.yml"), BUNDLE);
  fs.mkdirSync(path.join(dir, "server"));
  fs.writeFileSync(
    path.join(dir, "server", "server.ts"),
    `import { createApp, server } from "@databricks/appkit";\n\ncreateApp({ plugins: [server()] });\n`,
  );
  return dir;
}

afterEach(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
  dirs.length = 0;
  vi.restoreAllMocks();
  validateBundle.mockClear();
});

describe("requestsFromArgs", () => {
  test("gives each plugin its own --set pairs", () => {
    expect(
      requestsFromArgs(
        ["analytics", "genie"],
        ["analytics.sql-warehouse.id=wh", "genie.genie-space.id=s"],
        "obo",
      ),
    ).toEqual([
      {
        name: "analytics",
        set: ["analytics.sql-warehouse.id=wh"],
        authMode: "obo",
      },
      { name: "genie", set: ["genie.genie-space.id=s"], authMode: "obo" },
    ]);
  });

  test("rejects --set for a plugin the run doesn't add", () => {
    expect(() =>
      requestsFromArgs(["analytics"], ["genie.genie-space.id=s"], undefined),
    ).toThrow("doesn't add");
  });
});

describe("requestsFromPlan", () => {
  test("maps plan entries to prefixed --set pairs", () => {
    const dir = makeApp();
    const file = path.join(dir, "plan.json");
    fs.writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        plugins: [
          {
            name: "analytics",
            authMode: "sp",
            set: { "sql-warehouse.id": "wh" },
          },
        ],
      }),
    );
    expect(requestsFromPlan(file)).toEqual([
      {
        name: "analytics",
        authMode: "sp",
        set: ["analytics.sql-warehouse.id=wh"],
      },
    ]);
  });

  test("accepts set keys that already carry the plugin prefix", () => {
    const dir = makeApp();
    const file = path.join(dir, "plan.json");
    fs.writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        plugins: [
          { name: "analytics", set: { "analytics.sql-warehouse.id": "wh" } },
          { name: "files", set: { "files.path": "/Volumes/c/s/v" } },
        ],
      }),
    );
    expect(requestsFromPlan(file).map((r) => r.set)).toEqual([
      ["analytics.sql-warehouse.id=wh"],
      ["files.files.path=/Volumes/c/s/v"],
    ]);
  });

  test("rejects an unknown version or auth mode", () => {
    const dir = makeApp();
    const file = path.join(dir, "plan.json");
    fs.writeFileSync(
      file,
      JSON.stringify({
        version: 2,
        plugins: [{ name: "a", authMode: "both" }],
      }),
    );
    expect(() => requestsFromPlan(file)).toThrow(
      /invalid data plan.*version.*authMode/s,
    );
  });
});

test("adds several plugins writing each file once, and nothing on a rerun", async () => {
  const dir = makeApp();
  fs.mkdirSync(path.join(dir, ".appkit"));
  fs.writeFileSync(
    path.join(dir, ".appkit", "data-plan.json"),
    JSON.stringify({
      version: 1,
      plugins: [
        {
          name: "analytics",
          authMode: "obo",
          set: { "sql-warehouse.id": "wh-1" },
        },
        {
          name: "genie",
          set: { "genie-space.id": "space-1", "genie-space.name": "Sales" },
        },
      ],
    }),
  );
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const run = () =>
    createPluginAddCommand().parseAsync(
      ["--from-plan", ".appkit/data-plan.json", "--yes", "-C", dir],
      { from: "user" },
    );

  const writes = vi.spyOn(fs, "writeFileSync");
  await run();
  const written = writes.mock.calls.map((c) =>
    path.relative(dir, String(c[0])),
  );
  expect(written.sort()).toEqual([
    ".env",
    "app.yaml",
    "databricks.yml",
    "server/server.ts",
  ]);

  const server = fs.readFileSync(
    path.join(dir, "server", "server.ts"),
    "utf-8",
  );
  expect(server).toContain(
    `import { createApp, server, analytics, genie } from "@databricks/appkit";`,
  );
  expect(fs.readFileSync(path.join(dir, ".env"), "utf-8")).toContain(
    "DATABRICKS_WAREHOUSE_ID=wh-1",
  );
  const yml = fs.readFileSync(path.join(dir, "databricks.yml"), "utf-8");
  expect(yml).toContain("- sql");
  expect(yml).toContain("- genie");

  writes.mockClear();
  await run();
  expect(writes).not.toHaveBeenCalled();
});

test.each([[["agents", "serving"]], [["serving", "agents"]]])(
  "agents and serving work in either order (%j)",
  async (names) => {
    const dir = makeApp();
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await createPluginAddCommand().parseAsync(
      [
        ...names,
        "--set",
        "agents.agents-model-service.name=agent-model",
        "--set",
        "serving.serving-endpoint.name=serving-model",
        "--yes",
        "-C",
        dir,
      ],
      { from: "user" },
    );
    const server = fs.readFileSync(
      path.join(dir, "server", "server.ts"),
      "utf-8",
    );
    // agents' model_service has its own env var, so there's no clash to adapt to.
    expect(server).toContain("agents()");
    const env = fs.readFileSync(path.join(dir, ".env"), "utf-8");
    expect(env).toContain("DATABRICKS_SERVING_ENDPOINT_NAME=serving-model");
    expect(env).toContain("DATABRICKS_MODEL_SERVICE_NAME=agent-model");
  },
);

test("an app with no databricks.yml gets no bundle and no bundle validate", async () => {
  const dir = makeApp({ bundle: false });
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const writes = vi.spyOn(fs, "writeFileSync");
  await createPluginAddCommand().parseAsync(
    ["analytics", "--set", "analytics.sql-warehouse.id=wh", "--yes", "-C", dir],
    { from: "user" },
  );
  const written = writes.mock.calls.map((c) =>
    path.relative(dir, String(c[0])),
  );
  expect(written.sort()).toEqual([".env", "app.yaml", "server/server.ts"]);
  expect(fs.existsSync(path.join(dir, "databricks.yml"))).toBe(false);
  expect(validateBundle).not.toHaveBeenCalled();
  expect(fs.readFileSync(path.join(dir, "app.yaml"), "utf-8")).toContain(
    "DATABRICKS_WAREHOUSE_ID",
  );
  expect(log.mock.calls.flat().join("\n")).toContain("no databricks.yml");
});

test("plugins sharing a resource in one run write its entries once", async () => {
  const dir = makeApp();
  const file = path.join(dir, "appkit.plugins.json");
  const manifest = JSON.parse(fs.readFileSync(file, "utf-8"));
  manifest.plugins.reporting = {
    ...manifest.plugins.analytics,
    name: "reporting",
  };
  fs.writeFileSync(file, JSON.stringify(manifest));
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  await createPluginAddCommand().parseAsync(
    [
      "analytics",
      "reporting",
      "--set",
      "analytics.sql-warehouse.id=wh",
      "--set",
      "reporting.sql-warehouse.id=wh",
      "--yes",
      "-C",
      dir,
    ],
    { from: "user" },
  );
  const appYaml = fs.readFileSync(path.join(dir, "app.yaml"), "utf-8");
  expect(appYaml.match(/DATABRICKS_WAREHOUSE_ID/g)).toHaveLength(1);
  const yml = fs.readFileSync(path.join(dir, "databricks.yml"), "utf-8");
  expect(yml.match(/- name: sql-warehouse/g)).toHaveLength(1);
});

test("rejects both Postgres plugins before resolving resources or writing files", async () => {
  const dir = makeApp();
  const server = path.join(dir, "server/server.ts");
  const before = fs.readFileSync(server, "utf8");
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(process, "exit").mockImplementation(() => {
    throw new Error("exit");
  });
  await expect(
    createPluginAddCommand().parseAsync(
      ["database", "lakebase", "--yes", "-C", dir],
      { from: "user" },
    ),
  ).rejects.toThrow("exit");
  expect(error).toHaveBeenCalledWith(
    expect.stringContaining("database and lakebase"),
  );
  expect(fs.readFileSync(server, "utf8")).toBe(before);
});

test.each([false, true])(
  "database supplies a loadable schema without overwriting an existing one (%s)",
  async (existing) => {
    const dir = makeApp();
    const schemaFile = path.join(dir, "config/database/schema.ts");
    const original =
      '// Application-owned schema.\nimport { defineSchema } from "@databricks/appkit";\nexport const schema = defineSchema(() => ({}));\n';
    if (existing) {
      fs.mkdirSync(path.dirname(schemaFile), { recursive: true });
      fs.writeFileSync(schemaFile, original);
    }
    // Load the generated module with the real builder and startup schema loader,
    // without requiring a package build for this unit suite.
    const sdk = path.join(dir, "node_modules/@databricks/appkit");
    fs.mkdirSync(sdk, { recursive: true });
    fs.writeFileSync(
      path.join(sdk, "package.json"),
      JSON.stringify({ type: "module", exports: "./index.ts" }),
    );
    fs.writeFileSync(
      path.join(sdk, "index.ts"),
      `export { defineSchema } from ${JSON.stringify(path.resolve(__dirname, "../../../../../../appkit/src/database/schema-builder/define-schema.ts"))};\n`,
    );
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const run = () =>
      createPluginAddCommand().parseAsync(
        ["database", "--yes", "-C", dir, ...DATABASE_FLAGS],
        { from: "user" },
      );

    await run();
    const source = fs.readFileSync(schemaFile, "utf8");
    if (existing) expect(source).toBe(original);
    expect(
      fs.readFileSync(path.join(dir, "server/server.ts"), "utf8"),
    ).toContain("database()");
    const { loadDefaultDatabaseSchema } = await import(
      path.resolve(
        __dirname,
        "../../../../../../appkit/src/plugins/database/load-schema.ts",
      )
    );
    await expect(loadDefaultDatabaseSchema(dir)).resolves.toMatchObject({
      $tables: {},
    });
    const writes = vi.spyOn(fs, "writeFileSync");
    await run();
    expect(writes).not.toHaveBeenCalled();
    expect(fs.readFileSync(schemaFile, "utf8")).toBe(source);
  },
);

test("a conflicting database addition creates no schema or other files", async () => {
  const dir = makeApp();
  const server = path.join(dir, "server/server.ts");
  const source = "createApp({ plugins: [server(), lakebase()] });\n";
  fs.writeFileSync(server, source);
  const before = fs.readdirSync(dir, { recursive: true }).sort();
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(process, "exit").mockImplementation(() => {
    throw new Error("exit");
  });
  await expect(
    createPluginAddCommand().parseAsync(
      ["database", "--yes", "-C", dir, ...DATABASE_FLAGS],
      { from: "user" },
    ),
  ).rejects.toThrow("exit");
  expect(fs.readFileSync(server, "utf8")).toBe(source);
  expect(fs.readdirSync(dir, { recursive: true }).sort()).toEqual(before);
});

test("--from-plan with prefixed set keys adds the plugin", async () => {
  const dir = makeApp();
  fs.mkdirSync(path.join(dir, ".appkit"));
  fs.writeFileSync(
    path.join(dir, ".appkit", "data-plan.json"),
    JSON.stringify({
      version: 1,
      plugins: [
        { name: "analytics", set: { "analytics.sql-warehouse.id": "wh-9" } },
      ],
    }),
  );
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  await createPluginAddCommand().parseAsync(
    ["--from-plan", ".appkit/data-plan.json", "--yes", "-C", dir],
    { from: "user" },
  );
  expect(fs.readFileSync(path.join(dir, ".env"), "utf-8")).toContain(
    "DATABRICKS_WAREHOUSE_ID=wh-9",
  );
});
