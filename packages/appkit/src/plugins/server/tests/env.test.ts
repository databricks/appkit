import { execFile } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { afterEach, expect, test } from "vitest";

import { loadDatabaseEnv } from "../../../database/local-env";

const roots: string[] = [];
const server = fileURLToPath(new URL("../index.ts", import.meta.url));
const tsx = createRequire(import.meta.url).resolve("tsx");
const sessionEndpoint =
  "projects/p/branches/session-a1b2c3-abc123/endpoints/primary";
const devEndpoint = "projects/p/branches/dev-alice-a1b2c3/endpoints/primary";
const productionEndpoint = "projects/p/branches/production/endpoints/primary";
const inherited = {
  LAKEBASE_PROJECT: "projects/production",
  LAKEBASE_ENDPOINT: productionEndpoint,
  PGHOST: "production.example.com",
  PGDATABASE: "production_db",
  PGUSER: "app-sp",
  PGPORT: "5432",
  PGSSLMODE: "require",
  APPKIT_DB_SESSION: "inherited",
  DATABRICKS_CONFIG_PROFILE: "shell-profile",
  DATABRICKS_HOST: "https://shell-workspace.example.com",
  DATABRICKS_TOKEN: "shell-token",
  DATABRICKS_CLIENT_ID: "shell-client",
  DATABRICKS_CLIENT_SECRET: "shell-secret",
  DATABRICKS_APP_PORT: "8000",
  APPKIT_DEV_OBO: "false",
};
const localTarget = {
  LAKEBASE_PROJECT: "projects/p",
  PGHOST: "session.example.com",
  PGDATABASE: "session_db",
  PGUSER: "developer@example.com",
  PGPORT: "5433",
  PGSSLMODE: "prefer",
  APPKIT_DB_SESSION: "abc123",
};

afterEach(() => {
  for (const root of roots.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

const exec = promisify(execFile);

async function loadTarget(
  mode: string,
  endpoint: string | undefined,
  {
    cli = false,
    host = localTarget.PGHOST,
    builder = false,
    database = false,
    omit = [] as string[],
  } = {},
) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "appkit-server-env-"));
  roots.push(root);
  const local = {
    ...localTarget,
    PGHOST: host,
    ...(endpoint === undefined ? {} : { LAKEBASE_ENDPOINT: endpoint }),
    DATABRICKS_CONFIG_PROFILE: "file-profile",
    DATABRICKS_HOST: "https://file-workspace.example.com",
    DATABRICKS_TOKEN: "file-token",
    DATABRICKS_CLIENT_ID: "file-client",
    DATABRICKS_CLIENT_SECRET: "file-secret",
    DATABRICKS_APP_PORT: "9000",
    APPKIT_DEV_OBO: "true",
    FILE_ONLY_SETTING: "from-file",
  };
  fs.writeFileSync(
    path.join(root, ".env"),
    Object.entries(local)
      .map(([key, value]) => `${key}=${value}`)
      .join("\n"),
  );
  const keys = [
    ...Object.keys(inherited),
    "FILE_ONLY_SETTING",
    "APPKIT_DB_MIGRATE_ON_START",
  ];
  const plugin = fileURLToPath(
    new URL("../../database/index.ts", import.meta.url),
  );
  const register = database
    ? `const {database} = await import(${JSON.stringify(plugin)}); database();`
    : "";
  const { stdout: output } = await exec(
    process.execPath,
    [
      "--conditions=development",
      ...(builder && !cli && !omit.length ? ["--env-file-if-exists=.env"] : []),
      "--import",
      tsx,
      "--input-type=module",
      "-e",
      cli
        ? `const {createDbContext} = await import(${JSON.stringify(fileURLToPath(new URL("../../../database/tooling/context.ts", import.meta.url)))}); const {env} = createDbContext(); console.log(JSON.stringify(Object.fromEntries(${JSON.stringify(keys)}.map(key => [key, env[key]]))));`
        : `await import(${JSON.stringify(server)}); ${register} console.log(JSON.stringify(Object.fromEntries(${JSON.stringify(keys)}.map(key => [key, process.env[key]]))));`,
    ],
    {
      cwd: root,
      env: {
        ...process.env,
        ...inherited,
        NODE_ENV: mode,
        ...(builder && {
          DATABRICKS_APP_NAME: "todo",
          DATABRICKS_APPS_AGENTIC_MODE: "true",
          DATABRICKS_CLIENT_ID: inherited.PGUSER,
          DATABRICKS_CONFIG_PROFILE: cli ? "user" : undefined,
          APPKIT_DB_MIGRATE_ON_START: "true",
        }),
        ...Object.fromEntries(omit.map((key) => [key, undefined])),
      },
      encoding: "utf-8",
    },
  );
  return JSON.parse(output.trim().split("\n").at(-1) ?? "");
}

