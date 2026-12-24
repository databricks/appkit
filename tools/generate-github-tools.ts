/**
 * Save the MCP tools/list JSON-RPC response outside the repo. If it
 * has a result.nextCursor, request tools/list with that cursor in params.cursor
 * until it is absent. Supply multiple responses as a JSON array in page order.
 *
 * To update GitHub from the repo root, run either command, review the changes
 * and run pnpm exec vitest run tools/generate-github-tools.test.ts.
 *
 *   pnpm exec tsx tools/generate-github-tools.ts /path/to/pages.json
 *   pnpm exec tsx tools/generate-github-tools.ts < /path/to/pages.json
 *
 * For a local app with Zod 4, --generic writes a TypeScript module to stdout
 * and leaves the SDK untouched. Use one complete catalog per module.
 *
 *   pnpm exec tsx tools/generate-github-tools.ts --generic pages.json > /path/to/app/tools.ts
 *
 * Import toolSchemas and toolAccess by name, and ToolInputs as a type.
 * Validate with toolSchemas[name].safeParse(input).
 */
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { z } from "zod";

import { formatGenerated } from "./format-generated";

// Only emit supported JSON Schema constructs. Reject new constraints
// until we can represent them. Defaults belong to the server, not the caller.
const json = z.json();
const metadata = {
  title: z.string().optional(),
  description: z.string().optional(),
  default: json.optional(),
  "x-mcp-header": z.string().optional(),
};
const name = z
  .string()
  .min(1)
  .refine((key) => key !== "__proto__");
const primitive = z.enum(["string", "number", "boolean", "null", "integer"]);
type Primitive = z.infer<typeof primitive>;

function scalar(type: Primitive) {
  return type === "integer" ? "z.int()" : `z.${type}()`;
}

function union(branches: string[]) {
  return `z.union([${branches.join(", ")}])`;
}

const objectSchema = z.strictObject({
  ...metadata,
  type: z.literal("object"),
  properties: z.record(name, json).optional(),
  required: z.array(name).default([]),
  additionalProperties: z.literal(false).optional(),
});

function renderObject(
  schema: z.infer<typeof objectSchema>,
  path: string,
): string {
  const { properties = {}, required } = schema;
  for (const key of required) {
    if (!Object.hasOwn(properties, key)) {
      throw new Error(`Missing schema for required field ${path}.${key}`);
    }
  }
  const fields = Object.entries(properties).map(([key, field]) => {
    const optional = required.includes(key) ? "" : ".optional()";
    return `${JSON.stringify(key)}: ${render(field, `${path}.${key}`)}${optional}`;
  });
  return `z.strictObject({${fields.join(", ")}})`;
}

const anyOf = z.strictObject({ ...metadata, anyOf: z.array(json).min(2) });
const types = z.strictObject({ ...metadata, type: z.array(primitive).min(2) });
const fieldSchema = z.discriminatedUnion("type", [
  objectSchema,
  z.strictObject({ ...metadata, type: z.literal("array"), items: json }),
  z.strictObject({
    ...metadata,
    type: z.literal("string"),
    enum: z.array(z.string()).min(1).optional(),
    minLength: z.int().nonnegative().optional(),
  }),
  z.strictObject({
    ...metadata,
    type: z.enum(["integer", "number"]),
    minimum: z.number().optional(),
    maximum: z.number().optional(),
  }),
  z.strictObject({ ...metadata, type: z.enum(["boolean", "null"]) }),
]);

function render(input: z.infer<typeof json>, path: string): string {
  if (input && typeof input === "object" && !Array.isArray(input)) {
    // An empty JSON Schema (common for array items) allows any JSON value.
    if (Object.keys(input).length === 0) return "z.json()";
    if ("anyOf" in input) {
      return union(
        anyOf
          .parse(input)
          .anyOf.map((item, i) => render(item, `${path}.anyOf[${i}]`)),
      );
    }
    if (Array.isArray(input.type))
      return union(types.parse(input).type.map(scalar));
  }
  const parsed = fieldSchema.safeParse(input);
  if (!parsed.success)
    throw new Error(`${path}: ${z.prettifyError(parsed.error)}`);
  const field = parsed.data;
  switch (field.type) {
    case "object":
      // Only a nested object without a declared shape can be a free-form map.
      if (
        !field.properties &&
        !field.required.length &&
        field.additionalProperties !== false
      ) {
        return "z.record(z.string(), z.json())";
      }
      return renderObject(field, path);
    case "array":
      return `z.array(${render(field.items, `${path}[]`)})`;
    case "string": {
      const { minLength } = field;
      if (field.enum) {
        if (
          minLength !== undefined &&
          field.enum.some((item) => item.length < minLength)
        ) {
          throw new Error("Enum conflicts with minLength");
        }
        return `z.enum(${JSON.stringify(field.enum)})`;
      }
      return minLength === undefined
        ? "z.string()"
        : `z.string().min(${minLength})`;
    }
    case "integer":
    case "number": {
      let result = scalar(field.type);
      if (field.minimum !== undefined) result += `.min(${field.minimum})`;
      if (field.maximum !== undefined) result += `.max(${field.maximum})`;
      return result;
    }
    case "boolean":
    case "null":
      return scalar(field.type);
  }
}

