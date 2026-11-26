export interface DbContext {
  readonly root: string;
  readonly env: NodeJS.ProcessEnv;
}

export interface GeneratedMigration {
  readonly tag: string;
  readonly file: string;
  readonly statements: readonly string[];
}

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

export interface Skip {
  readonly table: string;
  readonly column?: string;
  readonly reason: string;
}

export interface IntrospectReport {
  readonly branch: string;
  readonly schemaName: string;
  readonly tables: readonly string[];
  readonly schemaFile: string;
  readonly backupFile: string | null;
  readonly skipped: readonly Skip[];
  readonly warnings: readonly string[];
  readonly approximated: readonly string[];
  readonly migration: GeneratedMigration | null;
  readonly recorded: readonly string[];
  readonly typesFile: string;
  readonly operationsTypesFile: string;
}

export interface UnappliedMigrationError {
  readonly generated: GeneratedMigration;
  readonly breaking: readonly string[];
  readonly dataDependent: readonly string[];
}

/**
 * Function properties, not methods, so a parameter narrowed in appkit fails
 * that check.
 */
export interface DatabaseTooling<Ctx extends DbContext = DbContext> {
  readonly createDbContext: (options?: {
    root?: string;
    env?: NodeJS.ProcessEnv;
  }) => Ctx;
  readonly runMigrate: (
    ctx: Ctx,
    options: { interactive: boolean },
  ) => Promise<MigrateReport>;
  readonly runIntrospect: (
    ctx: Ctx,
    options: { interactive: boolean; schemaName?: string },
  ) => Promise<IntrospectReport>;
}
