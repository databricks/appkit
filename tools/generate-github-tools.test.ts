import { describe, expect, expectTypeOf, test } from "vitest";

import {
  githubToolAccess,
  githubToolSchemas,
  type GitHubToolInputs,
} from "../packages/appkit/src/plugins/github/tool-inputs";
import { generateGitHubTools, generateTools } from "./generate-github-tools";

const tool = {
  name: "sample",
  description: "omit this description",
  inputSchema: {
    type: "object",
    properties: {
      path: {
        type: "string",
        description: "omit this too",
        default: "omit this default",
      },
    },
  },
};

describe("MCP tools/list generation", () => {
  test("emits an unbranded module with exact names and unconstrained JSON values", () => {
    const source = generateTools({
      result: {
        tools: [
          {
            name: "example.lookup",
            inputSchema: {
              type: "object",
              required: ["entries"],
              properties: {
                entries: { type: "array", items: {} },
                attributes: { type: "object" },
                closed: { type: "object", additionalProperties: false },
              },
            },
          },
        ],
      },
    });
    expect(source).toContain("export const toolSchemas");
    expect(source).toContain("export type ToolInputs");
    expect(source).toContain("export const toolAccess");
    expect(source).toContain('"example.lookup": z.strictObject(');
    expect(source).toContain('"entries": z.array(z.json())');
    expect(source).toContain(
      '"attributes": z.record(z.string(), z.json()).optional()',
    );
    expect(source).toContain('"closed": z.strictObject({}).optional()');
    expect(source).toContain('"example.lookup": "write"');
    expect(source).not.toMatch(/github/i);
  });

  test("combines pages, drops metadata and emits only explicitly safe reads", () => {
    const first = {
      tools: [
        tool,
        { ...tool, name: "safe", annotations: { readOnlyHint: true } },
      ],
      nextCursor: "omit this cursor",
    };
    const last = {
      tools: [
        {
          ...tool,
          name: "conflict",
          annotations: { readOnlyHint: true, destructiveHint: true },
        },
        {
          ...tool,
          name: "denied",
          annotations: { readOnlyHint: false, destructiveHint: false },
        },
      ],
    };
    const source = generateGitHubTools([{ result: first }, { result: last }]);
    expect(source).toContain('"sample": "write"');
    expect(source).toContain('"safe": "read"');
    expect(source).toContain('"conflict": "write"');
    expect(source).toContain('"denied": "write"');
    expect(source).toContain('"path": z.string().optional()');
    expect(source).not.toContain("omit this");
    expect(source).toBe(
      generateGitHubTools({ tools: [...last.tools, ...first.tools] }),
    );
  });

  test("rejects incomplete, duplicate or unsupported catalogs", () => {
    expect(() =>
      generateGitHubTools({ tools: [tool], nextCursor: "more" }),
    ).toThrow(/Incomplete/);
    expect(() => generateGitHubTools({ tools: [tool, tool] })).toThrow(
      /Duplicate/,
    );
    expect(() => generateGitHubTools({ tools: [] })).toThrow(/Empty/);
    expect(() =>
      generateGitHubTools({
        tools: [
          {
            ...tool,
            inputSchema: {
              type: "object",
              properties: { path: { type: "string", pattern: "^x" } },
            },
          },
        ],
      }),
    ).toThrow(
      /Unsupported input schema for "sample".*inputSchema.path.*pattern/,
    );
    expect(() =>
      generateTools({
        tools: [{ ...tool, inputSchema: { type: "object", oneOf: [] } }],
      }),
    ).toThrow(/Unsupported input schema for "sample".*oneOf/);
  });
});

describe("generated GitHub catalog", () => {
  test("has matching keys and literal access and argument types", () => {
    expect(Object.keys(githubToolSchemas)).toEqual(
      Object.keys(githubToolAccess),
    );
    expectTypeOf(githubToolAccess.get_me).toEqualTypeOf<"read">();
    expectTypeOf(githubToolAccess.push_files).toEqualTypeOf<"write">();
    expectTypeOf<GitHubToolInputs["issue_write"]["method"]>().toEqualTypeOf<
      "create" | "update"
    >();
    expectTypeOf<GitHubToolInputs["issue_write"]["type"]>().toEqualTypeOf<
      string | null | undefined
    >();
  });

  test("validates nested inputs, nullable fields and primitive unions", () => {
    const input = {
      owner: "owner",
      repo: "repo",
      method: "update",
      type: null,
      issue_fields: ["text", 1, false].map((value) => ({
        field_name: "field",
        value,
      })),
    } satisfies GitHubToolInputs["issue_write"];
    const schema = githubToolSchemas.issue_write;
    expect(schema.parse(input)).toEqual(input);
    expect(schema.safeParse({ ...input, method: "other" }).success).toBe(false);
    expect(
      schema.safeParse({
        ...input,
        issue_fields: [{ field_name: "field", extra: true }],
      }).success,
    ).toBe(false);
    expect(schema.safeParse({ ...input, type: "" }).success).toBe(false);
  });

  test("requires exact names, enforces bounds and leaves defaults to GitHub", () => {
    const repository = { owner: "owner", repo: "repo" };
    expect(githubToolSchemas.get_me.safeParse(repository).success).toBe(false);
    expect(githubToolSchemas.get_file_contents.parse(repository)).toEqual(
      repository,
    );
    expect(
      githubToolSchemas.list_branches.safeParse({ repo: "repo" }).success,
    ).toBe(false);
    for (const args of [{ perPage: 101 }, { page: 0 }, { per_page: 10 }]) {
      expect(
        githubToolSchemas.list_branches.safeParse({ ...repository, ...args })
          .success,
      ).toBe(false);
    }
  });
});
