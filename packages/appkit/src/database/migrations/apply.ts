import { createHash } from "node:crypto";
import fs from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";

import { readMigrationFiles } from "drizzle-orm/migrator";
import type { Pool, PoolClient } from "pg";
import { MIGRATION_HISTORY_REWRITE } from "shared";

import { createLogger } from "../../logging/logger";
import {
  type AmbiguousTimestamp,
  type MigrationFile,
  type MigrationHistory,
  type RecordedMigration,
  reconcileMigrations,
} from "./history";
import {
  INSUFFICIENT_PRIVILEGE,
  ownershipHint,
  schemaOwnership,
} from "./ownership";
import {
  BASELINE_TAG,
  type Journal,
  MIGRATIONS_TABLE,
  MigrationFilesError,
  migrationFile,
  readJournal,
  readJsonFile,
  snapshotFile,
} from "./paths";

const logger = createLogger("database");

type DriftPolicy = "warn" | "refuse";

interface ApplyMigrationsOptions {
  readonly migrationsFolder: string;
  readonly schemaName: string;
  readonly lockWaitMs?: number;
  readonly lockTimeoutMs?: number;
  readonly onDrift?: DriftPolicy;
  readonly beforeApply?: (client: PoolClient) => Promise<Error | void>;
}

interface ApplyMigrationsResult {
  readonly applied: readonly string[];
  readonly adopted: readonly string[];
  readonly edited: readonly string[];
  readonly unknownRecordedCount: number;
  readonly lockWaitMs: number;
}

const LOCK_WAIT_MS = 5 * 60_000;
/**
 * Longest wait for one table lock. Past it the migration rolls back and is
 * retried: a longer wait would queue every other query on that table behind it.
 */
const LOCK_TIMEOUT_MS = 5_000;
const TABLE_LOCK_ATTEMPTS = 3;
const LOCK_POLL_MS = 1_000;
const LOCK_REPORT_MS = 30_000;
const APPLICATION_NAME = "appkit-migrate";
const CONNECTION_CHECK_INTERVAL = "10s";

const LOCK_NOT_AVAILABLE = "55P03";
const DATA_EXCEPTION_CLASS = "22";
const INTEGRITY_CONSTRAINT_VIOLATION_CLASS = "23";
const DATA_FAILURE_CLASSES = [
  DATA_EXCEPTION_CLASS,
  INTEGRITY_CONSTRAINT_VIOLATION_CLASS,
];

export class MigrationApplyError extends Error {
  readonly failed?: string;
  readonly pending: readonly string[];
  readonly applied: readonly string[];
  readonly adopted: readonly string[];
  readonly code?: string;

  constructor(details: {
    readonly step: string;
    readonly failed?: string;
    readonly pending?: readonly string[];
    readonly applied?: readonly string[];
    readonly adopted?: readonly string[];
    readonly hint?: string;
    readonly cause?: unknown;
  }) {
    const pending = details.pending ?? [];
    const applied = details.applied ?? [];
    const adopted = details.adopted ?? [];
    const code = sqlStateOf(details.cause);
    const systemCode = code ? undefined : systemCodeOf(details.cause);
    const reason = code
      ? ` (SQLSTATE ${code})`
      : systemCode
        ? ` (${systemCode})`
        : "";
    const parts = [
      details.failed
        ? `Migration ${details.failed} failed${reason} and was rolled back.`
        : `${details.step} failed${reason}.`,
    ];
    if (adopted.length > 0) {
      parts.push(
        `${adopted.join(", ")} stays recorded as applied: its tables already existed.`,
      );
    }
    if (applied.length > 0) {
      parts.push(`Applied before the failure: ${applied.join(", ")}.`);
    }
    parts.push(
      pending.length > 0
        ? `Not applied: ${pending.join(", ")}.`
        : "No migration was applied.",
    );
    if (details.hint) parts.push(details.hint);
    super(parts.join(" "), { cause: details.cause });
    this.name = "MigrationApplyError";
    this.failed = details.failed;
    this.pending = Object.freeze([...pending]);
    this.applied = Object.freeze([...applied]);
    this.adopted = Object.freeze([...adopted]);
    this.code = code;
  }
}

export class MigrationBaselineMismatchError extends Error {
  readonly problems: readonly string[];

  constructor(schemaName: string, problems: readonly string[]) {
    super(
      `Cannot adopt ${BASELINE_TAG}: schema "${schemaName}" has no recorded migrations and only part of the baseline: ${problems.join("; ")}. ` +
        "Create the missing tables and columns (or drop the partial ones), or regenerate the baseline with `appkit db introspect` against this database.",
    );
    this.name = "MigrationBaselineMismatchError";
    this.problems = Object.freeze([...problems]);
  }
}

type HistoryRefusal =
  | { readonly stranded: readonly string[]; readonly last: string }
  | { readonly ambiguous: AmbiguousTimestamp }
  | { readonly edited: readonly string[] }
  | {
      readonly diverged: {
        readonly unrecorded: readonly string[];
        readonly unknown: readonly RecordedMigration[];
      };
    };

