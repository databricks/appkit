import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { sql, type SQLTypeMarker } from "shared";
import { z } from "zod";

import {
  defineTool,
  type ToolRegistry,
} from "../../core/agent/tools/define-tool";
import { assertReadOnlySql } from "../../core/agent/tools/sql-policy";
import { toolInputError } from "../../core/agent/tools/tool-input-error";
import type { QueryToolsOptions } from "../../core/agent/types";
import { createLogger } from "../../logging/logger";
import { extractParameters } from "../../utils/sql-parameters";

const logger = createLogger("analytics");
const paramLine =
  /^[ \t]*--[ \t]*@param[ \t]+(\w+)[ \t]+(STRING|NUMERIC|DECIMAL|BIGINT|TINYINT|SMALLINT|INT|FLOAT|DOUBLE|BOOLEAN|DATE|TIMESTAMP_NTZ|TIMESTAMP|BINARY)\b([^\r\n]*)/gim;

export function buildQueryTools(
  directory: string,
  options: QueryToolsOptions | undefined,
  run: (
    name: string,
    params: Record<string, SQLTypeMarker>,
    signal: AbortSignal | undefined,
    expected: { query: string; isAsUser: boolean },
  ) => Promise<Record<string, unknown>[]>,
): ToolRegistry {
  let files: string[];
  try {
    files = readdirSync(directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    files = [];
  }
  const names = new Set(
    files.flatMap((file) => {
      const match = /^([a-zA-Z0-9_-]+)(?:\.obo)?\.sql$/.exec(file);
      return match ? [match[1]] : [];
    }),
  );
  for (const name of options?.only ?? []) {
    if (!names.has(name)) throw new Error(`Query not found: ${name}`);
  }
  const registry: ToolRegistry = {};
  for (const name of options?.only ?? names) {
    const obo = files.includes(`${name}.obo.sql`);
    if (obo && files.includes(`${name}.sql`)) {
      logger.warn(
        `Both ${name}.obo.sql and ${name}.sql found for query ${name}. Using ${name}.obo.sql.`,
      );
    }
    const query = readFileSync(
      join(directory, `${name}${obo ? ".obo" : ""}.sql`),
      "utf8",
    );
    try {
      assertReadOnlySql(query);
    } catch (error) {
      if (options?.only) throw error;
      logger.warn(`Skipping query ${name}: ${(error as Error).message}`);
      continue;
    }
    const descriptions = [
      ...query.matchAll(/^[ \t]*--[ \t]*@description[ \t]+([^\r\n]+)/gim),
    ]
      .map((match) => match[1].trim())
      .filter(Boolean);
    if (!descriptions.length) logger.warn(`Query ${name} has no @description.`);
    const annotations = new Map<
      string,
      { type: string; description?: string }
    >();
    for (const match of query.matchAll(paramLine)) {
      const rest = match[3].trim();
      annotations.set(match[1], {
        type: match[2].toUpperCase(),
        description: rest && !rest.startsWith("=") ? rest : undefined,
      });
    }
    const parameters = extractParameters(query);
    // shortcut: Zod drops __proto__ during object parsing; upgrade when it preserves this key.
    if (parameters.includes("__proto__")) {
      const message = `Query ${name} uses unsupported parameter __proto__`;
      if (options?.only) throw new Error(message);
      logger.warn(`Skipping ${message}`);
      continue;
    }
    const types = new Map<string, string>();
    const shape: Record<string, z.ZodType> = {};
    for (const param of parameters) {
      if (param === "workspaceId") continue;
      const { type = "STRING", description } = annotations.get(param) ?? {};
      types.set(param, type);
      let schema: z.ZodType;
      if (["INT", "BIGINT", "TINYINT", "SMALLINT"].includes(type))
        schema = z.number().int();
      else if (["NUMERIC", "DECIMAL", "FLOAT", "DOUBLE"].includes(type))
        schema = z.number();
      else if (type === "BOOLEAN") schema = z.boolean();
      else if (type === "DATE") schema = z.iso.date();
      else if (type === "TIMESTAMP" || type === "TIMESTAMP_NTZ")
        schema = z
          .string()
          .regex(
            /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})?$/,
          );
      else schema = z.string();
      const hint =
        type === "BINARY"
          ? `${description ? `${description} ` : ""}Hex-encoded string.`
          : description;
      shape[param] = hint ? schema.describe(hint) : schema;
    }
    registry[`query.${name}`] = defineTool({
      description:
        descriptions.join(" ") || `Run the "${name}" analytics query.`,
      schema: z.object(shape),
      annotations: obo
        ? { effect: "read", requiresUserContext: true }
        : { effect: "read" },
      execute: async (args, signal) => {
        const params: Record<string, SQLTypeMarker> = {};
        let field = "";
        try {
          for (const [key, type] of types) {
            field = key;
            const value = args[key];
            if (type === "BIGINT") params[key] = sql.bigint(value as number);
            else if (["INT", "TINYINT", "SMALLINT"].includes(type))
              params[key] = sql.int(value as number);
            else if (["NUMERIC", "DECIMAL"].includes(type))
              params[key] = sql.numeric(value as number);
            else if (["FLOAT", "DOUBLE"].includes(type))
              params[key] = sql.double(value as number);
            else if (type === "BOOLEAN")
              params[key] = sql.boolean(value as boolean);
            else if (type === "DATE") params[key] = sql.date(value as string);
            else if (type === "TIMESTAMP" || type === "TIMESTAMP_NTZ")
              params[key] = sql.timestamp(value as string);
            else if (type === "BINARY")
              params[key] = sql.binary(value as string);
            else params[key] = sql.string(value as string);
          }
        } catch (error) {
          return toolInputError(
            `Invalid arguments for query.${name}: ${field}: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
        const rows = await run(name, params, signal, { query, isAsUser: obo });
        // shortcut: rows are capped after fetching; push a row limit to the warehouse for large results.
        return rows.length > 100
          ? {
              rows: rows.slice(0, 100),
              rowCount: rows.length,
              truncated: true,
              note: `Showing the first 100 of ${rows.length} rows; narrow the query with its parameters to see the rest.`,
            }
          : { rows, rowCount: rows.length };
      },
    });
  }
  return registry;
}