const page = z.object({
  tools: z.array(
    z.object({
      name,
      inputSchema: json,
      annotations: z
        .object({
          readOnlyHint: z.boolean().optional(),
          destructiveHint: z.boolean().optional(),
        })
        .nullish(),
    }),
  ),
  nextCursor: z.string().min(1).nullish(),
});
const response = z.union([
  z.object({ result: page }).transform(({ result }) => result),
  page,
]);

function renderCatalog(
  input: z.infer<typeof json>,
  mode: "github" | "generic",
): string {
  const pages = z
    .array(response)
    .min(1)
    .parse(Array.isArray(input) ? input : [input]);
  for (const [i, current] of pages.entries()) {
    const hasMorePages = i < pages.length - 1;
    if ((current.nextCursor != null) !== hasMorePages) {
      throw new Error("Incomplete or out-of-order tools/list pages");
    }
  }

  const tools = pages.flatMap((p) => p.tools);
  if (!tools.length) throw new Error("Empty tool catalog");
  const schemas = new Map<string, string>();
  const access: string[] = [];
  for (const tool of tools) {
    const key = JSON.stringify(tool.name);
    if (schemas.has(key)) throw new Error(`Duplicate tool ${key}`);
    try {
      const schema = objectSchema.parse(tool.inputSchema);
      schemas.set(key, `${key}: ${renderObject(schema, "inputSchema")}`);
    } catch (cause) {
      if (!(cause instanceof Error)) throw cause;
      const detail =
        cause instanceof z.ZodError ? z.prettifyError(cause) : cause.message;
      throw new Error(`Unsupported input schema for ${key}: ${detail}`, {
        cause,
      });
    }
    const read =
      tool.annotations?.readOnlyHint === true &&
      tool.annotations.destructiveHint !== true;
    access.push(`${key}: "${read ? "read" : "write"}"`);
  }

  const github = mode === "github";
  const schemaName = github ? "githubToolSchemas" : "toolSchemas";
  const inputName = github ? "GitHubToolInputs" : "ToolInputs";
  const accessName = github ? "githubToolAccess" : "toolAccess";
  const header = github
    ? "// Generated from GitHub MCP tools/list. See tools/generate-github-tools.ts to update."
    : "// Generated from MCP tools/list.";
  return `${header}
import { z } from "zod";

export const ${schemaName} = {
${[...schemas.values()].sort().join(",\n")}
};

export type ${inputName} = {
  [Name in keyof typeof ${schemaName}]: z.input<(typeof ${schemaName})[Name]>;
};

export const ${accessName} = {
${access.sort().join(",\n")}
} satisfies Record<keyof ${inputName}, "read" | "write">;
`;
}

export function generateGitHubTools(input: z.infer<typeof json>): string {
  return renderCatalog(input, "github");
}

export function generateTools(input: z.infer<typeof json>): string {
  return renderCatalog(input, "generic");
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const { values, positionals } = parseArgs({
    options: { generic: { type: "boolean" } },
    allowPositionals: true,
  });
  if (positionals.length > 1)
    throw new Error("Expected one tools/list JSON file or stdin");
  const input = JSON.parse(readFileSync(positionals[0] ?? 0, "utf8"));
  if (values.generic) {
    process.stdout.write(generateTools(input));
  } else {
    const output = resolve(
      import.meta.dirname,
      "../packages/appkit/src/plugins/github/tool-inputs.ts",
    );
    writeFileSync(output, generateGitHubTools(input));
    formatGenerated(output);
  }
}