export class MigrationHistoryError extends Error {
  constructor(
    schemaName: string,
    readonly refusal: HistoryRefusal,
  ) {
    super(refusalMessage(schemaName, refusal));
    this.name = "MigrationHistoryError";
  }
}

function refusalMessage(schemaName: string, refusal: HistoryRefusal): string {
  if ("stranded" in refusal) {
    return strandedMessage(schemaName, refusal.stranded, refusal.last);
  }
  if ("ambiguous" in refusal) {
    return ambiguousMessage(schemaName, refusal.ambiguous);
  }
  if ("edited" in refusal) return editedMessage(schemaName, refusal.edited);
  return divergedMessage(schemaName, refusal.diverged);
}

function strandedMessage(
  schemaName: string,
  stranded: readonly string[],
  last: string,
): string {
  const many = stranded.length > 1;
  return (
    `Migration${many ? "s" : ""} ${stranded.join(", ")} ${many ? "are" : "is"} older than ${last}, which schema "${schemaName}" already recorded, ` +
    `and ${many ? "were" : "was"} never applied, so ${many ? "they" : "it"} would never run. This happens when migrations from parallel branches merge. ` +
    `${MIGRATION_HISTORY_REWRITE} No migration was applied.`
  );
}

function ambiguousMessage(
  schemaName: string,
  { when, files, recorded }: AmbiguousTimestamp,
): string {
  return (
    `Schema "${schemaName}" recorded ${recorded} migration${recorded === 1 ? "" : "s"} at ${new Date(when).toISOString()}, ` +
    `and ${files.length} ${files.length === 1 ? "is" : "are"} committed with that timestamp (${tags(files).join(", ")}), none with a recorded hash. ` +
    "The migrator cannot tell which of them ran and changed since, and which never ran. " +
    `Compare the hash column of ${journalTable(schemaName)} with the sha256 of each file's versions in version control. ` +
    "Restore the applied versions; for the others, delete the .sql file, snapshot and journal entry and generate the migration again from schema.ts. " +
    "No migration was applied."
  );
}

function editedMessage(schemaName: string, edited: readonly string[]): string {
  const many = edited.length > 1;
  return (
    `Migration${many ? "s" : ""} ${edited.join(", ")} changed after schema "${schemaName}" applied ${many ? "them" : "it"}, ` +
    `so ${many ? "their files are" : "its file is"} not what this branch ran. ` +
    `Restore ${many ? "each" : "the"} file to the version this branch applied and put the change in a new migration. ` +
    "If the migration failed on deploy because of data, repair the rows on the deploy branch and deploy the unchanged file again. " +
    "No migration was applied."
  );
}

function divergedMessage(
  schemaName: string,
  {
    unrecorded,
    unknown,
  }: { unrecorded: readonly string[]; unknown: readonly RecordedMigration[] },
): string {
  const created = unknown
    .map((row) =>
      row.createdAt === null
        ? "no timestamp"
        : new Date(row.createdAt).toISOString(),
    )
    .join(", ");
  return (
    `Schema "${schemaName}" recorded ${unknown.length} migration${unknown.length === 1 ? "" : "s"} this checkout does not have (created ${created}), ` +
    `and ${unrecorded.join(", ")} ${unrecorded.length === 1 ? "is" : "are"} committed here but not applied. ` +
    "The deploy branch ran migrations from a commit this one lacks. " +
    "Deploy a commit whose journal contains the recorded migrations, or merge them into main unchanged, before main's own migrations. " +
    "No migration was applied."
  );
}

interface JournalRelation {
  readonly relkind: string;
  readonly owner: string;
  readonly schemaOwner: string;
  readonly currentUser: string;
  readonly rowSecurity: boolean;
  readonly trusted: boolean;
}

type JournalUse = "read" | "record";

type JournalRefusal =
  | "not-a-table"
  | "untrusted-owner"
  | "untrusted-row-security";

/**
 * A relation at the journal's name can run its owner's code with the app's
 * privileges: a view when read, a row-security policy when a non-owner
 * reads, and triggers, rules or column defaults when recorded into. So only
 * an ordinary table is used, and one of an untrusted owner's only for a read
 * without row-level security.
 */
function journalRefusal(
  relation: JournalRelation,
  use: JournalUse,
): JournalRefusal | undefined {
  if (relation.relkind !== "r") return "not-a-table";
  if (relation.trusted) return undefined;
  if (use === "record") return "untrusted-owner";
  return relation.rowSecurity ? "untrusted-row-security" : undefined;
}

const RELATION_KINDS: Readonly<Record<string, string>> = {
  r: "a table",
  p: "a partitioned table",
  v: "a view",
  m: "a materialized view",
  f: "a foreign table",
  S: "a sequence",
};

export class MigrationJournalError extends Error {
  constructor(
    schemaName: string,
    relation: JournalRelation,
    refusal: JournalRefusal,
  ) {
    super(
      `${journalRefusalMessage(schemaName, relation, refusal)} No migration was applied.`,
    );
    this.name = "MigrationJournalError";
  }
}

