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

const schemaMaps = new Set([
  "$defs",
  "definitions",
  "properties",
  "patternProperties",
  "dependentSchemas",
  "dependencies",
]);
const singleSchemas = new Set([
  "items",
  "additionalItems",
  "additionalProperties",
  "unevaluatedItems",
  "unevaluatedProperties",
  "contains",
  "propertyNames",
  "not",
  "if",
  "then",
  "else",
  "contentSchema",
]);
const schemaArrays = new Set(["allOf", "anyOf", "oneOf", "prefixItems"]);

/** Visit schema positions only, leaving default, enum, const and examples as data. */
function mapSchema(
  node: unknown,
  map: (key: string, value: unknown) => unknown,
): unknown {
  if (!node || typeof node !== "object" || Array.isArray(node)) return node;
  return Object.fromEntries(
    Object.entries(node).map(([key, value]) => {
      if (
        schemaMaps.has(key) &&
        value &&
        typeof value === "object" &&
        !Array.isArray(value)
      )
        return [
          key,
          Object.fromEntries(
            Object.entries(value).map(([name, schema]) => [
              name,
              mapSchema(schema, map),
            ]),
          ),
        ];
      if (schemaArrays.has(key) && Array.isArray(value))
        return [key, value.map((schema) => mapSchema(schema, map))];
      if (singleSchemas.has(key)) {
        const mapped = map(key, value);
        return [
          key,
          Array.isArray(mapped)
            ? mapped.map((schema) => mapSchema(schema, map))
            : mapSchema(mapped, map),
        ];
      }
      return [key, map(key, value)];
    }),
  );
}

/** Normalize empty schemas in positions where MCP clients require `true`. */
export function normalizeOutputJSONSchema(
  schema: Record<string, unknown>,
): Record<string, unknown> {
  return mapSchema(schema, (key, value) =>
    (key === "additionalProperties" || key === "items") &&
    value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).length === 0
      ? true
      : value,
  ) as Record<string, unknown>;
}

/** Rebase root-relative references when the original schema moves under result. */
export function rebaseOutputJSONSchema(
  schema: Record<string, unknown>,
): Record<string, unknown> {
  return mapSchema(schema, (key, value) => {
    if (key !== "$ref" || typeof value !== "string") return value;
    if (value === "#") return "#/properties/result";
    if (!value.startsWith("#/")) return value;
    const first = value.slice(2).split("/")[0];
    let decoded: string;
    try {
      decoded = decodeURIComponent(first)
        .replaceAll("~1", "/")
        .replaceAll("~0", "~");
    } catch {
      return value;
    }
    if (decoded === "$defs" || decoded === "definitions") return value;
    return `#/properties/result${value.slice(1)}`;
  }) as Record<string, unknown>;
}

/** Converts a Zod schema to the JSON Schema of a tool's result, published by mcp() as `outputSchema`. */
export function toOutputJSONSchema(schema: z.ZodType): Record<string, unknown> {
  return normalizeOutputJSONSchema(toToolJSONSchema(schema));
}
