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

export type BranchMode = "dev" | "session";
export type SchemaStart = "migrate" | "introspect" | "clean" | "none";

export interface InitOptions {
  readonly mode?: BranchMode;
  readonly schema?: SchemaStart;
  readonly ttl?: string;
  readonly interactive?: boolean;
  readonly onStep?: (message: string) => void;
  readonly onWarning?: (message: string) => void;
  readonly confirmClean?: (target: {
    readonly branch: string;
    readonly schemaName: string;
  }) => Promise<boolean>;
}

export interface CleanReport {
  readonly branch: string;
  readonly schemaName: string;
  readonly dependents: readonly string[];
  readonly keptOwnedByOthers: readonly string[];
}

export interface Rebuild {
  readonly clean: CleanReport;
  readonly migrate: MigrateReport;
  readonly reason: "fork-copy" | "requested";
}

export type KeptCopy =
  | { readonly reason: "requested"; readonly from: string | null }
  | { readonly reason: "public"; readonly objects: readonly string[] };

export type InitStart =
  | { readonly kind: "none" }
  | { readonly kind: "cancelled"; readonly schemaName: string }
  | { readonly kind: "migrate"; readonly migrate: MigrateReport }
  | {
      readonly kind: "introspect";
      readonly introspect: IntrospectReport;
      readonly rebuilt: Rebuild | null;
    }
  | ({ readonly kind: "clean" } & Rebuild);

export interface VerifyOptions {
  readonly deployed?: boolean;
  readonly target?: string;
}

export interface LocalVerifyReport {
  readonly kind: "local";
  readonly branch: string;
  readonly notYours: string | null;
  readonly refusesEveryBranch: string | null;
  readonly schemaProblems: readonly string[];
  readonly tablesInPublicAdvice: string | null;
  readonly pendingMigrations: readonly string[];
  readonly strandedMigrations: readonly string[];
  readonly editedMigrations: readonly string[];
  readonly unknownMigrations: number;
  readonly forkCopy: string | null;
  readonly ok: boolean;
}

export interface DeployVerifyReport {
  readonly kind: "deploy";
  readonly target: string;
  readonly host: string | null;
  readonly branch: string;
  readonly app: string | null;
  readonly migrations:
    | { readonly evidence: "verified" }
    | {
        readonly evidence: "differs";
        readonly missing: readonly string[];
        readonly changed: readonly string[];
        readonly lineEndings: readonly string[];
        readonly unknown: readonly string[];
      }
    | { readonly evidence: "unavailable"; readonly reason: string }
    | null;
  readonly problems: readonly string[];
  readonly ok: boolean;
}

export type VerifyReport = LocalVerifyReport | DeployVerifyReport;

export interface CheckReport {
  readonly migrations: readonly string[];
  readonly problems: readonly string[];
  readonly ok: boolean;
}

export interface InitReport {
  readonly mode: BranchMode;
  readonly branch: string;
  readonly created: boolean;
  readonly sourceBranch?: string;
  readonly expireTime: string | null;
  readonly endpoint: string;
  readonly endpointCreated: boolean;
  readonly host: string;
  readonly database: string;
  readonly user: string;
  readonly role: {
    readonly name: string;
    readonly action: "kept" | "created" | "updated";
  };
  readonly handedOff: string | null;
  readonly keptCopy: KeptCopy | null;
  readonly envFile: string;
  readonly installed: string | null;
  readonly start: InitStart;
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
    useWorkingDatabase?: boolean;
  }) => Ctx;
  readonly runMigrate: (
    ctx: Ctx,
    options: { interactive: boolean },
  ) => Promise<MigrateReport>;
  readonly runIntrospect: (
    ctx: Ctx,
    options: { interactive: boolean; schemaName?: string },
  ) => Promise<IntrospectReport>;
  readonly runInit: (ctx: Ctx, options?: InitOptions) => Promise<InitReport>;
  readonly previewClean: (ctx: Ctx) => Promise<CleanReport>;
  readonly runClean: (ctx: Ctx) => Promise<CleanReport>;
  readonly deleteSessionBranch: (
    ctx: Ctx,
  ) => Promise<{ readonly branch: string }>;
  readonly runSeed: (
    ctx: Ctx,
  ) => Promise<{ readonly branch: string; readonly file: string }>;
  readonly runVerify: (
    ctx: Ctx,
    options?: VerifyOptions,
  ) => Promise<VerifyReport>;
  readonly runCheck: (ctx: Ctx) => Promise<CheckReport>;
}