function journalRefusalMessage(
  schemaName: string,
  relation: JournalRelation,
  refusal: JournalRefusal,
): string {
  const table = journalTable(schemaName);
  const untrusted = `The migrator connects as "${relation.currentUser}", which neither owns it nor inherits "${relation.owner}"`;
  const transfer = `have Lakebase move the table to "${relation.currentUser}", since no Postgres role can hand it over. Then deploy again.`;
  switch (refusal) {
    case "not-a-table": {
      const kind =
        RELATION_KINDS[relation.relkind] ??
        `a relation of kind "${relation.relkind}"`;
      return (
        `${table} is ${kind} owned by "${relation.owner}". ` +
        "The migrator reads and records applied migrations only in an ordinary table. Drop or rename it, then deploy again."
      );
    }
    case "untrusted-owner":
      return (
        `${table} is a table owned by "${relation.owner}". ${untrusted}, ` +
        `and records applied migrations only in a table owned by its role or by "${relation.schemaOwner}", the owner of schema "${schemaName}", ` +
        "because a trigger, rule or column default on another role's table would run that role's code as the app. " +
        `Have "${relation.owner}" run the migration, or ${transfer}`
      );
    case "untrusted-row-security":
      return (
        `${table} is a table owned by "${relation.owner}" with row-level security enabled. ${untrusted}, ` +
        "so a policy would run that role's code as the app on every read. " +
        `Have "${relation.owner}" disable row-level security on it, or ${transfer}`
      );
  }
}

class MigrationLockWaitError extends Error {
  constructor(readonly holder: string | undefined) {
    super("migration lock wait timed out");
  }
}

const SQLSTATE = /^[0-9A-Z]{5}$/;
const SYSTEM_CODE = /^E[A-Z0-9_]+$/;

function findCode(
  error: unknown,
  matches: (code: string) => boolean,
): string | undefined {
  let current = error;
  for (let depth = 0; depth < 5 && current; depth++) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === "string" && matches(code)) return code;
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}

// No SQLSTATE class starts with "E"; Node system errors (EPIPE, ECONNREFUSED, …) all do.
function sqlStateOf(error: unknown): string | undefined {
  return findCode(error, (code) => SQLSTATE.test(code) && code[0] !== "E");
}

function systemCodeOf(error: unknown): string | undefined {
  return findCode(error, (code) => SYSTEM_CODE.test(code));
}

