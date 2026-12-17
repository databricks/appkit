import { toJSONSchema, type z } from "zod";

/**
 * Converts a Zod schema to JSON Schema suitable for an LLM tool-call
 * `parameters` field.
 *
 * Wraps `zod`'s `toJSONSchema()` and strips the top-level `$schema` annotation
 * that Zod v4 emits by default (e.g. `"https://json-schema.org/draft/..."`).
 * The Databricks Mosaic serving endpoint forwards tool schemas to Google's
 * Gemini `function_declarations` format, which rejects any top-level key it
 * doesn't explicitly recognize — including `$schema` — with a 400
 * `Invalid JSON payload received. Unknown name "$schema"` error. Other LLM
 * providers either ignore the field or also trip on it, so stripping here is
 * safe across backends.
 */
export function toToolJSONSchema(schema: z.ZodType): Record<string, unknown> {
  const raw = toJSONSchema(schema) as Record<string, unknown>;
  const { $schema: _ignored, ...rest } = raw;
  return rest;
}

// An empty schema (zod's `unknown`, a loose object's extra keys) accepts any value; some MCP clients refuse `{}` there but take `true`.
function spellEmptyAsTrue(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(spellEmptyAsTrue);
  if (!node || typeof node !== "object") return node;
  return Object.fromEntries(
    Object.entries(node).map(([key, value]) => [
      key,
      (key === "additionalProperties" || key === "items") &&
      value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      Object.keys(value).length === 0
        ? true
        : spellEmptyAsTrue(value),
    ]),
  );
}

/** Converts a Zod schema to the JSON Schema of a tool's result, published by mcp() as `outputSchema`. */
export function toOutputJSONSchema(schema: z.ZodType): Record<string, unknown> {
  return spellEmptyAsTrue(toToolJSONSchema(schema)) as Record<string, unknown>;
}
