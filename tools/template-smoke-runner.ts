import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import {
  cpSync,
  existsSync,
  globSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { json } from "node:stream/consumers";
import { setTimeout as delay } from "node:timers/promises";

import { parse } from "yaml";

import { parseAnalyticsSseMessage } from "../packages/appkit-ui/src/react/hooks/analytics-sse";
import { NEUTRAL_DATABASE_TYPES } from "../packages/appkit/src/type-generator/database/generate";
import { generateMetricTypeDeclarations } from "../packages/appkit/src/type-generator/mv-registry/render-types";
import { convertToQueryType } from "../packages/appkit/src/type-generator/query-registry";
import { generateQueryTypeDeclarations } from "../packages/appkit/src/type-generator/render-query-types";
import type { DatabricksStatementExecutionResponse } from "../packages/appkit/src/type-generator/types";
import {
  checkTemplateLint,
  lintApp,
  ownGitRoot,
  ruleOf,
} from "./template-lint-fixtures";

export type PackageManager = "npm" | "pnpm";

/** Test fixture shaping; end-user package-manager selection belongs to the CLI. */
export function selectSmokePackageManager(
  appDir: string,
  pm: PackageManager,
): void {
  if (pm === "pnpm") {
    rmSync(join(appDir, "package-lock.json"), { force: true });
    return;
  }
  for (const file of ["pnpm-lock.yaml", "pnpm-workspace.yaml", ".npmrc"]) {
    rmSync(join(appDir, file), { force: true });
  }
  const packagePath = join(appDir, "package.json");
  const pkg = JSON.parse(readFileSync(packagePath, "utf-8"));
  pkg.packageManager = `npm@${execFileSync("npm", ["--version"], { encoding: "utf-8" }).trim()}`;
  for (const [name, script] of Object.entries<string>(pkg.scripts)) {
    pkg.scripts[name] = script
      .split(" && ")
      .map((command) => command.replace(/^pnpm run /, "npm run "))
      .join(" && ");
  }
  writeFileSync(packagePath, `${JSON.stringify(pkg, null, 2)}\n`);
}

const nativeCheck = `
const assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const napiRequire = createRequire(require.resolve('@ast-grep/napi'));
if (process.platform === 'linux' && process.arch === 'x64') {
  napiRequire('@ast-grep/napi-linux-x64-gnu');
}
const { Lang, parse } = require('@ast-grep/napi');
assert.equal(parse(Lang.JavaScript, 'const value = 1;').root().kind(), 'program');
console.log('Native parser loaded and exercised');
`;

async function freePort(): Promise<number> {
  const socket = createServer();
  await new Promise<void>((resolve, reject) => {
    socket.once("error", reject);
    socket.listen(0, "127.0.0.1", resolve);
  });
  const address = socket.address();
  assert(address && typeof address === "object");
  await new Promise<void>((resolve, reject) =>
    socket.close((error) => (error ? reject(error) : resolve())),
  );
  return address.port;
}

interface InstalledApp {
  env: NodeJS.ProcessEnv;
  run: (command: string, args: string[]) => void;
  /** Workspace API calls the app made that the fake workspace doesn't answer. */
  unexpectedRequests: string[];
  statements: unknown[];
}

/** Installs the scaffold with `pm` against a fake workspace, then hands it to `use`. */
async function withInstalledApp(
  appDir: string,
  pm: PackageManager,
  use: (app: InstalledApp) => Promise<void>,
  localSdk = false,
): Promise<void> {
  const guardDir = mkdtempSync(join(tmpdir(), "appkit-smoke-pm-"));
  const unexpectedRequests: string[] = [];
  const statements: unknown[] = [];
  const workspace = createHttpServer(async (request, response) => {
    if (
      request.method === "GET" &&
      request.url === "/api/2.0/preview/scim/v2/Me"
    ) {
      response.setHeader("Content-Type", "application/json");
      response.end(
        JSON.stringify({
          id: "smoke-test",
          userName: "smoke@example.invalid",
          active: true,
        }),
      );
    } else if (
      request.method === "GET" &&
      localSdk &&
      request.url?.startsWith("/api/2.0/sql/warehouses?")
    ) {
      response
        .writeHead(200, { "Content-Type": "application/json" })
        .end(
          JSON.stringify({ warehouses: [{ id: "smoke", state: "RUNNING" }] }),
        );
    } else if (
      request.method === "GET" &&
      localSdk &&
      request.url === "/api/2.0/sql/warehouses/smoke"
    ) {
      response
        .writeHead(200, { "Content-Type": "application/json" })
        .end(JSON.stringify({ id: "smoke", state: "RUNNING" }));
    } else if (
      request.method === "POST" &&
      localSdk &&
      request.url === "/api/2.0/sql/statements"
    ) {
      try {
        statements.push(await json(request));
      } catch {
        unexpectedRequests.push("Invalid SQL statement request body");
        response.writeHead(400).end();
        return;
      }
      response.writeHead(200, { "Content-Type": "application/json" }).end(
        JSON.stringify({
          statement_id: "smoke-query",
          status: { state: "SUCCEEDED" },
          manifest: {
            format: "JSON_ARRAY",
            schema: {
              column_count: 1,
              columns: [
                { name: "destination", type_name: "STRING", position: 0 },
              ],
            },
            total_row_count: 1,
            total_chunk_count: 1,
          },
          result: {
            chunk_index: 0,
            row_offset: 0,
            row_count: 1,
            data_array: [["Tokyo"]],
          },
        }),
      );
    } else {
      unexpectedRequests.push(`${request.method} ${request.url}`);
      response.writeHead(500).end("Unexpected workspace request");
    }
  });
  await new Promise<void>((resolve, reject) => {
    workspace.once("error", reject);
    workspace.listen(0, "127.0.0.1", resolve);
  });
  const workspaceAddress = workspace.address();
  assert(workspaceAddress && typeof workspaceAddress === "object");
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^(DATABRICKS_|OTEL_|MLFLOW_)/.test(key)) delete env[key];
  }
  Object.assign(env, {
    CI: "true",
    DO_NOT_TRACK: "1",
    OTEL_SDK_DISABLED: "true",
    DATABRICKS_HOST: `http://127.0.0.1:${workspaceAddress.port}`,
    DATABRICKS_TOKEN: "smoke-test",
    DATABRICKS_WORKSPACE_ID: "smoke-test",
    FLASK_RUN_HOST: "127.0.0.1",
  });
  if (pm === "npm") {
    writeFileSync(
      join(guardDir, "pnpm"),
      "#!/bin/sh\necho 'npm smoke test must not invoke pnpm' >&2\nexit 1\n",
      { mode: 0o755 },
    );
    env.PATH = `${guardDir}${delimiter}${env.PATH ?? ""}`;
  }
  const run = (command: string, args: string[]) =>
    execFileSync(command, args, {
      cwd: appDir,
      env,
      stdio: "inherit",
      timeout: 180_000,
    });

  try {
    if (pm === "npm") {
      const lockPath = join(appDir, "package-lock.json");
      const committedLock = readFileSync(lockPath);
      run("npm", ["install", "--no-audit", "--no-fund"]);
      run(process.execPath, ["--input-type=commonjs", "-e", nativeCheck]);
      // npm install may repair the lock. Check the original lock used by apps init, too.
      writeFileSync(lockPath, committedLock);
      run("npm", ["ci", "--no-audit", "--no-fund"]);
    } else {
      // Fresh store: pnpm 11 drops bundledDependencies (appkit's patched SDKs) on store reuse.
      run("pnpm", [
        "install",
        localSdk ? "--no-frozen-lockfile" : "--frozen-lockfile",
        "--store-dir",
        join(guardDir, "pnpm-store"),
      ]);
      const host: Record<string, string> = {
        os: process.platform,
        cpu: process.arch,
      };
      if (process.platform === "linux") {
        const report = process.report.getReport() as {
          header: { glibcVersionRuntime?: string };
        };
        host.libc = report.header.glibcVersionRuntime ? "glibc" : "musl";
      }
      for (const manifest of globSync(
        "node_modules/.pnpm/*/node_modules/{*,@*/*}/package.json",
        { cwd: appDir },
      )) {
        const pkg = JSON.parse(readFileSync(join(appDir, manifest), "utf-8"));
        if (!pkg.cpu) continue;
        for (const [field, current] of Object.entries(host)) {
          const supported: string[] | undefined = pkg[field];
          if (!supported) continue;
          assert(
            !supported.includes(`!${current}`) &&
              (supported.includes(current) ||
                supported.includes("any") ||
                supported.every((value) => value.startsWith("!"))),
            `Installed incompatible ${field} binary: ${pkg.name}`,
          );
        }
      }
    }
    run(process.execPath, ["--input-type=commonjs", "-e", nativeCheck]);
    await use({ env, run, unexpectedRequests, statements });
  } finally {
    workspace.closeAllConnections();
    await new Promise<void>((resolve, reject) =>
      workspace.close((error) => (error ? reject(error) : resolve())),
    );
    rmSync(guardDir, { recursive: true, force: true });
  }
}