function quoteIdentifier(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

function journalTable(schemaName: string): string {
  return `${quoteIdentifier(schemaName)}.${quoteIdentifier(MIGRATIONS_TABLE)}`;
}

export function migrationLockKey(schemaName: string): string {
  return createHash("sha256")
    .update(`appkit:migrations:${schemaName}`)
    .digest()
    .readBigInt64BE(0)
    .toString();
}

type QueryClient = Pick<PoolClient, "query">;

const STATEMENT_BREAKPOINT = "--> statement-breakpoint";

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/**
 * The hashes any checkout of this file records. drizzle hashes the bytes as
 * read, and git's autocrlf checks the same committed file out with CRLF on
 * Windows, so one file can be recorded under either line ending.
 */
function lineEndingHashes(content: string, hash: string): string[] {
  const lf = content.replace(/\r\n/g, "\n");
  const crlf = lf.replace(/\n/g, "\r\n");
  return [...new Set([hash, sha256(lf), sha256(crlf)])];
}

/**
 * drizzle-orm reports any read failure as "No file … found", so read the files
 * again to name the one that fails and why.
 */
function unreadableMigrationError(
  folder: string,
  journal: Journal,
  error: unknown,
): MigrationFilesError {
  for (const entry of journal.entries) {
    const file = migrationFile(folder, entry.tag);
    try {
      fs.readFileSync(file);
    } catch (cause) {
      return new MigrationFilesError(
        `Cannot read ${file}: ${cause instanceof Error ? cause.message : String(cause)}. Check that the app can read it.`,
        { cause },
      );
    }
  }
  return new MigrationFilesError(
    `Cannot read the migrations in ${folder}: ${error instanceof Error ? error.message : String(error)}.`,
    { cause: error },
  );
}

function readMigrations(folder: string, journal: Journal): MigrationFile[] {
  for (const entry of journal.entries) {
    const file = migrationFile(folder, entry.tag);
    if (!fs.existsSync(file)) {
      throw new MigrationFilesError(
        `Missing ${file}, listed in meta/_journal.json. Restore it from version control.`,
      );
    }
  }
  let files: ReturnType<typeof readMigrationFiles>;
  try {
    files = readMigrationFiles({ migrationsFolder: folder });
  } catch (error) {
    throw unreadableMigrationError(folder, journal, error);
  }
  return journal.entries.map((entry, index) => {
    const file = files[index];
    if (!file) {
      throw new MigrationFilesError(
        `Cannot read ${entry.tag}.sql in ${folder}. Restore it from version control.`,
      );
    }
    return {
      tag: entry.tag,
      idx: entry.idx,
      when: entry.when,
      hash: file.hash,
      hashes: lineEndingHashes(file.sql.join(STATEMENT_BREAKPOINT), file.hash),
      statements: file.sql,
    };
  });
}

function historyRefusal(
  history: MigrationHistory,
  files: readonly MigrationFile[],
  onDrift: DriftPolicy,
): HistoryRefusal | undefined {
  const ambiguous = history.ambiguous[0];
  if (ambiguous) return { ambiguous };
  const diverged = onDrift === "refuse" && branchDeployedFirst(history);
  if (history.stranded.length > 0) {
    if (diverged) return divergence(history);
    const last =
      files.find((file) => file.when === history.lastRecorded)?.tag ??
      `the migration recorded at ${new Date(history.lastRecorded ?? 0).toISOString()}`;
    return { stranded: tags(history.stranded), last };
  }
  if (onDrift === "warn") return undefined;
  if (history.edited.length > 0) return { edited: tags(history.edited) };
  if (diverged) return divergence(history);
  return undefined;
}

function branchDeployedFirst(history: MigrationHistory): boolean {
  const unrecorded = history.stranded.length + history.pending.length;
  return unrecorded > 0 && history.unknown.length > 0;
}

function divergence(history: MigrationHistory): HistoryRefusal {
  return {
    diverged: {
      unrecorded: tags([...history.stranded, ...history.pending]),
      unknown: history.unknown,
    },
  };
}

async function readJournalRelation(
  client: QueryClient,
  schemaName: string,
): Promise<JournalRelation | null> {
  // pg_catalog needs no privileges, so a missing grant is not mistaken for a missing table.
  const { rows } = await client.query<{
    relkind: string;
    owner: string;
    schema_owner: string;
    current_user: string;
    row_security: boolean;
    trusted: boolean;
  }>(
    `select c.relkind::text as relkind,
            pg_catalog.pg_get_userbyid(c.relowner) as owner,
            pg_catalog.pg_get_userbyid(n.nspowner) as schema_owner,
            current_user::text as current_user,
            c.relrowsecurity as row_security,
            (pg_catalog.pg_has_role(current_user, c.relowner, 'USAGE') or c.relowner = n.nspowner) as trusted
       from pg_catalog.pg_class c
       join pg_catalog.pg_namespace n on n.oid = c.relnamespace
      where n.nspname = $1 and c.relname = $2`,
    [schemaName, MIGRATIONS_TABLE],
  );
  const found = rows[0];
  if (!found) return null;
  return {
    relkind: found.relkind,
    owner: found.owner,
    schemaOwner: found.schema_owner,
    currentUser: found.current_user,
    rowSecurity: found.row_security,
    trusted: found.trusted,
  };
}

function assertJournalUsable(
  schemaName: string,
  relation: JournalRelation,
  use: JournalUse,
): void {
  const refusal = journalRefusal(relation, use);
  if (refusal) throw new MigrationJournalError(schemaName, relation, refusal);
}

async function readRecordedMigrations(
  client: QueryClient,
  schemaName: string,
): Promise<RecordedMigration[]> {
  const relation = await readJournalRelation(client, schemaName);
  if (!relation) return [];
  assertJournalUsable(schemaName, relation, "read");
  const { rows } = await client.query<{
    hash: string;
    created_at: string | number | null;
  }>(`select hash, created_at from ${journalTable(schemaName)} order by id`);
  return rows.map((row) => ({
    hash: row.hash,
    createdAt: row.created_at === null ? null : Number(row.created_at),
  }));
}

async function prepareMigrationSession(
  client: QueryClient,
  reset: string[],
): Promise<void> {
  await client.query("SET statement_timeout = 0");
  reset.push("statement_timeout");
  await client.query(`SET application_name = '${APPLICATION_NAME}'`);
  reset.push("application_name");
  try {
    await client.query(
      `SET client_connection_check_interval = '${CONNECTION_CHECK_INTERVAL}'`,
    );
    reset.push("client_connection_check_interval");
  } catch (error) {
    // Postgres before 14, or a server that cannot poll sockets. With
    // statement_timeout off, nothing else ends a dead instance's statement.
    logger.warn(
      "client_connection_check_interval not set (%s). If this instance dies while a migration statement runs, the server notices only once the statement ends, and the statement keeps its locks until then. " +
        "To end it sooner, find its pid in pg_stat_activity (application_name '%s') and run select pg_terminate_backend(pid).",
      error instanceof Error ? error.message : String(error),
      APPLICATION_NAME,
    );
  }
}

/** pg_locks splits a bigint advisory key into classid (high 32 bits) and objid (low 32 bits). */
function lockKeyParts(key: string): [string, string] {
  const unsigned = BigInt.asUintN(64, BigInt(key));
  return [(unsigned >> 32n).toString(), (unsigned & 0xffffffffn).toString()];
}

async function migrationLockHolder(
  client: QueryClient,
  key: string,
): Promise<string | undefined> {
  const [classid, objid] = lockKeyParts(key);
  const { rows } = await client.query<{
    pid: number;
    application_name: string | null;
    state: string | null;
  }>(
    `select a.pid, a.application_name, a.state
       from pg_catalog.pg_locks l
       join pg_catalog.pg_stat_activity a on a.pid = l.pid
      where l.locktype = 'advisory' and l.granted
        and l.database = (select d.oid from pg_catalog.pg_database d where d.datname = current_database())
        and l.classid = $1::oid and l.objid = $2::oid and l.objsubid = 1`,
    [classid, objid],
  );
  const holder = rows[0];
  if (!holder) return undefined;
  const details = [holder.application_name, holder.state].filter(Boolean);
  return `pid ${holder.pid}${details.length > 0 ? ` (${details.join(", ")})` : ""}`;
}

async function acquireMigrationLock(
  client: QueryClient,
  schemaName: string,
  waitMs: number,
): Promise<number> {
  const key = migrationLockKey(schemaName);
  const started = Date.now();
  let reportAt = started;
  for (;;) {
    const { rows } = await client.query<{ locked: boolean }>(
      "select pg_catalog.pg_try_advisory_lock($1::bigint) as locked",
      [key],
    );
    if (rows[0]?.locked) return Date.now() - started;
    const waited = Date.now() - started;
    if (waited >= waitMs || Date.now() >= reportAt) {
      const holder = await migrationLockHolder(client, key).catch(
        () => undefined,
      );
      if (waited >= waitMs) throw new MigrationLockWaitError(holder);
      logger.info(
        "Waiting for another session to finish migrating schema %s (lock held by %s)",
        schemaName,
        holder ?? "an unknown session",
      );
      reportAt = Date.now() + LOCK_REPORT_MS;
    }
    await sleep(Math.min(LOCK_POLL_MS, waitMs - waited));
  }
}

async function inTransaction(
  client: QueryClient,
  work: () => Promise<void>,
): Promise<void> {
  await client.query("begin");
  try {
    await work();
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  }
}

/** drizzle-orm's own journal table, so drizzle-kit reads and extends it too. */
async function ensureJournalTable(
  client: QueryClient,
  schemaName: string,
): Promise<void> {
  const relation = await readJournalRelation(client, schemaName);
  if (relation) {
    assertJournalUsable(schemaName, relation, "record");
    return;
  }
  // CREATE SCHEMA checks CREATE on the database before IF NOT EXISTS, which
  // an app that only owns its schema does not have.
  const { rows } = await client.query(
    "select 1 from pg_catalog.pg_namespace where nspname = $1",
    [schemaName],
  );
  if (rows.length === 0) {
    await client.query(
      `CREATE SCHEMA IF NOT EXISTS ${quoteIdentifier(schemaName)}`,
    );
  }
  // Not IF NOT EXISTS: a relation that appeared at this name since the check
  // fails the transaction instead of receiving the record.
  await client.query(
    `CREATE TABLE ${journalTable(schemaName)} (
      id SERIAL PRIMARY KEY,
      hash text NOT NULL,
      created_at bigint
    )`,
  );
}

async function recordMigration(
  client: QueryClient,
  schemaName: string,
  file: MigrationFile,
): Promise<void> {
  await client.query(
    `insert into ${journalTable(schemaName)} ("hash", "created_at") values($1, $2)`,
    [file.hash, file.when],
  );
}

async function applyMigration(
  client: QueryClient,
  schemaName: string,
  file: MigrationFile,
  lockTimeoutMs: number,
): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await inTransaction(client, async () => {
        await ensureJournalTable(client, schemaName);
        for (const statement of file.statements) {
          if (statement.trim()) await client.query(statement);
        }
        await recordMigration(client, schemaName, file);
      });
      return;
    } catch (error) {
      if (
        attempt >= TABLE_LOCK_ATTEMPTS ||
        sqlStateOf(error) !== LOCK_NOT_AVAILABLE
      ) {
        throw error;
      }
      logger.warn(
        "Migration %s waited over %dms for a table lock (try %d of %d); retrying",
        file.tag,
        lockTimeoutMs,
        attempt,
        TABLE_LOCK_ATTEMPTS,
      );
      await sleep(Math.min(attempt * LOCK_POLL_MS, lockTimeoutMs));
    }
  }
}