test("Builder preview and CLI share the session target, not the login", async () => {
  const expected = {
    LAKEBASE_ENDPOINT: sessionEndpoint,
    PGHOST: localTarget.PGHOST,
    PGDATABASE: localTarget.PGDATABASE,
  };
  const preview = await loadTarget("development", sessionEndpoint, {
    builder: true,
    database: true,
  });
  expect(preview).toMatchObject({
    ...expected,
    PGUSER: inherited.PGUSER,
    APPKIT_DB_MIGRATE_ON_START: "false",
  });
  expect(preview).not.toHaveProperty("DATABRICKS_CONFIG_PROFILE");
  expect(
    await loadTarget("development", sessionEndpoint, {
      builder: true,
      cli: true,
    }),
  ).toMatchObject({
    ...expected,
    PGUSER: localTarget.PGUSER,
    DATABRICKS_CONFIG_PROFILE: "user",
  });
  expect(
    await loadTarget("production", sessionEndpoint, {
      builder: true,
      database: true,
    }),
  ).toMatchObject({
    LAKEBASE_ENDPOINT: productionEndpoint,
    PGHOST: inherited.PGHOST,
    PGUSER: inherited.PGUSER,
    APPKIT_DB_MIGRATE_ON_START: "true",
  });
});

test("Builder preview rejects a working host outside the attached domain", async () => {
  await expect(
    loadTarget("development", sessionEndpoint, {
      builder: true,
      database: true,
      host: "session.example.com.other.test",
    }),
  ).rejects.toMatchObject({
    stderr: expect.stringContaining("attached database's domain"),
  });
});

// In-process: importing the server also runs dotenv.config(), which would fill a missing
// PGHOST or DATABRICKS_CLIENT_ID from .env before loadDatabaseEnv could see the gap.
test.each([
  ["PGHOST", "attached database host"],
  ["DATABRICKS_CLIENT_ID", "app service principal"],
])("Builder preview without %s is rejected", (key, message) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "appkit-server-env-"));
  roots.push(root);
  fs.writeFileSync(
    path.join(root, ".env"),
    Object.entries({
      ...localTarget,
      LAKEBASE_ENDPOINT: sessionEndpoint,
      PGSSLMODE: "require",
    })
      .map(([name, value]) => `${name}=${value}`)
      .join("\n"),
  );
  const env: NodeJS.ProcessEnv = {
    NODE_ENV: "development",
    DATABRICKS_APP_NAME: "todo",
    DATABRICKS_APPS_AGENTIC_MODE: "true",
    DATABRICKS_CLIENT_ID: "app-sp",
    PGHOST: "attached.example.com",
  };
  delete env[key];
  expect(() => loadDatabaseEnv(root, env, true, "server")).toThrow(message);
});

test("Local development with only the agentic flag keeps the developer login", async () => {
  expect(
    await loadTarget("development", sessionEndpoint, {
      builder: true,
      omit: ["DATABRICKS_APP_NAME"],
    }),
  ).toMatchObject({
    PGUSER: localTarget.PGUSER,
    APPKIT_DB_MIGRATE_ON_START: "true",
  });
});

test.each([undefined, productionEndpoint])(
  "Builder database() refuses to use the deployment target: %s",
  async (endpoint) => {
    await expect(
      loadTarget("development", endpoint, { builder: true, database: true }),
    ).rejects.toMatchObject({
      stderr: expect.stringContaining("appkit db init --session"),
    });
    expect(
      await loadTarget("development", endpoint, { builder: true }),
    ).toMatchObject({ PGHOST: inherited.PGHOST });
  },
);

test.each([sessionEndpoint, devEndpoint])(
  "development overrides only the database target for %s",
  async (endpoint) => {
    const expected = {
      ...inherited,
      ...localTarget,
      LAKEBASE_ENDPOINT: endpoint,
      PGSSLMODE: "require",
      FILE_ONLY_SETTING: "from-file",
    };
    expect(await loadTarget("development", endpoint)).toEqual(expected);
    expect(
      await loadTarget("development", endpoint, { cli: true }),
    ).toMatchObject(expected);
  },
);

test.each([false, true])(
  "refuses a working target without its own host (CLI: %s)",
  async (cli) => {
    await expect(
      loadTarget("development", devEndpoint, { cli, host: "" }),
    ).rejects.toMatchObject({
      stderr: expect.stringContaining(
        "Incomplete working database target in .env: set PGHOST",
      ),
    });
  },
);

test.each([
  ["production", sessionEndpoint],
  ["test", sessionEndpoint],
  ["development", productionEndpoint],
  ["development", "projects/p/branches/protected/endpoints/primary"],
  ["development", "projects/p/branches/session/endpoints/primary"],
  ["development", "projects/p/branches/session-a1b2c3-abc123"],
  ["development", undefined],
])("%s preserves inherited values for endpoint %s", async (mode, endpoint) => {
  expect(await loadTarget(mode, endpoint)).toEqual({
    ...inherited,
    FILE_ONLY_SETTING: "from-file",
  });
});