/** Installs the scaffold, then builds, lints and serves it. */
export function runTemplateSmoke(
  appDir: string,
  pm: PackageManager,
): Promise<void> {
  return withInstalledApp(
    appDir,
    pm,
    async ({ env, run, unexpectedRequests }) => {
      checkTemplateLint(appDir, env);
      run(pm, ["run", "build"]);
      // The build ran typegen. Add the declarations it writes for an app with no database schema
      // or metric views (empty registry interfaces), then lint the app as a user would get it.
      const typesDir = join(appDir, "shared/appkit-types");
      mkdirSync(typesDir, { recursive: true });
      for (const [file, content] of [
        ["database.d.ts", NEUTRAL_DATABASE_TYPES],
        ["metric-views.d.ts", generateMetricTypeDeclarations([])],
      ]) {
        if (!existsSync(join(typesDir, file)))
          writeFileSync(join(typesDir, file), content);
      }
      run(pm, ["run", "lint"]);
      const html = readFileSync(
        join(appDir, "client/dist/index.html"),
        "utf-8",
      );
      assert(readFileSync(join(appDir, "dist/server.js"), "utf-8").length > 0);
      const manifest = parse(readFileSync(join(appDir, "app.yaml"), "utf-8"));
      assert.deepEqual(manifest.command, [pm, "run", "start"]);
      const port = await freePort();
      env.DATABRICKS_APP_PORT = String(port);
      const child = spawn(manifest.command[0], manifest.command.slice(1), {
        cwd: appDir,
        env,
        stdio: "inherit",
        detached: true,
      });
      let startError: Error | undefined;
      child.once("error", (error) => {
        startError = error;
      });
      try {
        const deadline = Date.now() + 30_000;
        let ready = false;
        while (Date.now() < deadline) {
          if (startError) throw startError;
          assert(
            child.exitCode === null && child.signalCode === null,
            "App exited before becoming ready",
          );
          try {
            const response = await fetch(`http://127.0.0.1:${port}/health`, {
              signal: AbortSignal.timeout(1000),
            });
            if (response.ok) {
              assert.deepEqual(await response.json(), { status: "ok" });
              ready = true;
              break;
            }
          } catch (error) {
            if (
              !(error instanceof TypeError) &&
              !(error instanceof DOMException)
            )
              throw error;
          }
          await delay(200);
        }
        assert(ready, "App did not become healthy within 30 seconds");
        const response = await fetch(`http://127.0.0.1:${port}/`, {
          signal: AbortSignal.timeout(5000),
        });
        assert.equal(response.status, 200);
        // AppKit injects runtime configuration into the built HTML.
        const servedHtml = await response.text();
        assert(servedHtml.includes('<div id="root"></div>'));
        const assetPath = html.match(/src="(\/assets\/[^"]+\.js)"/)?.[1];
        assert(assetPath, "Built HTML must reference a client bundle");
        assert(servedHtml.includes(assetPath));
        const assetResponse = await fetch(
          `http://127.0.0.1:${port}${assetPath}`,
          {
            signal: AbortSignal.timeout(5000),
          },
        );
        assert.equal(assetResponse.status, 200);
        assert.equal(
          await assetResponse.text(),
          readFileSync(join(appDir, "client/dist", assetPath), "utf-8"),
        );
        assert.deepEqual(unexpectedRequests, []);
        console.log(
          `${pm}: full build, health check, and client serving passed`,
        );
      } finally {
        await stopApp(child.pid);
      }
    },
  );
}