function snapshotTables(
  folder: string,
  idx: number,
  schemaName: string,
): Map<string, string[]> {
  const file = snapshotFile(folder, idx);
  if (!fs.existsSync(file)) {
    throw new MigrationFilesError(
      `Missing ${file} for ${BASELINE_TAG}. Restore it from version control; it lists the tables the baseline adopts.`,
    );
  }
  const snapshot = readJsonFile<{
    tables?: Record<
      string,
      { name: string; schema?: string; columns: Record<string, unknown> }
    >;
  }>(file);
  const tables = new Map<string, string[]>();
  for (const table of Object.values(snapshot.tables ?? {})) {
    if ((table.schema || "public") !== schemaName) continue;
    tables.set(table.name, Object.keys(table.columns));
  }
  return tables;
}

type BaselineState =
  | { readonly kind: "absent" }
  | { readonly kind: "present" }
  | { readonly kind: "partial"; readonly problems: readonly string[] };

async function baselineState(
  client: QueryClient,
  options: ApplyMigrationsOptions,
  baseline: MigrationFile,
): Promise<BaselineState> {
  const declared = snapshotTables(
    options.migrationsFolder,
    baseline.idx,
    options.schemaName,
  );
  if (declared.size === 0) return { kind: "absent" };
  const { rows } = await client.query<{
    table_name: string;
    column_name: string | null;
  }>(
    `select c.relname::text as table_name, a.attname::text as column_name
       from pg_catalog.pg_class c
       join pg_catalog.pg_namespace n on n.oid = c.relnamespace
       left join pg_catalog.pg_attribute a
         on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
      where n.nspname = $1 and c.relkind in ('r', 'p')
        and c.relname = any($2::text[])`,
    [options.schemaName, [...declared.keys()]],
  );
  const found = new Map<string, Set<string>>();
  for (const row of rows) {
    const columns = found.get(row.table_name) ?? new Set<string>();
    if (row.column_name) columns.add(row.column_name);
    found.set(row.table_name, columns);
  }
  if (found.size === 0) return { kind: "absent" };

  const problems: string[] = [];
  for (const [table, columns] of declared) {
    const qualified = `${options.schemaName}.${table}`;
    const present = found.get(table);
    if (!present) {
      problems.push(`table ${qualified} does not exist`);
      continue;
    }
    const missing = columns.filter((column) => !present.has(column));
    if (missing.length > 0) {
      problems.push(
        `table ${qualified} is missing ${missing.length === 1 ? "column" : "columns"} ${missing.join(", ")}`,
      );
    }
  }
  return problems.length > 0
    ? { kind: "partial", problems }
    : { kind: "present" };
}

