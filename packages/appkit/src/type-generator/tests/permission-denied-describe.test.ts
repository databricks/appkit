import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getWarehouse: vi.fn(),
  executeStatement: vi.fn(),
}));

vi.mock("../../workspace-client", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../workspace-client")>();
  return {
    ...actual,
    createWorkspaceClient: () => ({
      statementExecution: { executeStatement: mocks.executeStatement },
      warehouses: { getWarehouse: mocks.getWarehouse, startWarehouse: vi.fn() },
    }),
  };
});

vi.mock("../cache", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../cache")>();
  return {
    ...actual,
    loadCache: vi.fn(async () => ({
      version: actual.CACHE_VERSION,
      queries: {},
    })),
    saveCache: vi.fn(),
  };
});

const { generateFromEntryPoint, TypegenFatalError, TypegenSyntaxError } =
  await import("../index");

// Messages as a live warehouse returns them (HTTP 200, FAILED, BAD_REQUEST),
// with made-up names. PERMISSION_DENIED is the documented class, not seen live.
const selectDenied =
  "[INSUFFICIENT_PERMISSIONS] Insufficient privileges:\nPrincipal 'app-sp' does not have SELECT on Table 'main.default.orders'. SQLSTATE: 42501";
const catalogDenied =
  "[INSUFFICIENT_PERMISSIONS] Insufficient privileges:\nPrincipal 'app-sp' does not have USE CATALOG on Catalog 'main'. SQLSTATE: 42501";
const schemaDenied =
  "[INSUFFICIENT_PERMISSIONS] Insufficient privileges:\nPrincipal 'app-sp' does not have USE SCHEMA on Schema 'main.default'. SQLSTATE: 42501";
const permissionDenied =
  "[PERMISSION_DENIED] Principal 'app-sp' does not have SELECT on Table 'main.default.orders'. SQLSTATE: 42501";
const missingTable =
  "[TABLE_OR_VIEW_NOT_FOUND] The table or view `main`.`default`.`orders` cannot be found. Verify the spelling and correctness of the schema and catalog.\nSearch path: [`system`.`builtin`, `main`.`default`].\nIf you did not qualify the name with a schema, verify the current_schema() output, or qualify the name with the correct schema and catalog. SQLSTATE: 42P01; line 1 pos 29";
const syntaxError =
  "[PARSE_SYNTAX_ERROR] Syntax error at or near 'FORM'. SQLSTATE: 42601 (line 1, pos 24)";
const committed = "// committed types\n";

function failed(message: string) {
  return {
    statementId: "stmt-failed",
    status: { state: "FAILED", error: { errorCode: "BAD_REQUEST", message } },
  };
}

let testDir: string;
let queryFolder: string;
let outFile: string;

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(testDir, { recursive: true, force: true });
});

beforeEach(() => {
  vi.clearAllMocks();
  testDir = fs.mkdtempSync(path.join(os.tmpdir(), "permission-describe-"));
  queryFolder = path.join(testDir, "queries");
  outFile = path.join(testDir, "shared", "appkit-types", "analytics.d.ts");
  fs.writeFileSync(path.join(testDir, "package.json"), "{}", "utf-8");
  fs.mkdirSync(queryFolder, { recursive: true });
  fs.writeFileSync(
    path.join(queryFolder, "orders.obo.sql"),
    "SELECT * FROM main.default.orders",
    "utf-8",
  );
  mocks.getWarehouse.mockResolvedValue({ state: "RUNNING" });
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

function writeCommitted() {
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, committed, "utf-8");
}

function run() {
  return generateFromEntryPoint({
    outFile,
    queryFolder,
    warehouseId: "wh-test",
    mode: "blocking",
  });
}

describe("permission-denied DESCRIBE", () => {
  it.each([
    [
      "SELECT",
      selectDenied,
      "does not have SELECT on Table 'main.default.orders'",
    ],
    [
      "USE CATALOG",
      catalogDenied,
      "does not have USE CATALOG on Catalog 'main'",
    ],
    [
      "USE SCHEMA",
      schemaDenied,
      "does not have USE SCHEMA on Schema 'main.default'",
    ],
    [
      "PERMISSION_DENIED",
      permissionDenied,
      "does not have SELECT on Table 'main.default.orders'",
    ],
  ])("uses committed types for %s", async (_name, message, grant) => {
    writeCommitted();
    mocks.executeStatement.mockResolvedValue(failed(message));

    await expect(run()).resolves.toBeUndefined();
    expect(fs.readFileSync(outFile, "utf-8")).toBe(committed);
    const warning = vi
      .mocked(console.warn)
      .mock.calls.map((call) => call.map(String).join(" "))
      .find((message) =>
        message.includes("AppKit typegen: using committed types"),
      );
    expect(warning).toContain(grant);
    expect(warning).toContain("lacks a Unity Catalog grant");
    expect(warning).not.toContain("please check warehouse status");
  });

  it("reports permission-denied queries as DENIED, not OFFLINE", async () => {
    writeCommitted();
    mocks.executeStatement.mockResolvedValue(failed(selectDenied));
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

    await expect(run()).resolves.toBeUndefined();
    const ansi = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");
    const lines = logSpy.mock.calls.map((call) =>
      call.map(String).join(" ").replace(ansi, ""),
    );
    expect(lines).toEqual(
      expect.arrayContaining([expect.stringMatching(/DENIED\s+orders/)]),
    );
    expect(lines.join("\n")).not.toContain("OFFLINE");
    expect(lines.join("\n")).toContain("1 denied");
    expect(lines.join("\n")).not.toContain("1 degraded");
  });

  it("throws a fatal error with the missing grant when no types are committed", async () => {
    mocks.executeStatement.mockResolvedValue(failed(selectDenied));
    const error = await run().then(
      () => undefined,
      (reason: unknown) => reason,
    );

    expect(error).toBeInstanceOf(TypegenFatalError);
    expect(error).not.toBeInstanceOf(TypegenSyntaxError);
    expect((error as Error).message).toContain("main.default.orders");
    expect((error as Error).message).toContain("SELECT");
    expect((error as Error).message).not.toContain("was not ready in time");
  });

  it("rejects a genuinely missing table, also returned for an invisible catalog", async () => {
    writeCommitted();
    mocks.executeStatement.mockResolvedValue(failed(missingTable));
    await expect(run()).rejects.toBeInstanceOf(TypegenSyntaxError);
  });

  it("rejects a SQL syntax error despite committed types", async () => {
    writeCommitted();
    mocks.executeStatement.mockResolvedValue(failed(syntaxError));
    await expect(run()).rejects.toBeInstanceOf(TypegenSyntaxError);
  });

  it("does not let a permission failure mask another query's syntax error", async () => {
    writeCommitted();
    fs.writeFileSync(
      path.join(queryFolder, "broken.sql"),
      "SELECT * FORM main.default.orders",
      "utf-8",
    );
    mocks.executeStatement.mockImplementation(
      async ({ statement }: { statement: string }) =>
        failed(statement.includes("FORM") ? syntaxError : selectDenied),
    );
    const error = await run().then(
      () => undefined,
      (reason: unknown) => reason,
    );

    expect(error).toBeInstanceOf(TypegenSyntaxError);
    expect((error as InstanceType<typeof TypegenSyntaxError>).queries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: "broken",
          message: expect.stringContaining("FORM"),
        }),
      ]),
    );
    expect(mocks.executeStatement).toHaveBeenCalledTimes(2);
  });
});