// ponytail: hand-listed result columns; typegen reads them with DESCRIBE QUERY on a warehouse.
const TEMPLATE_QUERY_COLUMNS: Record<string, [name: string, type: string][]> = {
  hello_world: [["value", "STRING"]],
  mocked_sales: [
    ["month", "STRING"],
    ["month_num", "INT"],
    ["revenue", "INT"],
    ["expenses", "INT"],
    ["customers", "INT"],
  ],
};

/** Writes the query types typegen generates for the app's SQL files once a warehouse describes them. */
function writeQueryTypes(
  appDir: string,
  columns = TEMPLATE_QUERY_COLUMNS,
): void {
  const queriesDir = join(appDir, "config/queries");
  const files = readdirSync(queriesDir).filter((file) => file.endsWith(".sql"));
  const names = files.map((file) => file.replace(/\.sql$/, ""));
  assert.deepEqual(
    [...names].sort(),
    Object.keys(columns).sort(),
    "List the result columns of every template query in TEMPLATE_QUERY_COLUMNS",
  );
  const schemas = names.map((name, i) => {
    const describe = {
      result: { dataArray: columns[name] },
    } as DatabricksStatementExecutionResponse;
    const sql = readFileSync(join(queriesDir, files[i]), "utf-8");
    return { name, type: convertToQueryType(describe, sql, name).type };
  });
  const typesDir = join(appDir, "shared/appkit-types");
  mkdirSync(typesDir, { recursive: true });
  writeFileSync(
    join(typesDir, "analytics.d.ts"),
    generateQueryTypeDeclarations(schemas),
  );
}

