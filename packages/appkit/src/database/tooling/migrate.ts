import fs from "node:fs";
import path from "node:path";

import { DEFAULT_SCHEMA_FILE } from "../../plugins/database/load-schema";
import {
  DATABASE_OPERATIONS_TYPES_FILE,
  DATABASE_TYPES_FILE,
  generateDatabaseOperations,
  loadDatabaseSchema,
  writeDatabaseTypes,
} from "../../type-generator/database";
import {
  applyPendingMigrations,
  MigrationApplyError,
} from "../migrations/apply";
import { readJournal } from "../migrations/paths";
import {
  catalogSqlOf,
  detectTablesLeftInPublic,
} from "../migrations/tables-left-in-public";
import type { Schema } from "../schema-builder";
import { type DbContext, NO_ENV_BRANCH, withBranchPool } from "./context";
import { notYourBranch, resolveEnvBranch, takesWrites } from "./guard";
import { type HistoryLock, withHistoryLock } from "./history-lock";
import {
  breakingStatements,
  dataDependentStatements,
  discardMigrationFiles,
  type GeneratedMigration,
  generateMigrationFiles,
} from "./migrations";

function hasSchemaFile(root: string): boolean {
  return fs.existsSync(path.join(root, DEFAULT_SCHEMA_FILE));
}

function requireSchemaFile(root: string): void {
  if (hasSchemaFile(root)) return;
  throw new Error(
    `No ${DEFAULT_SCHEMA_FILE} yet, so there is nothing to migrate. Run \`appkit db introspect\` to write it from the branch's tables, or create it.`,
  );
}

const TYPES_DIR = "shared/appkit-types";

export interface MigrateReport {
  readonly generated: GeneratedMigration | null;
  readonly applied: readonly string[];
  readonly adopted?: readonly string[];
  readonly breaking?: readonly string[];
  readonly dataDependent?: readonly string[];
  readonly notApplied?: string;
  readonly typesFile: string;
  readonly operationsTypesFile: string;
}

export interface MigrateOptions {
  readonly interactive: boolean;
}

type ApplyOutcome = Pick<MigrateReport, "applied" | "adopted" | "notApplied">;

type MigrationWarnings = Required<
  Pick<MigrateReport, "breaking" | "dataDependent">
>;

function migrationWarnings(
  generated: GeneratedMigration | null,
): MigrationWarnings {
  const statements = generated?.statements ?? [];
  return {
    breaking: breakingStatements(statements),
    dataDependent: dataDependentStatements(statements),
  };
}

class UnappliedMigrationError extends Error implements MigrationWarnings {
  readonly generated: GeneratedMigration;
  readonly breaking: readonly string[];
  readonly dataDependent: readonly string[];

  constructor(
    root: string,
    generated: GeneratedMigration,
    warnings: MigrationWarnings,
    cause: unknown,
  ) {
    super(
      `Wrote ${path.relative(root, generated.file)}, but did not apply it: ${cause instanceof Error ? cause.message : String(cause)}`,
      { cause },
    );
    this.name = "UnappliedMigrationError";
    this.generated = generated;
    this.breaking = warnings.breaking;
    this.dataDependent = warnings.dataDependent;
  }
}

/**
 * SQLSTATEs where another session or a cancel, not the migration, made it fail:
 * lock_not_available and query_canceled. The same migration can apply later.
 */
const RETRYABLE_AS_WRITTEN: ReadonlySet<string> = new Set(["55P03", "57014"]);

class TablesLeftInPublicError extends Error {
  constructor(reason: string) {
    super(`Did not apply: ${reason}`);
    this.name = "TablesLeftInPublicError";
  }
}

/** Why migrations must not be applied to the `.env` branch; undefined when they may. */
async function applyBlocker(ctx: DbContext): Promise<string | undefined> {
  const env = await resolveEnvBranch(ctx);
  if (!env) return NO_ENV_BRANCH;
  if (takesWrites(env.kind)) return undefined;
  return `${notYourBranch(env)}. Migrations are applied only to branches \`appkit db init\` created for you; the deployed app applies committed migrations to its own branch. The check for tables left in public was skipped too; the deployed app runs it before it migrates`;
}

async function applyToEnvBranch(
  ctx: DbContext,
  folder: string,
  schema: Schema,
): Promise<ApplyOutcome> {
  const blocker = readJournal(folder)
    ? await applyBlocker(ctx)
    : "no migrations to apply — schema.ts declares no tables yet";
  if (blocker) return { applied: [], notApplied: blocker };
  return withBranchPool(ctx, async (pool) => {
    const leftInPublic = await detectTablesLeftInPublic(
      catalogSqlOf(pool),
      schema,
    );
    if (leftInPublic) throw new TablesLeftInPublicError(leftInPublic);
    const { applied, adopted } = await applyPendingMigrations(pool, {
      migrationsFolder: folder,
      schemaName: schema.$schemaName,
    });
    return { applied, ...(adopted.length > 0 ? { adopted } : {}) };
  });
}

export async function runMigrate(
  ctx: DbContext,
  options: MigrateOptions,
): Promise<MigrateReport> {
  requireSchemaFile(ctx.root);
  return withHistoryLock(ctx.root, "migrate", (lock) =>
    migrateHolding(ctx, lock, options),
  );
}

function shouldDiscardGenerated(
  error: unknown,
  generated: GeneratedMigration,
): error is TablesLeftInPublicError | MigrationApplyError {
  if (error instanceof TablesLeftInPublicError) return true;
  return (
    error instanceof MigrationApplyError &&
    error.failed === generated.tag &&
    !!error.code &&
    !RETRYABLE_AS_WRITTEN.has(error.code)
  );
}

async function migrateHolding(
  ctx: DbContext,
  lock: HistoryLock,
  options: MigrateOptions,
): Promise<MigrateReport> {
  const schema = await loadDatabaseSchema(
    path.join(ctx.root, DEFAULT_SCHEMA_FILE),
    { keepImportErrorAsCause: true },
  );
  const typesFile = path.join(ctx.root, TYPES_DIR, DATABASE_TYPES_FILE);
  await writeDatabaseTypes(schema, typesFile);
  const operationsTypesFile = path.join(
    ctx.root,
    TYPES_DIR,
    DATABASE_OPERATIONS_TYPES_FILE,
  );
  await generateDatabaseOperations({
    appRoot: ctx.root,
    outFile: operationsTypesFile,
  });

  const generated = await generateMigrationFiles(lock, {
    schema,
    interactive: options.interactive,
  });
  const warnings = migrationWarnings(generated);

  let outcome: ApplyOutcome;
  try {
    outcome = await applyToEnvBranch(ctx, lock.folder, schema);
  } catch (error) {
    if (!generated) throw error;
    if (!shouldDiscardGenerated(error, generated)) {
      throw new UnappliedMigrationError(ctx.root, generated, warnings, error);
    }
    await discardMigrationFiles(lock, generated);
    if (error instanceof TablesLeftInPublicError) throw error;
    const file = path.relative(ctx.root, generated.file);
    throw new Error(
      `${error.message} Removed ${file}, so the next run writes it again from ${DEFAULT_SCHEMA_FILE}. Change ${DEFAULT_SCHEMA_FILE} or the branch's data, then rerun \`appkit db migrate\`.`,
      { cause: error },
    );
  }
  return {
    generated,
    ...(warnings.breaking.length > 0 ? { breaking: warnings.breaking } : {}),
    ...(warnings.dataDependent.length > 0
      ? { dataDependent: warnings.dataDependent }
      : {}),
    ...outcome,
    typesFile,
    operationsTypesFile,
  };
}