/** Unlock and reset the session. A connection whose cleanup fails is destroyed, not reused. */
async function releaseMigrationClient(
  client: PoolClient,
  lockKey: string | undefined,
  reset: readonly string[],
  discardSession?: true,
): Promise<void> {
  const cleanup: Array<() => Promise<unknown>> = [];
  if (lockKey) {
    cleanup.push(() =>
      client.query("select pg_catalog.pg_advisory_unlock($1::bigint)", [
        lockKey,
      ]),
    );
  }
  for (const name of [...reset].reverse()) {
    cleanup.push(() => client.query(`RESET ${name}`));
  }
  let cleanupError: Error | undefined;
  for (const step of cleanup) {
    try {
      await step();
    } catch (error) {
      cleanupError ??=
        error instanceof Error ? error : new Error(String(error));
    }
  }
  client.release(cleanupError ?? discardSession);
}

function tags(files: readonly MigrationFile[]): string[] {
  return files.map((file) => file.tag);
}

function duration(ms: number): string {
  if (ms >= 60_000) {
    const minutes = Math.round(ms / 60_000);
    return `${minutes} minute${minutes === 1 ? "" : "s"}`;
  }
  if (ms >= 1_000) return `${Math.round(ms / 1_000)}s`;
  return `${ms}ms`;
}

/** How the branch's recorded migrations differ from the committed ones. */
interface MigrationDrift {
  /** Committed, not recorded, newer than every recorded one. */
  readonly pending: readonly string[];
  /** Committed, not recorded, older than the last recorded one. */
  readonly stranded: readonly string[];
  /** Recorded, but the committed file changed since: the branch ran another version. */
  readonly edited: readonly string[];
  /** Recorded rows no committed migration matches: the branch is ahead of the checkout. */
  readonly unknown: number;
}

function driftOf(
  history: ReturnType<typeof reconcileMigrations>,
): MigrationDrift {
  return {
    pending: tags(history.pending),
    stranded: tags(history.stranded),
    edited: tags(history.edited),
    unknown: history.unknown.length,
  };
}

function committedMigrations(folder: string): MigrationFile[] {
  const journal = readJournal(folder);
  return journal ? readMigrations(folder, journal) : [];
}

/** Read without the lock; markMigrationsApplied checks again under it. */
export async function readMigrationDrift(
  client: QueryClient,
  options: ApplyMigrationsOptions,
): Promise<MigrationDrift> {
  return driftOf(
    reconcileMigrations(
      committedMigrations(options.migrationsFolder),
      await readRecordedMigrations(client, options.schemaName),
    ),
  );
}

/** The branch ran these migrations as they were before an edit, so the committed history is not what it holds. */
export function editedReason(edited: readonly string[]): string {
  return `it applied ${edited.join(", ")} before ${edited.length === 1 ? "its file" : "their files"} changed`;
}

/** Why the branch's history is not the committed one plus toRecord; undefined when it is. */
function driftReason(
  drift: MigrationDrift,
  toRecord: readonly string[],
): string | undefined {
  const notApplied = drift.pending.filter((tag) => !toRecord.includes(tag));
  const recorded = toRecord.filter((tag) => !drift.pending.includes(tag));
  const reasons = [
    drift.unknown > 0
      ? `it records ${drift.unknown} migration${drift.unknown === 1 ? "" : "s"} this checkout does not have`
      : "",
    drift.stranded.length > 0 ? `it skipped ${drift.stranded.join(", ")}` : "",
    drift.edited.length > 0 ? editedReason(drift.edited) : "",
    notApplied.length > 0 ? `it has not applied ${notApplied.join(", ")}` : "",
    recorded.length > 0 ? `it already records ${recorded.join(", ")}` : "",
  ].filter(Boolean);
  return reasons.length > 0 ? reasons.join("; ") : undefined;
}