async function stopApp(pid: number | undefined) {
  if (!pid) return;
  const signal = (name: NodeJS.Signals | 0): boolean => {
    try {
      process.kill(-pid, name);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
      return false;
    }
  };
  if (signal("SIGTERM")) {
    for (let attempt = 0; attempt < 50 && signal(0); attempt++)
      await delay(100);
    signal("SIGKILL");
  }
}

async function assertDelivery(response: Response, destination: string) {
  assert.equal(response.status, 200);
  assert.match(
    response.headers.get("content-type") ?? "",
    /^text\/event-stream(?:;|$)/i,
  );
  // Like the browser, ignore the unfinished tail and stop at the first terminal event.
  const frames = (await response.text()).replace(/\r\n/g, "\n").split("\n\n");
  for (const frame of frames.slice(0, -1)) {
    const lines = frame.split("\n").filter((line) => line.startsWith("data:"));
    if (!lines.length) continue;
    const data = lines.map((line) => line.slice(5).trimStart()).join("\n");
    const message = parseAnalyticsSseMessage(data, "Design fixture failed");
    if (message.kind === "warehouse-status") continue;
    assert.equal(message.kind, "result");
    assert.deepEqual(message.data, [{ destination }]);
    return;
  }
  assert.fail("Expected a complete analytics result");
}

