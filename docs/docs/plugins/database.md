---
sidebar_position: 5
---

# Database plugin

<!-- AUTO-GENERATED: stability-banner-start -->
:::warning Beta plugin
This plugin is currently **beta**. APIs may change between minor releases. Import from `@databricks/appkit/beta`. See [Plugin Stability Tiers](./stability.md).
:::
<!-- AUTO-GENERATED: stability-banner-end -->

Declare your tables in `config/database/schema.ts` and register `database()` to
get a typed database client for server code. To reach the database from the
browser, write named operations. Each operation declares its input, its output,
and who may call it, and the plugin serves it at
`/api/database/operations/<name>`. Without operations, the plugin serves no HTTP
endpoint.

:::caution[The service principal runs every query]
In a deployed Databricks App, the plugin connects to Lakebase as the app's service
principal for every caller. PostgreSQL sees one role, so it cannot tell users
apart and row-level security does not separate them. An operation's `authorize`
is the only check between a signed-in user and the rows its `execute` reads or
writes. Grant the service principal only the database permissions the app needs.
:::

## Basic usage

Configure a Lakebase `postgres` resource and its connection environment variables
as described in [Lakebase configuration](./lakebase.md#environment-variables).

Apps scaffolded with the Database plugin selected include an empty
`config/database/schema.ts`, so `database()` can start without requiring sample
tables. Replace the empty declaration with your tables once they exist in
PostgreSQL. The plugin creates and migrates tables only in a deployed app that
sets `APPKIT_DB_MIGRATE_ON_START=true`. That app applies the committed migrations
in `config/database/migrations` at startup, as its service principal. On your
own branch, `npx appkit db migrate` creates them instead (see
[Generate and apply migrations locally](#generate-and-apply-migrations-locally)). After any migrations, setup
checks that every declared table and column exists and fails if one is missing.

For local development, the PostgreSQL username is resolved from your Databricks
credentials when `PGUSER` and `DATABRICKS_CLIENT_ID` are absent. An explicitly
configured username takes precedence.

```ts
// config/database/schema.ts
import { defineSchema, fk, id, text, timestamp } from "@databricks/appkit/beta";

export const schema = defineSchema(({ table }) => {
  const notes = table("notes", {
    id: id(),
    author: text().notNull(),
    body: text().notNull(),
    created_at: timestamp({ withTimezone: true }).defaultNow().notNull(),
  });
  const note_events = table("note_events", {
    id: id(),
    note_id: fk(() => notes.id).notNull().onDelete("cascade"),
    action: text().notNull(),
  });
  return { notes, note_events };
});
```

```ts
// server/index.ts
import { createApp, server } from "@databricks/appkit";
import { database } from "@databricks/appkit/beta";

const appkit = await createApp({
  plugins: [server(), database()],
});

const latest = await appkit.database.notes
  .order({ created_at: "desc" })
  .limit(20)
  .toArray();
```

`appkit.database` has one client per declared table, plus `sql` and
`transaction`. Its reads and writes are typed from the generated
`shared/appkit-types/database.d.ts`. It runs as the service principal and checks
no authorization of its own.

When a query fails at runtime, a caller receives only a stable message such as
`Database operation failed`. The server log records the SQLSTATE and only
identifier-only messages for known missing-column or missing-table errors (for
example, `column notes.board_id does not exist`). Other driver messages, details,
and hints are omitted because they may contain row values.

Tables live in the Postgres schema `app` unless the second argument of
`defineSchema()` names another one, for example `{ schemaName: "public" }`. The
default is not `public` because the deployed app's service principal creates and
owns `app`, but has no `CREATE` privilege on `public`.

Give each app its own `schemaName`. Two apps bound to one database with the same
schema are unsupported. They would share the schema, its migration journal and
the migration lock, and the second app's service principal cannot change the
tables the first one owns.

### Apps with tables in `public`

Earlier releases put tables in `public` by default. An app that created its
tables there fails setup after the upgrade, and the error says the tables are in
`public`. With `APPKIT_DB_MIGRATE_ON_START=true`, startup refuses before any
migration runs when `defineSchema()` was given no `schemaName` and any declared
table exists in `public` but not in `app`, even if other tables have moved.
`npx appkit db migrate` refuses to apply on a dev branch in the same case. Otherwise the first
migration would create empty copies in `app`, the check would pass, and the app
would serve the empty tables. Keep the tables in `public` with:

```ts
export const schema = defineSchema(
  ({ table }) => ({
    notes: table("notes", { id: id(), body: text().notNull() }),
  }),
  { schemaName: "public" },
);
```

To use `app` instead, move the tables first
(`ALTER TABLE public.notes SET SCHEMA app`). When the tables in `public` belong
to another app, pass `{ schemaName: "app" }` explicitly and neither startup nor
`migrate` refuses.

When moving a table, update `database.sql` and `tx.sql` queries to name its
schema, for example `SELECT id FROM app.notes`. Unlike the typed table client,
these tags use the connection's `search_path`. An unqualified `FROM notes` can
still read `public.notes`, or fail if that table no longer exists.

Migrations applied on start into `public` also need
`GRANT CREATE ON SCHEMA public` to the app's service principal, because it does
not own `public`.

## Generate and apply migrations locally

:::note
`appkit db` is hidden from `appkit --help` while the database development flow is
in beta. Its logic ships in `@databricks/appkit/beta/database-tooling`, which
only the AppKit CLI of the same release imports. It has no semver guarantee.
:::

`npx appkit db migrate` compares `config/database/schema.ts` with the latest
committed snapshot. When they differ, it writes
`config/database/migrations/NNNN_migration.sql`. It regenerates
`shared/appkit-types/database.d.ts` and
`shared/appkit-types/database-operations.d.ts`, then applies pending migrations
to the branch `.env` names. Commit the migrations with `schema.ts`.

Migration generation refuses identifiers containing a double quote (`"`) and
PostgreSQL enum labels containing an apostrophe (`'`). drizzle-kit 0.31.10
does not quote them consistently. The check covers the current schema and the
previous snapshot, including names that a migration would remove. On refusal,
AppKit names the incompatible entry and leaves the migration history unchanged.

### Warnings about a generated migration

`migrate` prints a warning for each of two classes of statement in the
migration it wrote, and names the statements. One statement can be in both
classes.

Statements that break instances still running the previous release. Drops,
renames, type changes, `SET NOT NULL` and a new `NOT NULL` column without a
default are in this class. Those instances can still serve while the new one
migrates on start, and a code rollback does not undo a migration. Deploy code
that works with both the old and the new schema first, then this change in a
later deploy.

Statements that may fail on existing rows. `SET NOT NULL`, a new `NOT NULL`
column without a default, a type change, a new constraint (`UNIQUE`,
`PRIMARY KEY`, `CHECK`, `FOREIGN KEY` or `EXCLUDE`) and a unique index are in
this class. Postgres checks them against the rows already in the table. A new
dev branch has no rows, so they pass there and can fail on the deploy branch.
Test the migration on a branch that has a copy of the deploy branch's data
before you deploy.

`migrate` applies migrations only to your dev branch or to this checkout's
session branch. A session branch name includes a hash of the user who created
it, so a `.env` copied from another developer does not make their session branch
yours.

The development server and `appkit db` both select a working target from `.env`
when `LAKEBASE_ENDPOINT` names an AppKit dev or session branch. Set `PGHOST`,
`PGDATABASE` and `PGUSER` in the same file: missing values never come from an
attached database. The endpoint determines the project, the port defaults to
5432, and the connection requires certificate-verified TLS (`PGSSLMODE=require`).
The CLI also uses this rule when `NODE_ENV` is unset. Workspace credentials and
other settings keep normal shell-over-file precedence. A missing,
malformed or non-development endpoint does not enable this exception, and
production processes always keep the platform's values.

### Your branch's data

`npx appkit db init` creates your dev branch, or this checkout's session branch
with `--session`, as a fork of the branch `databricks.yml` deploys to, else of
the project's default branch, and points `.env` at it. A fork copies every row
of its source, production data included. `init` reads from the branch what its
app schema is. While the app's service principal still owns the schema, it is
the fork's untouched copy. `init` hands it to you, drops it and recreates it
from the committed migrations, so the branch starts without the copied rows.
A branch `init` forked in this run holds only what the fork copied, whoever
owns its schema. So a schema you already owned on the source is rebuilt too,
with no hand-off to make. Without `config/database/schema.ts`, `init` first
writes it and `0000_baseline.sql` from the fork's schema, then rebuilds the
schema from that baseline.

Before the hand-off, `init` inserts one row with the hash `appkit:fork-copy`
into the copied `__drizzle_migrations` journal. It writes the row only where
the migrator would record. That is a journal owned by your role, by a role it
inherits, or by the schema's owner, which is what a fork's copy has. A journal
another role owns could run that role's code as you through a trigger, a rule,
a default or a policy, so `init` leaves it alone. It then warns that it could
not mark the copy and rebuilds anyway. A copy with no journal gets the same
warning. If such a run stops before the rebuild finishes, the next `init` sees
a schema that looks like your working branch and keeps the copied rows. Run
`appkit db init --schema clean` then. Dropping the schema removes the row. A
run that stops between the hand-off and the drop leaves a schema you own whose
journal still carries that row, and the next `init`, from any checkout,
finishes the rebuild.

`appkit db migrate`, `appkit db introspect` and `appkit db seed` refuse a
schema that is still a copy. That is one the service principal still owns, with
no row yet, or one handed to you whose journal still carries the row. The message
says to run `appkit db init` to rebuild it, or `appkit db init --schema
migrate` (`introspect` for introspect) to keep the copied rows. Schema `public`
is never refused.

To keep the copied rows, pass `--schema migrate`, or `--schema introspect`.
`init` then hands the schema to you, removes the row, keeps the data, and says
where it came from. From then on the schema is your working branch. A plain
`init` migrates it and keeps the rows. `appkit db init --schema clean` drops
the app schema with everything in it and rebuilds it from the committed
migrations, after a confirmation or with `--yes`. On a branch an earlier run
created, a schema you own with no such row is your working branch. `init`
migrates it, or introspects it without `schema.ts`. A copy's rebuild asks
nothing, because `migrate` refuses a copy and a fresh fork holds only what it
copied, so none of your work can be on it. `--schema none` touches nothing.
The next plain `init` still rebuilds a copy the service principal owns. A fresh
fork of a schema you already owned looks like your working branch to that
later run, so run `appkit db init --schema clean` then.

In schema `public`, `init` and `clean` remove only the objects your role owns,
and `init` never hands `public` off or tags it. On a fork of the deploy branch
the app's service principal owns the tables, so `init` migrates the schema, the
tables stay with their rows, and the report lists them as kept.

### Branches `databricks.yml` deploys to

`migrate` never applies migrations to a branch that `databricks.yml` deploys to.
It reads every target, every `postgres` resource of every app, the
`postgres_branch` variable, and the files that `include:` names. It also reads
the variable values `databricks bundle` keeps for a target in
`.databricks/bundle/<target>/variable-overrides.json`. A branch named there
counts as well as the one `databricks.yml` names, because a deploy from this
checkout uses the file's value.

If a branch or database reference has no value in those files, `migrate` cannot
tell which branch the reference names. Examples are a target that leaves
`postgres_branch` unset and `${workspace.current_user.short_name}`. The same
holds for a `${var.…}` reference in place of an app's `resources` list, one of
its entries, or a `postgres` block, because the files do not say what it binds.
While any such reference exists, `migrate` applies migrations to no branch. The message names
the target and where the reference is. To continue, give the reference a value
in `databricks.yml`, or in the `variable-overrides.json` the message names. A
`variable-overrides.json` that is not a JSON object stops `migrate` too.

The check reads only this checkout's files. It does not see values passed at
deploy time with `--var` or `BUNDLE_VAR_*`, or resources defined in Python. It
protects branches from the CLI, and does not replace Lakebase permissions or
protected branches.

### One command at a time

While `migrate`, `introspect`, `clean` or `init` runs, it holds
`config/database/.appkit-db.lock`. A second `appkit db` command in the same
checkout fails and names the process that holds the lock. The lock goes when
the command finishes or exits. `init` holds it for its whole run, including the
clean and migrate it starts. `init --schema none` changes no migration history,
so it takes no lock.

A command stopped by a signal, such as SIGKILL, can leave the file behind. The
next command then names the holder. When that process no longer runs, the
message says the holder stopped. When its pid runs on this machine, the message
says to wait for it. A pid can also belong to an unrelated process, for example
after a reboot reused it. In either case, if no `appkit db` command runs in the
checkout, delete `config/database/.appkit-db.lock` and run the command again.
AppKit never deletes a lock it does not hold. Scaffolded apps list the file in
`.gitignore`.

## Schema discovery and overrides

During setup, `database()` loads the discovered routes registry's schema. Without
a registry, it loads the named `schema` export from `config/database/schema.ts`,
relative to the application's working directory.
The file must export a finalized `defineSchema()` result. Missing files, import
failures, and invalid exports fail setup before the plugin creates a connection
pool; they never fall back to an empty schema.

Without a compiled routes registry or an explicit schema, keep
`config/database/schema.ts` and its local imports in your deployment. The
plugin loads TypeScript through Jiti, so a plain Node production process does not
need a separate TypeScript loader. The schema module should only declare tables,
not connect to the database or start the app.

For a different layout, or a deployment that contains only a server bundle,
import the schema and pass it to the plugin:

```ts
import { schema } from "../config/database/schema";

database({ schema });
```

An explicit schema skips schema file discovery. Operations in
`server/database/routes/` still load unless `routes: false` disables them. They
still need `config/database/schema.ts`, because type generation and the
generated registry import it. With a different layout, re-export the schema
from that file:

```ts
// config/database/schema.ts
export { schema } from "../../server/db/schema";
```

With an explicit [`routes` registry](#serve-the-operations), a `schema` passed
beside it must be the same object the registry loads, or setup fails.

## Connection pool

The plugin keeps one pool of up to 105 connections, the whole direct-connection
budget of a 0.5 CU compute, the smallest size. Other pools on the same compute,
such as `lakebase()`, every replica of the app, and any other client share that
budget, so lower `max` until the sum fits. Larger computes allow more. Check
**Max Connections** in the compute's *Edit compute* drawer.

```ts
database({ pool: { max: 20, connectionTimeoutMillis: 5000 } });
```

Only `max`, `idleTimeoutMillis`, and `connectionTimeoutMillis` can be set.
When callers queue because every connection is in use, the plugin logs a
warning at most once a minute.

## Operations

An operation is one named database action that the browser may call. It
declares its HTTP method, its input and output schemas, an `authorize` rule,
and an `execute` function.

### Define an operation

Write operations in modules under `server/database/routes/`. Each exported
`defineOperation()` result is an operation, and other exports are ignored.

```ts
// server/database/routes/notes.ts
import { defineOperation } from "@databricks/appkit/beta";
import { z } from "zod";

import { noteAuthor, signedIn } from "../policies";

const note = z.object({ id: z.number(), author: z.string(), body: z.string() });

export const listNotes = defineOperation({
  name: "notes.list",
  method: "GET",
  input: z.object({ limit: z.number().int().max(100) }),
  output: z.array(note),
  authorize: signedIn,
  execute: ({ db, input }) =>
    db.notes.order({ created_at: "desc" }).limit(input.limit).toArray(),
});

export const createNote = defineOperation({
  name: "notes.create",
  method: "POST",
  input: z.object({ body: z.string().trim().min(1) }),
  output: note,
  authorize: signedIn,
  execute: ({ actor, db, input }) =>
    db.transaction(async (tx) => {
      const created = await tx.notes.create({ author: actor.id, body: input.body });
      await tx.note_events.create({ note_id: created.id, action: "created" });
      return created;
    }),
});

export const updateNote = defineOperation({
  name: "notes.update",
  method: "PATCH",
  input: z.object({ id: z.number().int(), body: z.string().trim().min(1) }),
  output: note,
  authorize: noteAuthor,
  execute: ({ db, input }) => db.notes.update(input.id, { body: input.body }),
});

export const deleteNote = defineOperation({
  name: "notes.delete",
  method: "DELETE",
  input: z.object({ id: z.number().int() }),
  authorize: noteAuthor,
  execute: async ({ db, input }) => {
    await db.notes.delete(input.id);
  },
});
```

| Field | Required | Meaning |
| --- | --- | --- |
| `name` | Yes | The name the browser calls, one URL segment. Parts of letters, digits, `_`, and `-`, each starting with a letter, joined by dots. At most 64 characters per part and 255 in total. `constructor` and `prototype` are reserved |
| `method` | Yes | `GET`, `POST`, `PATCH`, `PUT`, or `DELETE`. The operation answers only this method |
| `input` | No | A Zod schema for accepted parameters. Omit it for no parameters; callbacks receive `undefined` |
| `output` | No | A Zod schema for the answer. The plugin parses what `execute` returns and sends only that. Omit it for no body; `execute` returns nothing |
| `authorize` | Yes | A function or a [policy](#authorize-an-operation) that admits the caller |
| `execute` | Yes | Does the work and returns the answer |

Omitting `input` means the operation accepts no parameters. Declare a schema
whenever it needs an ID, filters, or write values. There is no input inferred
from the HTTP method or a table, and no need for `input: z.object({})` on lists.
Unexpected parameters are rejected before authorization; an empty object is
also accepted and normalized to `undefined`.

```ts
export const countNotes = defineOperation({
  name: "notes.count",
  method: "GET",
  output: z.number(),
  authorize: signedIn,
  execute: ({ db }) => db.notes.count(),
});
```

Omitting `output` means the operation answers no body, and the browser type of
its answer is `void`. Nothing infers a response from a table or the HTTP method:

| `execute` returns | Response |
| --- | --- |
| `undefined` | 204 with no body |
| `null` on `GET`, `PATCH`, or `PUT` | 404 |
| Anything else | 500. After a write the client reports `OUTCOME_UNKNOWN` |

Every operation that answers a body declares `output`, rows included. `z.object`
strips the keys it does not name, so the schema is the projection, and a column
stays out of the answer by not being named. Explicit input schemas control how
incoming values are validated and converted. Keep server-owned values, such as
the caller's identity, out of those schemas.

Every callback receives one context. `authorize`, a policy's `resource` lookup
and `allow`, and `execute` all see the same `actor`, `input`, `db`, and `appkit`:

| Field | Meaning |
| --- | --- |
| `actor` | The verified caller, `{ id, email? }`. See [Caller identity](#caller-identity) |
| `input` | The parsed input, or `undefined` when there is no input schema |
| `db` | The same client as `appkit.database` |
| `appkit` | Every plugin's exports, as `createApp` returns them |
| `resource` | In `allow` and `execute`, the value the policy's lookup loaded, otherwise `undefined` |

The context carries no request, headers, or user token. Use an explicit nullable
`output`, such as `z.object({ ... }).nullable()`, for a `GET` that may answer
`null` with status 200.

When a custom `output` declares literal values, such as `z.literal("ok")` or
`z.enum(["open", "closed"])`, a hand-written literal that `execute` returns
needs `as const`. Without it, TypeScript widens `"ok"` to `string`, and the
operation does not compile:

```ts
execute: async () => ({ status: "ok" }) as const,
```

### Authorize an operation

`authorize` runs after the plugin has verified the caller, and before `execute`.
A function receives the context without a resource:

```ts
authorize: ({ actor, input }) => input.owner === actor.id,
```

To share a rule between operations, define it once with `definePolicy`. A
policy with a `resource` function loads one value, such as the row the input
names. `allow` then decides with that value, and `execute` receives it as
`resource`:

```ts
// server/database/policies.ts
import { definePolicy, type PolicyContext } from "@databricks/appkit/beta";

/** Any signed-in user. Without one, the plugin has already answered 401. */
export const signedIn = definePolicy({ allow: () => true });

/** The note `input.id` names, for its author only. */
export const noteAuthor = definePolicy({
  resource: ({ db, input }: PolicyContext<{ readonly id: number }>) =>
    db.notes.find(input.id),
  allow: ({ actor, resource }) =>
    resource.author === actor.id ? true : { deny: "forbidden" },
});
```

The lookup receives the same context as every other callback, `actor`
included, and runs once per request. `execute` receives its value as
`resource`, so `execute: ({ resource }) => resource` answers without a second
query. A lookup can scope its query to the caller, so that another author's
note is a 404 rather than a 403:

```ts
/** The caller's own note, or nothing. */
export const ownNote = definePolicy({
  resource: ({ actor, db, input }: PolicyContext<{ readonly id: number }>) =>
    db.notes.where({ id: input.id, author: actor.id }).first(),
  allow: () => true,
});
```

Annotate the `resource` context with the input fields the policy reads. Any
operation whose input has those fields can use the policy, and one that lacks
them is a type error.

A policy's resource is a snapshot loaded before `execute`; it does not lock
the row or make a later write atomic. Enforce conditions that can change during
a write, such as a case remaining open or an account retaining its balance,
inside the write transaction using a locked read, a conditional write, or a
database constraint. Related writes and their audit record belong in the same
transaction. Use database-generated identifiers instead of `count() + 1` when
multiple callers can create records concurrently.

| The rule | The plugin answers |
| --- | --- |
| Returns `true` | Runs `execute`. Only the literal `true` admits |
| Returns `false` | 403, or 404 for a resource policy |
| Returns `{ deny: "forbidden" }` | 403 |
| Returns `{ deny: "not-found" }` | 404 |
| `resource` returns `null` or `undefined` | 404, and `allow` does not run |
| Throws because the database is unavailable or failed unexpectedly | 503 when the failure is temporary, otherwise 500 |
| Throws anything else, a database permission error included | 403, or 404 for a resource policy |

A missing record answers 404 before `allow` runs. While the database is failing,
a policy whose queries run only for an existing record answers 503 or 500 for
that record, so it can reveal that the record exists.

A denial may carry a `reason` for your own tests. The plugin never sends it or
logs it. `execute` runs at most once, and only after `authorize` admitted.

### Serve the operations

The AppKit Vite plugin and `appkit generate-types` find the modules directly in
`server/database/routes/`, except `*.test.ts`, `*.d.ts`, and `*.gen.ts` files
and names that start with `.`. Both import every module to read its
declarations, so a module must not open a connection or start a timer when it
is imported: an open handle keeps `vite build` from exiting. The Vite plugin
runs when the dev server starts, and whenever a file in `config/database/` or
`server/database/routes/` changes. Both write two files:

- `server/database/routes.gen.ts`, the registry: the schema and each routes
  module, loaded lazily.
- `shared/appkit-types/database-operations.d.ts`, the browser contract: each
  operation's method and the JSON types of its input and output.

Commit both. The plugin discovers the registry automatically:

```ts
// server/index.ts
import { createApp, server } from "@databricks/appkit";
import { database } from "@databricks/appkit/beta";

await createApp({
  plugins: [server(), database()],
});
```

There are three ways to configure operation discovery:

```ts
database(); // discover server/database/routes/ through routes.gen.ts
database({ routes: false }); // server-side database access only
database({ routes: customRoutes }); // use an explicit registry instead
```

Without any routes, the plugin serves no HTTP endpoint. Outside development,
if the directory exists but its generated registry is missing, setup fails with instructions to run
`appkit generate-types`.

An app with a declared database schema gets an empty registry and empty operation
contracts before its first operation. In the standard `pnpm dev` workflow, setup
regenerates the source registry before loading it, and `tsx watch` tracks its
imports. Saving an operation, policy, schema, or shared DTO under
`server/database/` or `config/database/` updates the generated contracts and
reloads the backend. Adding or removing the first or last operation works the
same way. Generated files do not trigger their own type-generation pass.
Production startup never runs generation.

The standard `appkitServerConfig()` server build includes the generated
registry, schema, and operation modules automatically. Plain Node loads the
compiled registry beside the server entry, such as `dist/database/routes.gen.js`,
without TypeScript sources. A custom server build must include the registry as
an entry beside its server, using the same file extension, or import it and pass
it explicitly with `database({ routes: databaseRoutes })`.

Setup loads every listed module and validates each operation before the plugin
opens a connection. A malformed declaration or a repeated name fails setup. An
operation without `authorize` is not served; setup logs a warning that names
its file and export. When `NODE_ENV` is `production`, the Vite plugin and
`appkit generate-types` fail generation on such an operation under
`server/database/routes/` instead. The template's build runs
`NODE_ENV=production appkit generate-types --wait`, and a custom build that
calls the command sets `NODE_ENV` the same way. A module listed only in an
explicit registry is checked by setup alone. With `routes: false`, the plugin
registers no HTTP endpoint.

An explicit schema must have an exact JSON type. Strings, numbers, booleans,
`null`, literals, enums, arrays, objects, records with string keys, unions, and
`z.unknown()` qualify, including their optional, nullable, and default forms. A
schema without one, such as `z.date()`, `z.tuple()`, `z.json()`, a transform, or
an input that coerces or preprocesses its value, fails generation with a message
that names the operation.

### Endpoints

Each operation answers one method at `/api/database/operations/<name>`:

- A `GET` carries its input as one URL-encoded JSON parameter:
  `/api/database/operations/notes.list?input=%7B%22limit%22%3A20%7D`. The query
  string is limited to 8 KiB.
- Other methods take a JSON body of at most 1 MiB, and no query parameters.
- An answer is at most 5 MiB of JSON. A larger answer, or one that does not
  match `output`, answers 500 and logs a warning that names the operation and
  the reason, without the value.
- A success answers 200, or 201 for `POST`. An operation without `output`
  answers 204 with no body.
- An unknown name, or a method the operation does not declare, answers 404.
- A browser request from another origin answers 403, before the plugin asks the
  workspace who sent it. A write must carry `Origin` or `Sec-Fetch-Site`, as
  every browser sends, so a script that calls a write sends the app's origin.
- Without a verified caller, every request answers 401, before the plugin reads
  its input.
- Every response carries `Cache-Control: no-store`.

A failure answers `{ "error": "<stable message>" }`. An input that fails its
schema also carries `details`, a list of `{ path, message }` pairs that name the
input field without its value. Paths include declared property names and array
indices; dictionary keys and unknown fields are not echoed. Messages use stable
descriptions such as `Must not be empty` or `Invalid format`, rather than raw
Zod or custom refinement messages. A form can associate these details with its
fields without displaying submitted values from an error.

### Caller identity

The plugin identifies the caller of every request, and selects how once, from
the deployment:

- In Databricks Apps (`DATABRICKS_APP_NAME` is set and `NODE_ENV` is not
  `development`), or in an App Builder preview (`DATABRICKS_APP_NAME` is set
  and `DATABRICKS_APPS_AGENTIC_MODE=true`), the user token the proxy forwards
  is checked with the workspace. A rejected token, an inactive user, or a service principal answers
  401. When the workspace refuses the check with 403, the plugin also logs a
  warning, because the app's user authorization usually lacks a scope. The
  forwarded user and email headers are not trusted. A verified token is
  reused for 30 seconds, and concurrent requests with one token share one check,
  so a user removed from the workspace can keep access for up to 30 seconds.
- In local development (`NODE_ENV=development`, with `DATABRICKS_TOKEN` or
  `DATABRICKS_CONFIG_PROFILE`), the caller is the developer those credentials
  sign in. Only same-origin requests to a loopback address are accepted. Set
  `APPKIT_DEV_OBO=false` to turn this off.
- Anywhere else, every operation answers 401, and setup logs a warning.

`actor.id` is the workspace user ID, and `actor.email` is the user name when the
workspace reports one. The user's token is never used for the database
connection.

## Transactions

A root write outside `database.transaction()` uses the connection pool directly.
Related writes belong in one explicit transaction. The callback receives a
transaction client with the same entity methods and `sql` tag. A later
`transaction()` call inside that callback joins the open transaction instead of
opening another one. A root write made while the callback is running also joins
it, and keeps the predicate from the query that issued the write. A read or an
`sql` call made on the root client does not join.

The `notes.create` operation above writes a note and its event this way. If the
event cannot be written, the note is not written either, and the caller
receives the failure.

The callback commits when it returns and rolls back when it throws. A thrown
`DatabaseValidationError` keeps its identity. Any other thrown error becomes an
opaque transaction failure. The transaction does not cover writes through other
plugins or external services.

`update()` returns `null` and `delete()` returns `false` when no row matches.
Those results do not abort the caller's transaction. A later write in the same
callback can still commit.

Await every database call inside the callback. The callback has a 30-second
deadline and one shared budget. That budget counts entity writes and `tx.sql`
statements. It does not count reads. The 101st counted operation rejects the
transaction. PostgreSQL also enforces a 30-second `statement_timeout` and a
30-second `idle_in_transaction_session_timeout`.

The callback deadline does not cancel arbitrary JavaScript, HTTP requests, or
other external side effects. Avoid starting external work that needs the
database rollback to undo it.

## Private columns

A column declared with `.private()` stays on the server. Default reads leave it
out of the rows the trusted client returns, and server code, including
`execute`, can still select, read, and write it. It does not sanitize an
operation's `output`. The output schema alone decides what is sent, so list the
public fields you mean to send, nested objects included. `.passthrough()`,
`z.record`, `z.any()`, `z.unknown()`, a transform, or naming a private field
sends whatever `execute` returns. For example, `execute` can store the caller's
email from `actor.email` in a private column that no input accepts and no
output names.

## Browser client (beta)

`@databricks/appkit-ui/js/beta` provides `databaseApi`, which calls an
operation by name:

```ts
import { databaseApi } from "@databricks/appkit-ui/js/beta";

const count = await databaseApi.execute("notes.count");
const notes = await databaseApi.execute("notes.list", { limit: 20 });
await databaseApi.execute("notes.update", { id: 7, body: "Shipped" });
```

Names, inputs, and outputs are typed from
`shared/appkit-types/database-operations.d.ts`, so include it in the client's
TypeScript project. The URL and method come from what the server published in
the page, so a name the server does not serve fails with `NOT_EXPOSED` and
sends no request. A failed call rejects with a [`DatabaseApiError`](#errors).
An optional third argument, `{ signal }`, cancels the request, and the promise
then rejects with the abort reason. Cancelling a write does not undo it if the
server already committed it. For an operation without parameters, call
`execute(name)` or `useDatabaseQuery(name)`, and `mutate()` for a mutation.
Pass `undefined` in the input position when supplying request or query options.

## React hooks (beta)

`@databricks/appkit-ui/react/beta` provides one hook for `GET` operations and
one for every other method. Both take an operation name and are typed from the
same generated file as `databaseApi`.

### Read

```tsx
import { useDatabaseQuery } from "@databricks/appkit-ui/react/beta";

function Notes() {
  const notes = useDatabaseQuery("notes.list", { limit: 20 });

  if (notes.error) return <p>{notes.error.message}</p>;
  return (
    <ul>
      {notes.data?.map((note) => (
        <li key={note.id}>{note.body}</li>
      ))}
    </ul>
  );
}
```

`useDatabaseQuery(name, input, options?)` returns `data`, `isLoading`, `error`,
and `refetch()`. `data` is `undefined` until the first answer arrives. Pass
`{ enabled: false }` to hold the request, for example until a value the input
needs has loaded.

For dependent queries, pass `skipToken` until the complete typed input exists:

```tsx
import { skipToken, useDatabaseQuery } from "@databricks/appkit-ui/react/beta";

const alert = useDatabaseQuery(
  "alerts.get",
  selectedId === null ? skipToken : { id: selectedId },
);
```

A skipped query has no data or error, is not loading, and `refetch()` does
nothing. Switching to `skipToken` aborts an in-flight read and ignores its late
answer. `skipToken` is accepted only by the query hook; client calls and
mutations still require their declared payloads.

- An equal input on a later render keeps the request in flight. A new input
  aborts it and clears `data` and `error`.
- `refetch()` sends the request again and keeps `data` visible while it loads.
- Each hook sends its own request. Nothing is shared or cached between hooks,
  and unmounting aborts the request.

### Write

```tsx
import { useState } from "react";
import { useDatabaseMutation } from "@databricks/appkit-ui/react/beta";

function AddNote() {
  const createNote = useDatabaseMutation("notes.create");
  const [body, setBody] = useState("");

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const { error } = await createNote.mutate({ body });
    if (error === null) setBody("");
  }

  return (
    <form onSubmit={submit}>
      <input value={body} onChange={(event) => setBody(event.target.value)} />
      <button disabled={createNote.isLoading}>Add</button>
      {createNote.error && <p>{createNote.error.message}</p>}
    </form>
  );
}
```

`useDatabaseMutation(name)` sends nothing until you call `mutate(input)`. It
returns `mutate`, `data`, `isLoading`, `error`, and `reset()`.

- `mutate` resolves `{ data, error }`, where `error` is `null` exactly when the
  write succeeded. It never rejects, so a handler needs no `try/catch`.
- A write is never retried and never aborted, even when its component
  unmounts, because the server may have committed it.
- A successful write restarts every mounted `useDatabaseQuery`, which keeps its
  `data` visible while it reloads. An operation can change any row, so every
  query restarts.
- Only the latest call updates `data`, `isLoading`, and `error`. `reset()`
  returns the hook to idle.
- Changing the operation name returns the hook to idle too. Earlier writes
  finish and refresh queries, but their results never populate the newly
  selected operation, including when switching back to the original name.
- Writes are not queued or deduplicated. Disable the submit control while
  `isLoading`.

Use the query and mutation hooks for database state rendered by React. They
handle input changes, session changes, cancellation of reads, and refresh after
writes. Use `databaseApi.execute()` for imperative callers; a response stored
in your own component state needs its own request-identity and refresh handling.

### Session changes

Every answer names its caller. When an answer shows that a different user is
signed in, that someone signed in after a 401, or a 401 shows that the session
ended, every query drops its data and asks again, and every mutation returns to
idle. The page's first answer only records who is signed in. An answer that arrives
afterwards for the earlier caller fails with `SESSION_CHANGED` instead of
showing that caller's data.

## Errors

A `DatabaseApiError` has a stable `code`, the HTTP `status`, a `message`, and
`details`. Branch on `code` rather than `message`.

| `code` | `status` | Meaning |
| --- | --- | --- |
| `NOT_EXPOSED` | `null` | The server does not serve this operation, or the hook takes another kind. Nothing was sent |
| `UNAUTHENTICATED` | 401 | No verified caller |
| `INVALID_REQUEST` | 400 or `null` | The input failed its schema. `null` when the client could not encode it and sent nothing |
| `FORBIDDEN` | 403 | `authorize` refused, the request came from another origin, a write carried no origin, or the database refused |
| `NOT_FOUND` | 404 | No such operation for this method, a resource policy found nothing, or `execute` answered `null` on a `GET`, `PATCH`, or `PUT` with no `output` or an `output` that rejects `null`. An `output` that accepts `null` answers 200 |
| `CONFLICT` | 409 | A constraint rejected the change |
| `PAYLOAD_TOO_LARGE` | 413 | The request body exceeded its limit |
| `UNSUPPORTED_MEDIA_TYPE` | 415 | The request body was not JSON |
| `VALIDATION_FAILED` | 422 | A value failed the schema's validation |
| `TRANSIENT` | 503 or `null` | Temporarily unavailable, or a read received no response |
| `SESSION_CHANGED` | `null` | The answer belongs to an earlier session. A write may have completed |
| `OUTCOME_UNKNOWN` | 5xx, `null`, or a successful status | A write may have committed without a usable answer, for example when it failed after `execute` ran or a proxy answered it with a server error. Check before retrying |
| `INTERNAL` | 500 or other | Any other failure |

## API reference

- [`database`](../api/appkit/Function.database.md)
- [`IDatabaseConfig`](../api/appkit/TypeAlias.IDatabaseConfig.md)