/**
 * Record migrations as applied without running them: the branch already holds
 * what they describe. Under the migration lock, and only when they are exactly
 * the branch's pending migrations, so DDL the branch never ran is not recorded.
 */
export async function markMigrationsApplied(
  pool: Pick<Pool, "connect">,
  options: ApplyMigrationsOptions,
  toRecord: readonly string[],
): Promise<void> {
  const files = committedMigrations(options.migrationsFolder);
  const missing = toRecord.filter(
    (tag) => !files.some((file) => file.tag === tag),
  );
  if (missing.length > 0) {
    throw new MigrationFilesError(
      `Cannot record ${missing.join(", ")} as applied: not in ${options.migrationsFolder}/meta/_journal.json.`,
    );
  }
  const { schemaName } = options;
  const client = await pool.connect();
  const reset: string[] = [];
  let locked = false;
  try {
    await prepareMigrationSession(client, reset);
    await acquireMigrationLock(
      client,
      schemaName,
      options.lockWaitMs ?? LOCK_WAIT_MS,
    );
    locked = true;
    const history = reconcileMigrations(
      files,
      await readRecordedMigrations(client, schemaName),
    );
    const reason = driftReason(driftOf(history), toRecord);
    if (reason) {
      throw new Error(
        `Schema "${schemaName}" changed while this ran (${reason}), so nothing was recorded.`,
      );
    }
    await inTransaction(client, async () => {
      await ensureJournalTable(client, schemaName);
      for (const file of history.pending) {
        await recordMigration(client, schemaName, file);
      }
    });
  } catch (error) {
    if (!(error instanceof MigrationLockWaitError)) throw error;
    throw new Error(
      `${error.holder ? `Session ${error.holder}` : "Another session"} held the migration lock of schema "${schemaName}" for over ${duration(options.lockWaitMs ?? LOCK_WAIT_MS)}, so nothing was recorded. Rerun once it finishes.`,
      { cause: error },
    );
  } finally {
    await releaseMigrationClient(
      client,
      locked ? migrationLockKey(schemaName) : undefined,
      reset,
    );
  }
}

interface ApplyRun {
  step: string;
  locked: boolean;
  pending: string[];
  failed?: string;
  readonly reset: string[];
  readonly applied: string[];
  readonly adopted: string[];
}

interface ReconcileSettings {
  readonly schemaName: string;
  readonly onDrift: DriftPolicy;
  readonly lockWaitMs: number;
  readonly lockTimeoutMs: number;
}

async function reconcileUnderLock(
  client: PoolClient,
  files: readonly MigrationFile[],
  settings: ReconcileSettings,
  run: ApplyRun,
): Promise<{
  history: MigrationHistory;
  refusal: HistoryRefusal | undefined;
  waitedMs: number;
}> {
  const { schemaName, onDrift } = settings;
  let history = reconcileMigrations(
    files,
    await readRecordedMigrations(client, schemaName),
  );
  const refusal = historyRefusal(history, files, onDrift);
  if (history.pending.length === 0 || refusal) {
    return { history, refusal, waitedMs: 0 };
  }
  run.pending = tags(history.pending);
  run.step = "Waiting for the migration lock";
  await prepareMigrationSession(client, run.reset);
  const waitedMs = await acquireMigrationLock(
    client,
    schemaName,
    settings.lockWaitMs,
  );
  run.locked = true;
  await client.query(`SET lock_timeout = '${settings.lockTimeoutMs}ms'`);
  run.reset.push("lock_timeout");
  run.step = "Reading the recorded migrations";
  history = reconcileMigrations(
    files,
    await readRecordedMigrations(client, schemaName),
  );
  return {
    history,
    refusal: historyRefusal(history, files, onDrift),
    waitedMs,
  };
}

async function adoptBaseline(
  client: QueryClient,
  options: ApplyMigrationsOptions,
  baseline: MigrationFile,
): Promise<boolean> {
  const state = await baselineState(client, options, baseline);
  if (state.kind === "partial") {
    throw new MigrationBaselineMismatchError(
      options.schemaName,
      state.problems,
    );
  }
  if (state.kind === "absent") return false;
  await inTransaction(client, async () => {
    await ensureJournalTable(client, options.schemaName);
    await recordMigration(client, options.schemaName, baseline);
  });
  return true;
}