async function checkDesignFixtures(
  appDir: string,
  { env, run, statements }: InstalledApp,
) {
  const example = join(
    import.meta.dirname,
    "../packages/appkit-ui/src/react/hooks/__tests__/design-analytics",
  );
  for (const dir of ["bindings", "pages"])
    cpSync(join(example, dir), join(appDir, "client/src/design", dir), {
      recursive: true,
    });
  mkdirSync(join(appDir, "server/design"), { recursive: true });
  cpSync(
    join(example, "fixtures.ts"),
    join(appDir, "server/design/fixtures.ts"),
  );
  writeFileSync(
    join(appDir, "server/server.ts"),
    `
    import { createApp, server, analytics } from "@databricks/appkit";
    import { design } from "@databricks/appkit/beta";
    await createApp({plugins:[server(),analytics(),design()]});
  `,
  );
  const statement = "SELECT 'Tokyo' AS destination";
  writeFileSync(join(appDir, "config/queries/deliveries.sql"), statement);
  writeQueryTypes(appDir, {
    ...TEMPLATE_QUERY_COLUMNS,
    deliveries: [["destination", "STRING"]],
  });
  const fixture = "/design/__fixtures/sample/deliveries";
  for (const mode of ["development", "production"]) {
    const development = mode === "development";
    if (!development) {
      run("pnpm", ["run", "build:client"]);
      run("pnpm", ["run", "build:server"]);
      const files = globSync(["client/dist/**/*", "dist/**/*"], {
        cwd: appDir,
        withFileTypes: true,
      }).filter((file) => file.isFile());
      assert(existsSync(join(appDir, "client/dist/index.html")));
      assert(existsSync(join(appDir, "dist/server.js")));
      for (const file of files) {
        const output = join(file.parentPath, file.name);
        assert.doesNotMatch(
          readFileSync(output, "utf8"),
          /__fixtures|resolveFixture|Sample Lisbon|Sample Paris|Fixture unavailable|["']msw(?:\/|["'])/,
          output,
        );
      }
      console.log(
        `Scanned ${files.length} emitted files: no fixture routes, handlers, data or MSW imports`,
      );
    }
    const port = await freePort();
    const child = spawn(
      process.execPath,
      development
        ? ["--import", "tsx", "server/server.ts"]
        : ["dist/server.js"],
      {
        cwd: appDir,
        stdio: "inherit",
        detached: true,
        env: {
          ...env,
          APPKIT_DEV_OBO: "false",
          NODE_ENV: mode,
          DATABRICKS_APP_PORT: String(port),
          DATABRICKS_WAREHOUSE_ID: development ? "" : "smoke",
        },
      },
    );
    try {
      const origin = `http://127.0.0.1:${port}`;
      const deadline = Date.now() + 30000;
      while (
        !(
          await fetch(origin + "/health", {
            signal: AbortSignal.timeout(1000),
          }).catch(() => null)
        )?.ok
      ) {
        assert(
          child.exitCode === null &&
            child.signalCode === null &&
            Date.now() < deadline,
          `${mode} server did not start`,
        );
        await delay(200);
      }
      const post = (url: string) =>
        fetch(origin + url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ format: "JSON_ARRAY" }),
          redirect: "error",
          signal: AbortSignal.timeout(15000),
        });
      const response = await post(fixture);
      console.log(`${mode} fixture POST: ${response.status}`);
      if (development) await assertDelivery(response, "Sample Lisbon");
      else assert.equal(response.status, 404);
      assert.equal(
        statements.length,
        0,
        "Fixture requests must not execute SQL",
      );
      if (!development) {
        const live = await post("/api/analytics/query/deliveries");
        await assertDelivery(live, "Tokyo");
        assert.equal(statements.length, 1);
        assert.partialDeepStrictEqual(statements[0], {
          statement,
          warehouse_id: "smoke",
          format: "JSON_ARRAY",
        });
        console.log(
          `production live analytics POST: ${live.status}, expected row`,
        );
      }
    } finally {
      await stopApp(child.pid);
    }
  }
}

// AI Search results have no ID and are replaced on every search, so they are keyed by rank.
const ALL_PLUGINS_LINT_FINDINGS = [
  "client/src/pages/ai-search/AiSearchPage.tsx react/no-array-index-key",
];

/** Installs a scaffold that keeps every plugin's code, then typechecks and lints it. */
export function checkAllPluginsTemplate(
  appDir: string,
  pm: PackageManager,
  localSdk = false,
): Promise<void> {
  return withInstalledApp(
    appDir,
    pm,
    async (app) => {
      const { env, run } = app;
      writeQueryTypes(appDir);
      run(pm, ["run", "typecheck"]);
      ownGitRoot(appDir, env);
      assert.deepEqual(
        lintApp(appDir, env)
          .map(({ code, filename }) => `${filename} ${ruleOf(code)}`)
          .sort(),
        ALL_PLUGINS_LINT_FINDINGS,
        "oxlint findings in the scaffold with every plugin",
      );
      run(pm, ["run", "lint:ast-grep"]);
      // The scaffold's own tests, including the MCP server's, run against the
      // PR's SDK — the only CI place that exercises them this way.
      run(pm, ["run", "test"]);
      console.log(`${pm}: every plugin's code typechecks, lints, and tests`);
      if (localSdk) {
        await checkDesignFixtures(appDir, app);
        assert.deepEqual(app.unexpectedRequests, []);
      }
    },
    localSdk,
  );
}
