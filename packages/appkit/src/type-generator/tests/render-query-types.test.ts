import { describe, expect, test } from "vitest";

import { hashSQL } from "../cache";
import {
  buildQueryMetadataBundle,
  generateQueryTypeDeclarations,
} from "../render-query-types";

describe("buildQueryMetadataBundle", () => {
  test("keeps the columns of described queries and leaves out the rest", () => {
    const bundle = buildQueryMetadataBundle([
      {
        name: "ok",
        type: "",
        columns: [{ name: "id", type: "BIGINT" }],
        sqlHash: "abc123",
      },
      { name: "failed", type: "", degraded: true },
      { name: "empty", type: "", degraded: true, columns: [] },
    ]);
    expect(bundle).toEqual({
      version: 1,
      queries: {
        ok: { columns: [{ name: "id", type: "BIGINT" }], sqlHash: "abc123" },
      },
    });
  });

  test("each bundle entry carries the SQL fingerprint it was described from", () => {
    const sql = "-- @description Top\nSELECT 1";
    const bundle = buildQueryMetadataBundle([
      {
        name: "top",
        type: "",
        columns: [{ name: "id", type: "BIGINT" }],
        sqlHash: hashSQL(sql),
      },
    ]);
    expect(bundle.queries.top.sqlHash).toBe(hashSQL(sql));
  });
});

describe("generateQueryTypeDeclarations", () => {
  test("quotes invalid identifiers and preserves valid identifiers", () => {
    const output = generateQueryTypeDeclarations([
      { name: "my-query", type: "string" },
      { name: "normal_name", type: "number" },
      { name: "$valid", type: "boolean" },
      { name: "café", type: "unknown" },
      { name: 'a"b', type: "null" },
      { name: "123", type: "never" },
    ]);

    expect(output).toContain('    "my-query": string;');
    expect(output).toContain("    normal_name: number;");
    expect(output).toContain("    $valid: boolean;");
    expect(output).toContain("    café: unknown;");
    expect(output).toContain('    "a\\\"b": null;');
    expect(output).toContain('    "123": never;');
  });

  test("declares the queries for the client hooks and for server tools", () => {
    const output = generateQueryTypeDeclarations([
      { name: "top_customers", type: '{ name: "top_customers" }' },
    ]);
    expect(output).toContain('import "@databricks/appkit";');
    for (const target of ["@databricks/appkit-ui/react", "@databricks/appkit"])
      expect(output).toContain(
        `declare module "${target}" {\n  interface QueryRegistry {\n    top_customers: { name: "top_customers" };\n  }\n}`,
      );
  });
});