export async function applyPendingMigrations(
  pool: Pick<Pool, "connect">,
  options: ApplyMigrationsOptions,
): Promise<ApplyMigrationsResult> {
  const journal = readJournal(options.migrationsFolder);
  if (!journal || journal.entries.length === 0) {
    return {
      applied: [],
      adopted: [],
      edited: [],
      unknownRecordedCount: 0,
      lockWaitMs: 0,
    };
  }
  const files = readMigrations(options.migrationsFolder, journal);
  const { schemaName } = options;
  const lockWaitMs = options.lockWaitMs ?? LOCK_WAIT_MS;
  const lockTimeoutMs = options.lockTimeoutMs ?? LOCK_TIMEOUT_MS;
  const onDrift = options.onDrift ?? "warn";

  let client: PoolClient;
  try {
    client = await pool.connect();
  } catch (error) {
    throw new MigrationApplyError({
      step: "Connecting to the database",
      cause: error,
    });
  }

  let discardSession: true | undefined;
  const run: ApplyRun = {
    step: "Reading the recorded migrations",
    locked: false,
    pending: [],
    reset: [],
    applied: [],
    adopted: [],
  };
  const failure = async (error: unknown): Promise<Error> => {
    if (
      error instanceof MigrationBaselineMismatchError ||
      error instanceof MigrationFilesError ||
      error instanceof MigrationHistoryError ||
      error instanceof MigrationJournalError
    ) {
      return error;
    }
    const code = sqlStateOf(error);
    let hint: string | undefined;
    if (error instanceof MigrationLockWaitError) {
      const holder = error.holder
        ? `Session ${error.holder}`
        : "Another session";
      hint = `${holder} held the migration lock for over ${duration(lockWaitMs)}. Deploy again once it finishes; if it is stuck, end it with pg_terminate_backend.`;
    } else if (code === LOCK_NOT_AVAILABLE) {
      hint = `Another session held a lock on a table this migration changes for over ${duration(lockTimeoutMs)}, ${TABLE_LOCK_ATTEMPTS} times. Deploy again once the long-running query or transaction finishes.`;
    } else if (code === INSUFFICIENT_PRIVILEGE) {
      const ownership = await schemaOwnership(client, schemaName).catch(
        () => undefined,
      );
      hint = ownershipHint(code, ownership);
    } else if (code && DATA_FAILURE_CLASSES.includes(code.slice(0, 2))) {
      hint =
        "It failed on rows already in the database, not on its SQL. Repair those rows, then apply the same migration again. " +
        "On the deploy branch, repair them as a role with the DATABRICKS_SUPERUSER membership, which someone with CAN USE on the Lakebase project creates, and deploy again.";
    }
    return new MigrationApplyError({
      step: run.step,
      failed: run.failed,
      pending: run.pending,
      applied: run.applied,
      adopted: run.adopted,
      hint,
      cause: error,
    });
  };
  const wrapped = async <T>(work: () => Promise<T>): Promise<T> => {
    try {
      return await work();
    } catch (error) {
      throw await failure(error);
    }
  };

  try {
    const { history, waitedMs } = await wrapped(async () => {
      const reconciled = await reconcileUnderLock(
        client,
        files,
        { schemaName, onDrift, lockWaitMs, lockTimeoutMs },
        run,
      );
      if (reconciled.refusal) {
        throw new MigrationHistoryError(schemaName, reconciled.refusal);
      }
      const { history } = reconciled;
      if (history.edited.length > 0) {
        logger.warn(
          "Migrations %s changed after schema %s applied them; the changes never run. Restore the files and put the change in a new migration.",
          tags(history.edited).join(", "),
          schemaName,
        );
      }
      if (history.unknown.length > 0) {
        logger.warn(
          "Schema %s recorded %d migration(s) that are not committed here. A newer release applied them, or their files were deleted.",
          schemaName,
          history.unknown.length,
        );
      }
      return reconciled;
    });

    const toApply = [...history.pending];
    run.pending = tags(toApply);
    const { beforeApply } = options;
    if (toApply.length > 0 && beforeApply) {
      run.step = "Checking for tables left in public";
      const refusal = await wrapped(() => beforeApply(client));
      if (refusal) throw refusal;
    }

    return await wrapped(async () => {
      const baseline = toApply[0];
      if (history.lastRecorded === null && baseline?.tag === BASELINE_TAG) {
        run.failed = BASELINE_TAG;
        if (await adoptBaseline(client, options, baseline)) {
          run.adopted.push(BASELINE_TAG);
          toApply.shift();
          run.pending.shift();
        }
      }

      for (const file of toApply) {
        run.failed = file.tag;
        const started = Date.now();
        // Migration SQL can change session state beyond the settings we reset.
        discardSession = true;
        await applyMigration(client, schemaName, file, lockTimeoutMs);
        run.applied.push(file.tag);
        run.pending.shift();
        logger.info(
          "Applied migration %s to schema %s in %dms",
          file.tag,
          schemaName,
          Date.now() - started,
        );
      }
      return {
        applied: run.applied,
        adopted: run.adopted,
        edited: tags(history.edited),
        unknownRecordedCount: history.unknown.length,
        lockWaitMs: waitedMs,
      };
    });
  } finally {
    await releaseMigrationClient(
      client,
      run.locked ? migrationLockKey(schemaName) : undefined,
      run.reset,
      discardSession,
    );
  }
}
