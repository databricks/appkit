import { describe, expect, test } from "vitest";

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
      },
      { name: "failed", type: "", degraded: true },
      { name: "empty", type: "", degraded: true, columns: [] },
    ]);
    expect(bundle).toEqual({
      version: 1,
      queries: { ok: { columns: [{ name: "id", type: "BIGINT" }] } },
    });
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
});
