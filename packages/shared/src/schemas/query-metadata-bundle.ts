import { z } from "zod";

// Bundle format version.
export const QUERY_METADATA_BUNDLE_VERSION = 1;
export const QUERY_METADATA_FILE = "metadata.generated.json";

const queryColumnSchema = z
  .object({
    name: z.string().describe("Column name, as the query returns it."),
    type: z
      .string()
      .describe(
        "SQL type as reported by DESCRIBE QUERY, e.g. BIGINT or DECIMAL(10,2).",
      ),
  })
  .describe("One result column of a named query.");

export const queryMetadataBundleSchema = z
  .object({
    version: z
      .number()
      .int()
      .describe(
        "Bundle format version. Compared against QUERY_METADATA_BUNDLE_VERSION.",
      ),
    queries: z
      .record(
        z.string(),
        z.object({
          columns: z.array(queryColumnSchema),
          sqlHash: z
            .string()
            .optional()
            .describe(
              "Fingerprint of the SQL text the columns were described from. Absent in bundles written before fingerprints existed; such entries are treated as stale.",
            ),
        }),
      )
      .describe("Result columns, keyed by query name."),
  })
  .describe(
    "Schema for AppKit config/queries/metadata.generated.json — build-generated result columns for the analytics plugin's named query tools. Generated; do not hand-edit.",
  );

export type QueryMetadataBundle = z.infer<typeof queryMetadataBundleSchema>;
