import { createHash } from "node:crypto";
import http, { type Server } from "node:http";
import { inspect } from "node:util";

import { context, SpanKind, trace } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import {
  BasicTracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from "@opentelemetry/sdk-trace-base";
import { mockServiceContext } from "@tools/test-helpers";
import express from "express";
import { disable as disableDebug, enable as enableDebug } from "obug";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import { z } from "zod";

import { DatabasePluginError } from "../../../database/errors";
import {
  bigint,
  defineSchema,
  fk,
  id,
  text,
} from "../../../database/schema-builder";
import { DatabaseValidationError } from "../../../errors";
import { TelemetryManager } from "../../../telemetry";
import type { ITelemetry } from "../../../telemetry";

const mocks = vi.hoisted(() => ({
  initializeLakebasePool: vi.fn(),
  createDrizzleDb: vi.fn(),
  createDrizzleDataPath: vi.fn(),
}));

vi.mock("../../../connectors/lakebase", () => ({
  initializeLakebasePool: mocks.initializeLakebasePool,
}));
vi.mock("../../../database/runtime/engine/drizzle-data-path", () => ({
  createDrizzleDb: mocks.createDrizzleDb,
  createDrizzleDataPath: mocks.createDrizzleDataPath,
}));
vi.mock("../schema-check", () => ({
  assertSchemaMatchesDatabase: async () => undefined,
}));

import { DatabasePlugin } from "../database";
import { MAX_RESPONSE_BYTES } from "../defaults";
import {
  type ActorResolver,
  createActorResolver,
  selectActorBoundary,
} from "../operation-actor";
import { validateOperationMetadata } from "../operation-metadata";
import { createOperationHandler, OPERATIONS_PATH } from "../operation-runtime";
import { defineOperation, definePolicy } from "../operations";
import {
  close,
  listen,
  memoryDatabase,
  type Reply,
  SENTINEL,
  send,
  startWorkspace,
  stringify,
} from "./operation-edges";

// The package has no generated registry, so these calls take the untyped JS path.
const define = defineOperation as unknown as (
  definition: Record<string, unknown>,
) => unknown;
const policy = definePolicy as unknown as (
  definition: Record<string, unknown>,
) => unknown;
type Ctx = {
  actor: { id: string; email?: string };
  db: Record<string, any>;
  input: any;
  resource?: any;
};

const ADA = { id: SENTINEL.actorId, email: SENTINEL.email };

const schema = defineSchema((builder) => {
  const notes = builder.table("notes", {
    id: id(),
    title: text().notNull(),
    ownerId: text(),
    views: bigint(),
    secret: text().private(),
  });
  const events = builder.table("events", {
    id: id(),
    noteId: fk(() => notes.id).notNull(),
    action: text().notNull(),
  });
  const tags = builder.table("tags", { label: text().notNull() });
  const stamps = builder.table("stamps", { id: id() });
  return { notes, events, tags, stamps };
});

const exporter = new InMemorySpanExporter();
const provider = new BasicTracerProvider({
  spanProcessors: [new SimpleSpanProcessor(exporter)],
});
let workspace: Awaited<ReturnType<typeof startWorkspace>>;
let serviceContext: Awaited<ReturnType<typeof mockServiceContext>>;
const servers: Server[] = [];
let logs: string[];

beforeAll(async () => {
  context.setGlobalContextManager(
    new AsyncLocalStorageContextManager().enable(),
  );
  trace.setGlobalTracerProvider(provider);
  workspace = await startWorkspace();
});

afterAll(async () => {
  await workspace.close();
  trace.disable();
  context.disable();
});

beforeEach(async () => {
  mocks.initializeLakebasePool.mockReset();
  mocks.createDrizzleDb.mockReset();
  mocks.createDrizzleDataPath.mockReset();
  serviceContext = await mockServiceContext({ workspaceId: "12345" });
  workspace.authorizations.length = 0;
  exporter.reset();
  logs = [];
  for (const level of ["log", "info", "warn", "error"] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logs.push(
        args
          .map((arg) =>
            typeof arg === "string" ? arg : inspect(arg, { depth: 6 }),
          )
          .join(" "),
      );
    });
  }
});

afterEach(async () => {
  vi.restoreAllMocks();
  serviceContext.restore();
  await Promise.all(servers.splice(0).map(close));
});

/** Boot a real DatabasePlugin over the fake edge and serve operations over real HTTP. */
async function boot(
  operations: unknown[],
  options: { resolveActor?: ActorResolver; parseAllBodies?: boolean } = {},
) {
  const database = memoryDatabase(Object.keys(schema.$tables));
  mocks.initializeLakebasePool.mockResolvedValue({
    connect: async () => undefined,
    end: async () => undefined,
  });
  mocks.createDrizzleDb.mockReturnValue({});
  mocks.createDrizzleDataPath.mockReturnValue(database.path);
  const plugin = new DatabasePlugin({ schema });
  const telemetry: ITelemetry = TelemetryManager.getProvider("database");
  (plugin as unknown as { telemetry: ITelemetry }).telemetry = telemetry;
  await plugin.setup();

  const located = operations.map((value, index) => ({
    file: "server/database/routes/notes.ts",
    exportName: `operation${index}`,
    value,
  }));
  const validated = validateOperationMetadata(located);
  expect(validated.skipped).toEqual([]);
  expect(validated.errors).toEqual([]);

  const app = express();
  // The server plugin's global parser must skip the operation namespace.
  app.use(
    express.json({
      type: (req) =>
        options.parseAllBodies === true ||
        !req.url?.startsWith("/api/database/operations"),
    }),
  );
  const router = express.Router();
  router.use(
    OPERATIONS_PATH,
    createOperationHandler({
      operations: validated.operations,
      resolveActor:
        options.resolveActor ??
        createActorResolver({ kind: "apps", host: workspace.url }),
      services: () => {
        const db = plugin.exports();
        return { db, appkit: { database: db } };
      },
      telemetry,
    }),
  );
  app.use("/api/database", router);
  const server = http.createServer(app);
  servers.push(server);
  const url = await listen(server);
  const sameOrigin = { origin: new URL(url).origin };
  const browserHeaders = (method: string, headers: Record<string, string>) =>
    method === "GET" || method === "HEAD"
      ? headers
      : { ...sameOrigin, ...headers };

  const call = (
    method: string,
    name: string,
    input?: unknown,
    headers: Record<string, string> = {},
  ): Promise<Reply> => {
    const target = new URL(`/api/database/operations/${name}`, url);
    const sent = browserHeaders(method, headers);
    if (method === "GET" || method === "HEAD") {
      if (input !== undefined) {
        target.searchParams.set("input", JSON.stringify(input));
      }
      return send(target.href, { method, headers: sent });
    }
    return send(target.href, {
      method,
      headers: { "content-type": "application/json", ...sent },
      body: input === undefined ? undefined : JSON.stringify(input),
    });
  };
  return {
    url,
    sameOrigin,
    database,
    db: () => plugin.exports() as any,
    call,
  };
}

const asAda = { "x-forwarded-access-token": SENTINEL.token };
const wireBigint = z.union([z.string(), z.number()]).transform(BigInt);
const noteOutput = z.object({
  id: z.number(),
  title: z.string(),
  ownerId: z.string().nullable(),
  views: z.bigint().transform(String).nullable(),
});
const discriminator = (actorId: string) =>
  createHash("sha256").update(`${workspace.url}\0${actorId}`).digest("hex");
const json = (reply: Reply) => JSON.parse(reply.body);

/** A GET whose resource policy reads the note and admits only its owner. */
function ownedNoteGet(
  spies = { lookup: vi.fn(), allow: vi.fn(), execute: vi.fn() },
) {
  return {
    spies,
    operation: define({
      name: "notes.get",
      method: "GET",
      input: z.object({ id: z.number().int() }).strict(),
      output: noteOutput,
      authorize: policy({
        resource: (ctx: Ctx) => {
          spies.lookup(ctx);
          return ctx.db.notes.find(ctx.input.id);
        },
        allow: (ctx: Ctx) => {
          spies.allow(ctx);
          return ctx.resource.ownerId === ctx.actor.id;
        },
      }),
      execute: (ctx: Ctx) => {
        spies.execute(ctx);
        return { ...ctx.resource, events: [{ id: 9, action: "hidden" }] };
      },
    }),
  };
}

async function seedNote(db: any, values: Record<string, unknown> = {}) {
  return db.notes.create({
    title: SENTINEL.row,
    ownerId: SENTINEL.actorId,
    views: 9007199254740993n,
    secret: SENTINEL.row,
    ...values,
  });
}

/** A GET that answers with the verified actor's id and touches no table. */
const whoami = define({
  name: "me.get",
  method: "GET",
  output: z.object({ id: z.string() }),
  authorize: () => true,
  execute: ({ actor }: Ctx) => ({ id: actor.id }),
});

describe("authentication comes first", () => {
  test("Builder preview uses the gateway user even without a scoped token", async () => {
    const app = await boot([whoami], {
      resolveActor: createActorResolver(
        selectActorBoundary(workspace.url, {
          NODE_ENV: "development",
          DATABRICKS_APP_NAME: "notes",
          DATABRICKS_APPS_AGENTIC_MODE: "true",
          APPKIT_DEV_OBO: "false",
        }),
      ),
    });
    const user = { "x-forwarded-user": "789@12345" };
    for (const headers of [
      user,
      { "x-forwarded-user": "789" },
      { ...user, "x-forwarded-access-token": "token-unscoped" },
    ]) {
      const reply = await app.call("GET", "me.get", undefined, headers);
      expect(reply.status).toBe(200);
      expect(json(reply)).toEqual({ id: "789" });
      expect(reply.headers["x-appkit-database-actor"]).toBe(
        discriminator("789"),
      );
    }
    expect(workspace.authorizations).toEqual([]);
  });

  test("a deployed app accepts the gateway user as {id}@{workspaceId} or a bare {id}, never asking the workspace", async () => {
    const app = await boot([whoami], {
      resolveActor: createActorResolver(
        selectActorBoundary(workspace.url, {
          NODE_ENV: "production",
          DATABRICKS_APP_NAME: "notes",
        }),
      ),
    });
    for (const [user, id] of [
      ["789@12345", "789"],
      ["1234567890123456", "1234567890123456"],
      ["9223372036854775807", "9223372036854775807"],
      ["9223372036854775807@12345", "9223372036854775807"],
    ]) {
      const reply = await app.call("GET", "me.get", undefined, {
        "x-forwarded-user": user,
      });
      expect(reply.status).toBe(200);
      expect(json(reply)).toEqual({ id });
      expect(reply.headers["x-appkit-database-actor"]).toBe(discriminator(id));
    }
    expect(workspace.authorizations).toEqual([]);
  });

  test("a gateway user must be one canonical ID of this workspace, and a token is verified only when it does not match", async () => {
    const app = await boot([whoami], {
      resolveActor: createActorResolver(
        selectActorBoundary(workspace.url, {
          NODE_ENV: "development",
          DATABRICKS_APP_NAME: "notes",
          DATABRICKS_APPS_AGENTIC_MODE: "true",
          APPKIT_DEV_OBO: "false",
        }),
      ),
    });
    const rejectedHeaders: Record<string, string>[] = [
      {},
      { "x-forwarded-email": SENTINEL.email },
      { "x-forwarded-user": "789@54321" },
      { "x-forwarded-user": "789@12345, 456@12345" },
      { "x-forwarded-user": "789, 456" },
      { "x-forwarded-user": "789@12345@12345" },
      { "x-forwarded-user": "0" },
      { "x-forwarded-user": "0@12345" },
      { "x-forwarded-user": "" },
      { "x-forwarded-user": "0789" },
      { "x-forwarded-user": "0789@12345" },
      { "x-forwarded-user": "9223372036854775808" },
      { "x-forwarded-user": "9223372036854775808@12345" },
      { "x-forwarded-user": "12345678901234567890" },
      { "x-forwarded-user": "-1" },
      { "x-forwarded-user": "789@" },
      { "x-forwarded-user": "ada@example.com" },
      { "x-forwarded-user": SENTINEL.actorId },
      {
        "x-forwarded-user": SENTINEL.actorId,
        "x-forwarded-email": SENTINEL.email,
      },
      { "x-forwarded-access-token": "token-forged" },
      { "x-forwarded-access-token": "token-sp" },
    ];
    for (const headers of rejectedHeaders) {
      expect((await app.call("GET", "me.get", undefined, headers)).status).toBe(
        401,
      );
    }
    const repeated = await send(`${app.url}/api/database/operations/me.get`, {
      headers: { "x-forwarded-user": ["789", "456@12345"] },
    });
    expect(repeated.status).toBe(401);
    // Only the two requests that carried a token reached the workspace.
    expect(workspace.authorizations).toEqual([
      "Bearer token-forged",
      "Bearer token-sp",
    ]);

    workspace.authorizations.length = 0;
    for (const user of [
      "ada@example.com",
      "789@54321",
      "0",
      "9223372036854775808",
      "789, 456",
    ]) {
      const reply = await app.call("GET", "me.get", undefined, {
        ...asAda,
        "x-forwarded-user": user,
        "x-forwarded-email": "forged@example.com",
      });
      expect(reply.status).toBe(200);
      expect(json(reply)).toEqual({ id: SENTINEL.actorId });
    }
    expect(workspace.authorizations).toHaveLength(1);
    expect(workspace.authorizations[0]).toBe(`Bearer ${SENTINEL.token}`);
  });

  test("answers 401 before reading input, loading, or executing when no verified token arrives", async () => {
    const get = ownedNoteGet();
    const create = vi.fn();
    const app = await boot([
      get.operation,
      define({
        name: "notes.create",
        method: "POST",
        input: z.object({ title: z.string() }).strict(),
        authorize: () => true,
        execute: create,
      }),
    ]);
    const forged = {
      "x-forwarded-user": SENTINEL.actorId,
      "x-forwarded-email": SENTINEL.email,
    };

    const replies = [
      await send(
        `${app.url}/api/database/operations/notes.get?input=%7Bnot-json`,
        {
          headers: forged,
        },
      ),
      await send(`${app.url}/api/database/operations/notes.create`, {
        method: "POST",
        headers: {
          ...forged,
          ...app.sameOrigin,
          "content-type": "application/json",
        },
        body: "{not json",
      }),
      await app.call("GET", "missing.op", { id: 1 }, forged),
      await app.call(
        "GET",
        "notes.get",
        { id: 1 },
        {
          "x-forwarded-access-token": "token-forged",
        },
      ),
      await app.call(
        "GET",
        "notes.get",
        { id: 1 },
        {
          "x-forwarded-access-token": "token-sp",
        },
      ),
    ];

    for (const reply of replies) {
      expect(reply.status).toBe(401);
      expect(json(reply)).toEqual({
        error: "Database request is not authenticated",
      });
      expect(reply.headers["cache-control"]).toBe("no-store");
      expect(reply.headers["x-appkit-database-actor"]).toBeUndefined();
    }
    expect(get.spies.lookup).not.toHaveBeenCalled();
    expect(get.spies.execute).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
    // Only the two requests that carried a token reached the workspace.
    expect(workspace.authorizations).toEqual([
      "Bearer token-forged",
      "Bearer token-sp",
    ]);
  });

  test("verifies only the forwarded token, never the service principal's credential", async () => {
    vi.stubEnv("DATABRICKS_TOKEN", "service-principal-token");
    vi.stubEnv("DATABRICKS_CLIENT_ID", "service-client");
    vi.stubEnv("DATABRICKS_CLIENT_SECRET", "service-secret");
    const get = ownedNoteGet();
    const app = await boot([get.operation]);
    const note = await seedNote(app.db());

    const reply = await app.call("GET", "notes.get", { id: note.id }, asAda);
    vi.unstubAllEnvs();

    expect(reply.status).toBe(200);
    expect(workspace.authorizations).toEqual([`Bearer ${SENTINEL.token}`]);
  });

  test("answers 503 without an actor when the workspace cannot verify the caller", async () => {
    const get = ownedNoteGet();
    const app = await boot([get.operation]);

    const reply = await app.call(
      "GET",
      "notes.get",
      { id: 1 },
      {
        "x-forwarded-access-token": "token-outage",
      },
    );

    expect(reply.status).toBe(503);
    expect(reply.headers["x-appkit-database-actor"]).toBeUndefined();
    expect(get.spies.lookup).not.toHaveBeenCalled();
  });

  test("tags each authenticated response with a stable per-actor discriminator", async () => {
    const get = ownedNoteGet();
    const app = await boot([get.operation]);
    const note = await seedNote(app.db());

    const first = await app.call("GET", "notes.get", { id: note.id }, asAda);
    const again = await app.call("GET", "notes.get", { id: note.id }, asAda);
    const bob = await app.call(
      "GET",
      "notes.get",
      { id: note.id },
      {
        "x-forwarded-access-token": "token-bob",
      },
    );

    expect(first.status).toBe(200);
    expect(first.headers["x-appkit-database-actor"]).toBe(
      discriminator(SENTINEL.actorId),
    );
    expect(again.headers["x-appkit-database-actor"]).toBe(
      first.headers["x-appkit-database-actor"],
    );
    // Bob is authenticated but does not own the note: an opaque 404, his own tag.
    expect(bob.status).toBe(404);
    expect(bob.headers["x-appkit-database-actor"]).toBe(
      discriminator("bob-2002"),
    );
    expect(get.spies.execute).toHaveBeenCalledTimes(2);
  });

  test("verifies a token once per 30 s and shares one in-flight check", async () => {
    let now = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const app = await boot([whoami]);
    const asHeld = { "x-forwarded-access-token": "token-held" };
    const release = workspace.hold();

    const parallel = Promise.all(
      Array.from({ length: 5 }, () =>
        app.call("GET", "me.get", undefined, asHeld),
      ),
    );
    await vi.waitFor(() => expect(workspace.authorizations).not.toEqual([]));
    release();
    const replies = await parallel;

    expect(replies.map((reply) => reply.status)).toEqual([
      200, 200, 200, 200, 200,
    ]);
    expect(replies.map(json)).toEqual(Array(5).fill({ id: "held-5005" }));
    expect(workspace.authorizations).toEqual(["Bearer token-held"]);

    now += 29_999;
    const warm = await app.call("GET", "me.get", undefined, asHeld);
    expect([warm.status, workspace.authorizations.length]).toEqual([200, 1]);

    now += 1;
    const expired = await app.call("GET", "me.get", undefined, asHeld);
    expect([expired.status, workspace.authorizations.length]).toEqual([200, 2]);
    expect(expired.headers["x-appkit-database-actor"]).toBe(
      discriminator("held-5005"),
    );
  });

  test("shares no check across tokens and caches no refusal or failure", async () => {
    const app = await boot([whoami]);
    const call = (token: string) =>
      app.call("GET", "me.get", undefined, {
        "x-forwarded-access-token": token,
      });

    const statuses = [
      await call(SENTINEL.token),
      await call("token-bob"),
      await call("token-forged"),
      await call("token-forged"),
      await call("token-outage"),
      await call("token-outage"),
      await call(SENTINEL.token),
      await call("token-bob"),
    ].map((reply) => reply.status);

    expect(statuses).toEqual([200, 200, 401, 401, 503, 503, 200, 200]);
    expect(workspace.authorizations).toEqual([
      `Bearer ${SENTINEL.token}`,
      "Bearer token-bob",
      "Bearer token-forged",
      "Bearer token-forged",
      "Bearer token-outage",
      "Bearer token-outage",
    ]);
  });

  test("refuses a service principal the workspace names only by application id", async () => {
    const app = await boot([whoami]);

    const reply = await app.call("GET", "me.get", undefined, {
      "x-forwarded-access-token": "token-sp-app",
    });

    expect(reply.status).toBe(401);
    expect(reply.headers["x-appkit-database-actor"]).toBeUndefined();
    expect(workspace.authorizations).toEqual(["Bearer token-sp-app"]);
  });

  test("logs a token the workspace refuses, as a warning only when it may lack a scope", async () => {
    const app = await boot([whoami]);
    const stderr: string[] = [];
    vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
      stderr.push(String(chunk));
      return true;
    });
    const namespaces = disableDebug();
    enableDebug("appkit:database:operations");
    logs.length = 0;

    let statuses: number[];
    try {
      statuses = [
        await app.call("GET", "me.get", undefined, {
          "x-forwarded-access-token": "token-forged",
        }),
        await app.call("GET", "me.get", undefined, {
          "x-forwarded-access-token": "token-unscoped",
        }),
      ].map((reply) => reply.status);
    } finally {
      enableDebug(namespaces);
    }

    expect(statuses).toEqual([401, 401]);
    expect(logs).toEqual([
      "[appkit:database:operations] Workspace refused the identity check for the forwarded token (403); answering 401. The app's user authorization may lack a scope",
    ]);
    const debug = stderr.filter((line) =>
      line.includes("appkit:database:operations"),
    );
    expect(debug).toEqual([
      expect.stringContaining(
        "Workspace rejected the forwarded token (401); answering 401",
      ),
    ]);
    for (const output of [...logs, ...debug]) {
      expect(output).not.toContain("token-forged");
      expect(output).not.toContain("token-unscoped");
    }
  });
});

describe("routing", () => {
  test("an authenticated request reaches only a declared name with its exact method", async () => {
    const get = ownedNoteGet();
    const app = await boot([get.operation]);
    const note = await seedNote(app.db());
    const path = (suffix: string) =>
      `${app.url}/api/database/operations/${suffix}?input=${encodeURIComponent(JSON.stringify({ id: note.id }))}`;

    const replies = [
      await app.call("GET", "notes.missing", { id: note.id }, asAda),
      await app.call("POST", "notes.get", { id: note.id }, asAda),
      await app.call("DELETE", "notes.get", { id: note.id }, asAda),
      await app.call("HEAD", "notes.get", { id: note.id }, asAda),
      await app.call("GET", "NOTES.GET", { id: note.id }, asAda),
      await send(path("notes.get/extra"), { headers: asAda }),
      await send(path("%E0%A4%A"), { headers: asAda }),
      await send(path(""), { headers: asAda }),
    ];

    expect(replies.map((reply) => reply.status)).toEqual([
      404, 404, 404, 404, 404, 404, 404, 404,
    ]);
    expect(get.spies.lookup).not.toHaveBeenCalled();
    expect(get.spies.execute).not.toHaveBeenCalled();
    expect(
      (await app.call("GET", "notes.get", { id: note.id }, asAda)).status,
    ).toBe(200);
  });
});

describe("input", () => {
  test("a GET reads exactly one bounded JSON input parameter", async () => {
    const get = ownedNoteGet();
    const app = await boot([get.operation]);
    const base = `${app.url}/api/database/operations/notes.get`;
    let deep: unknown = 1;
    for (let depth = 0; depth < 40; depth++) deep = [deep];

    const replies = await Promise.all(
      [
        "",
        "?input=1&input=2",
        `?input=${encodeURIComponent('{"id":1}')}&other=1`,
        `?input=${encodeURIComponent(SENTINEL.input)}`,
        `?input=${encodeURIComponent(JSON.stringify({ id: 1, extra: SENTINEL.input }))}`,
        `?input=${encodeURIComponent(JSON.stringify({ id: SENTINEL.input }))}`,
        `?input=${encodeURIComponent(JSON.stringify({ id: deep }))}`,
        `?input=${"a".repeat(9 * 1024)}`,
      ].map((query) => send(base + query, { headers: asAda })),
    );

    for (const reply of replies) {
      expect(reply.status).toBe(400);
      expect(reply.body).not.toContain(SENTINEL.input);
    }
    expect(get.spies.lookup).not.toHaveBeenCalled();
  });

  test("a write reads one JSON body of bounded size, only after authentication", async () => {
    const execute = vi.fn(() => ({ id: 1, title: "t" }));
    const app = await boot([
      define({
        name: "notes.create",
        method: "POST",
        input: z.object({ title: z.string() }).strict(),
        authorize: () => true,
        execute,
      }),
    ]);
    const url = `${app.url}/api/database/operations/notes.create`;

    const text = await send(url, {
      method: "POST",
      headers: { ...asAda, ...app.sameOrigin, "content-type": "text/plain" },
      body: JSON.stringify({ title: "t" }),
    });
    const query = await send(`${url}?title=t`, {
      method: "POST",
      headers: {
        ...asAda,
        ...app.sameOrigin,
        "content-type": "application/json",
      },
      body: JSON.stringify({ title: "t" }),
    });
    const malformed = await send(url, {
      method: "POST",
      headers: {
        ...asAda,
        ...app.sameOrigin,
        "content-type": "application/json",
      },
      body: `{"title": "${SENTINEL.input}"`,
    });
    const large = await send(url, {
      method: "POST",
      headers: {
        ...asAda,
        ...app.sameOrigin,
        "content-type": "application/json",
      },
      body: JSON.stringify({ title: "x".repeat(1024 * 1024 + 1) }),
    });

    expect([text.status, query.status, malformed.status, large.status]).toEqual(
      [415, 400, 400, 413],
    );
    expect(malformed.body).not.toContain(SENTINEL.input);
    expect(execute).not.toHaveBeenCalled();
  });

  test("fails closed when a body parser read the body before authentication", async () => {
    const execute = vi.fn(() => ({ id: 1, title: "t" }));
    const app = await boot(
      [
        define({
          name: "notes.create",
          method: "POST",
          input: z.object({ title: z.string() }).strict(),
          authorize: () => true,
          execute,
        }),
      ],
      { parseAllBodies: true },
    );

    const reply = await app.call("POST", "notes.create", { title: "t" }, asAda);

    expect(reply.status).toBe(500);
    expect(execute).not.toHaveBeenCalled();
  });

  test.each(["GET", "POST", "PATCH", "PUT", "DELETE"])(
    "%s without an input schema accepts no parameters and rejects unexpected input before policy execution",
    async (method) => {
      const authorize = vi.fn((_ctx: Ctx) => true);
      const execute = vi.fn((_ctx: Ctx) => "ok");
      const app = await boot([
        define({
          name: "notes.noInput",
          method,
          output: z.literal("ok"),
          authorize,
          execute,
        }),
      ]);
      for (const input of [undefined, {}]) {
        const reply = await app.call(method, "notes.noInput", input, asAda);
        expect(reply.status).toBe(method === "POST" ? 201 : 200);
        expect(authorize.mock.calls.at(-1)?.[0].input).toBeUndefined();
        expect(execute.mock.calls.at(-1)?.[0].input).toBeUndefined();
      }
      for (const input of [{ id: 1 }, { title: "unexpected" }, null, [], 1]) {
        expect(
          (await app.call(method, "notes.noInput", input, asAda)).status,
        ).toBe(400);
      }
      expect(authorize).toHaveBeenCalledTimes(2);
      expect(execute).toHaveBeenCalledTimes(2);
    },
  );
});

describe("authorization", () => {
  test("a policy without a resource admits only literal true", async () => {
    const decisions: unknown[] = [
      false,
      { deny: "forbidden", reason: SENTINEL.reason },
      { deny: "not-found", reason: SENTINEL.reason },
      "true",
      1,
      {},
      Promise.resolve(false),
      new Error(SENTINEL.error),
    ];
    let next: unknown;
    const execute = vi.fn(() => ({ id: 1, title: "t" }));
    const app = await boot([
      define({
        name: "notes.create",
        method: "POST",
        input: z.object({ title: z.string() }).strict(),
        output: z.object({ id: z.number(), title: z.string() }),
        authorize: () => {
          if (next instanceof Error) throw next;
          return next;
        },
        execute,
      }),
    ]);

    const statuses: number[] = [];
    for (const decision of decisions) {
      next = decision;
      const reply = await app.call(
        "POST",
        "notes.create",
        { title: "t" },
        asAda,
      );
      statuses.push(reply.status);
      expect(reply.body).not.toContain(SENTINEL.reason);
      expect(reply.body).not.toContain(SENTINEL.error);
    }
    expect(statuses).toEqual([403, 403, 404, 403, 403, 403, 403, 403]);
    expect(execute).not.toHaveBeenCalled();

    next = Promise.resolve(true);
    expect(
      (await app.call("POST", "notes.create", { title: "t" }, asAda)).status,
    ).toBe(201);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(logs.join("\n")).not.toContain(SENTINEL.reason);
    expect(logs.join("\n")).not.toContain(SENTINEL.error);
  });

  test("a resource policy loads once, refuses a missing resource, and shares the admitted value", async () => {
    let resource: unknown;
    const lookup = vi.fn(() => resource);
    const allow = vi.fn((ctx: Ctx) => ctx.resource !== "refuse");
    const execute = vi.fn((ctx: Ctx) => ({
      id: 1,
      title: String(ctx.resource),
    }));
    const app = await boot([
      define({
        name: "notes.check",
        method: "PATCH",
        input: z.object({ id: z.number() }),
        output: z.object({ id: z.number(), title: z.string() }),
        authorize: policy({ resource: lookup, allow }),
        execute,
      }),
    ]);
    const call = () => app.call("PATCH", "notes.check", { id: 1 }, asAda);

    const refused: number[] = [];
    for (const value of [null, undefined, "refuse"]) {
      resource = value;
      refused.push((await call()).status);
    }
    lookup.mockImplementationOnce(() => {
      throw new Error(SENTINEL.error);
    });
    refused.push((await call()).status);
    expect(refused).toEqual([404, 404, 404, 404]);
    expect(execute).not.toHaveBeenCalled();
    expect(allow).toHaveBeenCalledTimes(1);

    lookup.mockClear();
    allow.mockClear();
    for (const value of [0, false]) {
      resource = value;
      const reply = await call();
      expect(reply.status).toBe(200);
      expect(json(reply)).toEqual({ id: 1, title: String(value) });
    }
    expect(lookup).toHaveBeenCalledTimes(2);
    expect(allow.mock.calls.map(([ctx]) => ctx.resource)).toEqual([0, false]);
    expect(execute.mock.calls.map(([ctx]) => ctx.resource)).toEqual([0, false]);
  });

  const driverBoundaryFailures = [
    ["TRANSIENT", 503, { error: "Database operation temporarily unavailable" }],
    ["INTERNAL", 500, { error: "Database operation failed" }],
  ] as const;

  test("a database failure in a resource lookup or a resource-free policy fails the request, never a refusal", async () => {
    const get = ownedNoteGet();
    let allowFailure: unknown;
    const execute = vi.fn(() => undefined);
    const app = await boot([
      get.operation,
      define({
        name: "notes.purge",
        method: "DELETE",
        authorize: async ({ db }: Ctx) => {
          await db.notes.count();
          if (allowFailure) throw allowFailure;
          return true;
        },
        execute,
      }),
    ]);
    const note = await seedNote(app.db());

    for (const [category, status, body] of driverBoundaryFailures) {
      const failure = () => new DatabasePluginError(category, "runtime");
      vi.spyOn(app.database.path, "findOne").mockRejectedValueOnce(failure());
      const lookup = await app.call("GET", "notes.get", { id: note.id }, asAda);
      vi.spyOn(app.database.path, "count").mockRejectedValueOnce(failure());
      const allow = await app.call("DELETE", "notes.purge", undefined, asAda);

      for (const reply of [lookup, allow]) {
        expect([reply.status, json(reply)]).toEqual([status, body]);
      }
    }
    expect(get.spies.allow).not.toHaveBeenCalled();
    expect(get.spies.execute).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();

    get.spies.lookup.mockImplementationOnce(() => {
      throw new TypeError(SENTINEL.error);
    });
    allowFailure = new TypeError(SENTINEL.error);
    const brokenLookup = await app.call(
      "GET",
      "notes.get",
      { id: note.id },
      asAda,
    );
    const brokenAllow = await app.call(
      "DELETE",
      "notes.purge",
      undefined,
      asAda,
    );

    expect([brokenLookup.status, brokenAllow.status]).toEqual([404, 403]);
    expect(get.spies.execute).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
  });

  test("a database failure inside a found record's allow fails the request, while a missing record answers 404 before allow runs", async () => {
    const allow = vi.fn(async (ctx: Ctx) => {
      await ctx.db.notes.count();
      return ctx.resource.ownerId === ctx.actor.id;
    });
    const execute = vi.fn();
    const app = await boot([
      define({
        name: "notes.peek",
        method: "GET",
        input: z.object({ id: z.number().int() }).strict(),
        output: noteOutput,
        authorize: policy({
          resource: (ctx: Ctx) => ctx.db.notes.find(ctx.input.id),
          allow,
        }),
        execute,
      }),
    ]);
    const note = await seedNote(app.db(), { ownerId: "someone-else" });

    for (const [category, status, body] of driverBoundaryFailures) {
      vi.spyOn(app.database.path, "count").mockRejectedValue(
        new DatabasePluginError(category, "runtime"),
      );
      allow.mockClear();
      const missing = await app.call(
        "GET",
        "notes.peek",
        { id: note.id + 1000 },
        asAda,
      );
      expect(allow).not.toHaveBeenCalled();
      const existing = await app.call(
        "GET",
        "notes.peek",
        { id: note.id },
        asAda,
      );

      expect([missing.status, json(missing)]).toEqual([
        404,
        { error: "Database record not found" },
      ]);
      expect([existing.status, json(existing)]).toEqual([status, body]);
      expect(allow).toHaveBeenCalledTimes(1);
    }
    expect(execute).not.toHaveBeenCalled();
  });

  test("callbacks receive the verified actor and services, never the request or its token", async () => {
    const get = ownedNoteGet();
    const app = await boot([get.operation]);
    const note = await seedNote(app.db());

    await app.call("GET", "notes.get", { id: note.id }, asAda);

    const [lookupCtx] = get.spies.lookup.mock.calls[0];
    const [executeCtx] = get.spies.execute.mock.calls[0];
    expect(Object.keys(lookupCtx).sort()).toEqual([
      "actor",
      "appkit",
      "db",
      "input",
    ]);
    expect(Object.keys(executeCtx).sort()).toEqual([
      "actor",
      "appkit",
      "db",
      "input",
      "resource",
    ]);
    expect(executeCtx.actor).toEqual(ADA);
    expect(Object.isFrozen(executeCtx.actor)).toBe(true);
    expect(executeCtx.resource).toBe(get.spies.allow.mock.calls[0][0].resource);
    expect(
      stringify({ ...executeCtx, db: undefined, appkit: undefined }),
    ).not.toContain(SENTINEL.token);
  });
});

describe("execution and output", () => {
  test("invalid schema input answers safe field details before authorization", async () => {
    const authorize = vi.fn(() => true);
    const execute = vi.fn(() => "ok");
    const app = await boot([
      define({
        name: "notes.validate",
        method: "POST",
        input: z.object({ content: z.string().trim().min(1) }),
        output: z.string(),
        authorize,
        execute,
      }),
    ]);
    const reply = await app.call(
      "POST",
      "notes.validate",
      { content: " " },
      asAda,
    );
    expect(reply.status).toBe(400);
    expect(json(reply)).toEqual({
      error: "Invalid database request",
      details: [{ path: ["content"], message: "Must not be empty" }],
    });
    expect(authorize).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
  });

  const deleteNote = define({
    name: "notes.delete",
    method: "DELETE",
    input: z.object({ id: z.number() }),
    authorize: () => true,
    execute: async ({ db, input }: Ctx) => {
      await db.notes.delete(input.id);
    },
  });

  test("an explicit output is the projection; without one undefined answers 204 and null a missing row", async () => {
    const fields = z.object({
      title: z.string(),
      ownerId: z.string().nullable(),
      views: wireBigint.nullable(),
    });
    const get = ownedNoteGet();
    const app = await boot([
      get.operation,
      define({
        name: "notes.create",
        method: "POST",
        input: fields.partial().required({ title: true }),
        output: noteOutput,
        authorize: () => true,
        execute: ({ db, input, actor }: Ctx) =>
          db.notes.create({
            ...input,
            ownerId: actor.id,
            secret: SENTINEL.row,
          }),
      }),
      define({
        name: "notes.patch",
        method: "PATCH",
        input: z.object({ id: z.number(), changes: fields.partial() }),
        output: noteOutput,
        authorize: () => true,
        execute: ({ db, input }: Ctx) =>
          db.notes.update(input.id, input.changes),
      }),
      define({
        name: "notes.put",
        method: "PUT",
        input: z.object({ id: z.number(), values: fields }),
        authorize: () => true,
        execute: async ({ db, input }: Ctx) => {
          if ((await db.notes.update(input.id, input.values)) === null) {
            return null;
          }
        },
      }),
      deleteNote,
    ]);

    const created = await app.call(
      "POST",
      "notes.create",
      { title: "first", views: "9007199254740993" },
      asAda,
    );
    expect(created.status).toBe(201);
    const row = json(created);
    expect(row).toEqual({
      id: row.id,
      title: "first",
      ownerId: SENTINEL.actorId,
      views: "9007199254740993",
    });
    expect(created.body).not.toContain(SENTINEL.row);

    const read = await app.call("GET", "notes.get", { id: row.id }, asAda);
    expect(json(read)).toEqual(row);
    expect(read.body).not.toContain(SENTINEL.row);
    expect(read.body).not.toContain("hidden");

    const patched = await app.call(
      "PATCH",
      "notes.patch",
      { id: row.id, changes: { title: "second" } },
      asAda,
    );
    expect([patched.status, json(patched).title]).toEqual([200, "second"]);
    expect(
      (
        await app.call(
          "PATCH",
          "notes.patch",
          { id: 999, changes: { title: "x" } },
          asAda,
        )
      ).status,
    ).toBe(404);

    const values = { title: "third", ownerId: SENTINEL.actorId, views: null };
    const put = await app.call(
      "PUT",
      "notes.put",
      { id: row.id, values },
      asAda,
    );
    expect([put.status, put.body]).toEqual([204, ""]);
    expect(
      (await app.call("PUT", "notes.put", { id: 999, values }, asAda)).status,
    ).toBe(404);
    expect(
      json(await app.call("GET", "notes.get", { id: row.id }, asAda)),
    ).toEqual({ ...row, title: "third", views: null });

    const deleted = await app.call(
      "DELETE",
      "notes.delete",
      { id: row.id },
      asAda,
    );
    expect([deleted.status, deleted.body]).toEqual([204, ""]);
    expect(deleted.headers["cache-control"]).toBe("no-store");
    expect(app.database.committed.notes).toEqual([]);
  });

  test("a row returned without an output answers 500 and never sends the row", async () => {
    const app = await boot([
      define({
        name: "notes.rowWithoutOutput",
        method: "GET",
        authorize: () => true,
        execute: ({ db }: Ctx) => db.notes.first(),
      }),
    ]);
    await seedNote(app.db());

    const leaked = await app.call(
      "GET",
      "notes.rowWithoutOutput",
      undefined,
      asAda,
    );

    expect([leaked.status, json(leaked)]).toEqual([
      500,
      { error: "Database operation failed" },
    ]);
    expect(leaked.body).not.toContain(SENTINEL.row);
  });

  test("a delete of an absent row without a resource policy answers 204", async () => {
    const app = await boot([deleteNote]);

    const deleted = await app.call(
      "DELETE",
      "notes.delete",
      { id: 999 },
      asAda,
    );

    expect([deleted.status, deleted.body]).toEqual([204, ""]);
  });

  test("a boolean returned by a write without an output answers 500 with an unknown outcome", async () => {
    const app = await boot([
      define({
        name: "notes.deleteAnsweringBoolean",
        method: "DELETE",
        input: z.object({ id: z.number() }),
        authorize: () => true,
        execute: ({ db, input }: Ctx) => db.notes.delete(input.id),
      }),
    ]);
    const note = await seedNote(app.db());

    const existed = await app.call(
      "DELETE",
      "notes.deleteAnsweringBoolean",
      { id: note.id },
      asAda,
    );

    expect([existed.status, json(existed)]).toEqual([
      500,
      { error: "Database write may have completed", outcome: "unknown" },
    ]);
    expect(app.database.committed.notes).toEqual([]);
  });

  test("custom schemas decode input and validate the reply, with null only where the output accepts it", async () => {
    const app = await boot([
      define({
        name: "notes.search",
        method: "GET",
        input: z.object({
          term: z.string().transform((term) => term.toUpperCase()),
        }),
        output: z.object({ term: z.string() }).nullable(),
        authorize: () => true,
        execute: ({ input }: Ctx) =>
          input.term === "NONE" ? null : { term: input.term },
      }),
      define({
        name: "notes.summary",
        method: "GET",
        output: z.object({ count: z.number() }),
        authorize: () => true,
        execute: () => null,
      }),
      define({
        name: "notes.broken",
        method: "POST",
        output: z.object({ count: z.number() }),
        authorize: () => true,
        execute: () => ({ count: SENTINEL.row }),
      }),
      define({
        name: "notes.purge",
        method: "DELETE",
        output: z.void(),
        authorize: () => true,
        execute: () => undefined,
      }),
    ]);

    const found = await app.call("GET", "notes.search", { term: "abc" }, asAda);
    const none = await app.call("GET", "notes.search", { term: "none" }, asAda);
    const invalid = await app.call("GET", "notes.search", { term: 1 }, asAda);
    const missing = await app.call("GET", "notes.summary", {}, asAda);
    const broken = await app.call("POST", "notes.broken", {}, asAda);
    const purged = await app.call("DELETE", "notes.purge", {}, asAda);

    expect([found.status, json(found)]).toEqual([200, { term: "ABC" }]);
    expect([none.status, none.body]).toEqual([200, "null"]);
    expect(invalid.status).toBe(400);
    expect(missing.status).toBe(404);
    // The write ran before its answer failed, so it may have committed.
    expect([broken.status, json(broken)]).toEqual([
      500,
      { error: "Database write may have completed", outcome: "unknown" },
    ]);
    expect([purged.status, purged.body]).toEqual([204, ""]);
  });

  test("a write whose answer fails after it ran reports an unknown outcome", async () => {
    const app = await boot([
      define({
        name: "notes.rename",
        method: "PATCH",
        input: z
          .object({ id: z.number(), changes: z.object({ title: z.string() }) })
          .strict(),
        authorize: () => true,
        execute: () => null,
      }),
      define({
        name: "notes.drop",
        method: "DELETE",
        input: z.object({ id: z.number() }).strict(),
        authorize: () => true,
        execute: () => "deleted",
      }),
      define({
        name: "notes.peek",
        method: "GET",
        output: z.object({ count: z.number() }),
        authorize: () => true,
        execute: () => ({ count: SENTINEL.row }),
      }),
    ]);

    const missing = await app.call(
      "PATCH",
      "notes.rename",
      { id: 1, changes: { title: "t" } },
      asAda,
    );
    const malformed = await app.call("DELETE", "notes.drop", { id: 1 }, asAda);
    const read = await app.call("GET", "notes.peek", {}, asAda);

    // A missing row is the contract's definitive answer, not an unknown one.
    expect([missing.status, json(missing)]).toEqual([
      404,
      { error: "Database record not found" },
    ]);
    expect([malformed.status, json(malformed)]).toEqual([
      500,
      { error: "Database write may have completed", outcome: "unknown" },
    ]);
    // A read changed nothing, so its failure stays definitive.
    expect([read.status, json(read)]).toEqual([
      500,
      { error: "Database operation failed" },
    ]);
  });

  test("a list far above the input node limit answers whole while its bytes fit", async () => {
    const comments = Array.from({ length: 2500 }, (_, index) => ({
      id: index,
      author: `author-${index}`,
      body: `comment body ${index}`,
    }));
    const app = await boot([
      define({
        name: "comments.list",
        method: "GET",
        output: z.array(
          z.object({ id: z.number(), author: z.string(), body: z.string() }),
        ),
        authorize: () => true,
        execute: () => comments,
      }),
    ]);

    const reply = await app.call("GET", "comments.list", undefined, asAda);

    expect(reply.status).toBe(200);
    expect(json(reply)).toEqual(comments);
  });

  test.each([
    [
      "an answer above the response limit",
      z.string(),
      () => "x".repeat(MAX_RESPONSE_BYTES),
    ],
    [
      "a validation error the output schema raises",
      z.string().refine(() => {
        throw new DatabaseValidationError("output rejected");
      }),
      () => "label",
    ],
  ])(
    "%s fails as unusable output, never as a client error",
    async (_case, output, answer) => {
      const app = await boot([
        define({
          name: "notes.export",
          method: "GET",
          output,
          authorize: () => true,
          execute: answer,
        }),
        define({
          name: "notes.archive",
          method: "POST",
          output,
          authorize: () => true,
          execute: answer,
        }),
      ]);

      const read = await app.call("GET", "notes.export", undefined, asAda);
      const write = await app.call("POST", "notes.archive", {}, asAda);

      expect([read.status, json(read)]).toEqual([
        500,
        { error: "Database operation failed" },
      ]);
      expect([write.status, json(write)]).toEqual([
        500,
        { error: "Database write may have completed", outcome: "unknown" },
      ]);
      const outcomes = exporter
        .getFinishedSpans()
        .filter((span) => span.name === "database.operation")
        .map((span) => span.attributes);
      expect(outcomes).toEqual([
        expect.objectContaining({
          "database.operation.outcome": "INTERNAL",
          "database.operation.stage": "output",
          "http.response.status_code": 500,
        }),
        expect.objectContaining({
          "database.operation.outcome": "OUTCOME_UNKNOWN",
          "database.operation.stage": "output",
          "http.response.status_code": 500,
        }),
      ]);
    },
  );

  test("an output schema that throws not found answers 404 on a read and an unknown outcome on a write", async () => {
    const output = z.string().refine(() => {
      throw new DatabasePluginError("NOT_FOUND", "read");
    });
    const app = await boot([
      define({
        name: "notes.export",
        method: "GET",
        output,
        authorize: () => true,
        execute: () => "label",
      }),
      define({
        name: "notes.archive",
        method: "POST",
        output,
        authorize: () => true,
        execute: () => "label",
      }),
    ]);
    logs.length = 0;

    const read = await app.call("GET", "notes.export", undefined, asAda);
    const write = await app.call("POST", "notes.archive", {}, asAda);

    expect([read.status, json(read)]).toEqual([
      404,
      { error: "Database record not found" },
    ]);
    expect([write.status, json(write)]).toEqual([
      500,
      { error: "Database write may have completed", outcome: "unknown" },
    ]);
    const outcomes = exporter
      .getFinishedSpans()
      .filter((span) => span.name === "database.operation")
      .map((span) => span.attributes);
    expect(outcomes).toEqual([
      expect.objectContaining({
        "database.operation.outcome": "NOT_FOUND",
        "database.operation.stage": "output",
        "http.response.status_code": 404,
      }),
      expect.objectContaining({
        "database.operation.outcome": "OUTCOME_UNKNOWN",
        "database.operation.stage": "output",
        "http.response.status_code": 500,
      }),
    ]);
    expect(logs.filter((line) => line.includes("answered 500"))).toEqual([
      "[appkit:database:operations] Operation notes.archive answered 500: its output schema threw DatabasePluginError",
    ]);
  });

  test("each unusable answer logs one warning naming the operation and its reason, never the value", async () => {
    const answers: Array<[string, string, unknown, unknown]> = [
      [
        "answer.mismatch",
        "POST",
        z.object({ count: z.number() }),
        { count: SENTINEL.row },
      ],
      [
        "answer.unbounded",
        "GET",
        z.unknown(),
        { label: SENTINEL.row, count: Number.POSITIVE_INFINITY },
      ],
      [
        "answer.huge",
        "GET",
        z.string(),
        SENTINEL.row + "x".repeat(MAX_RESPONSE_BYTES),
      ],
      [
        "answer.refused",
        "GET",
        z.string().refine(() => {
          throw new DatabaseValidationError(SENTINEL.error);
        }),
        SENTINEL.row,
      ],
      ["answer.undeclared", "GET", undefined, { secret: SENTINEL.row }],
      [
        "answer.broken",
        "GET",
        z.string().refine(() => {
          throw new TypeError(SENTINEL.error);
        }),
        SENTINEL.row,
      ],
    ];
    const app = await boot(
      answers.map(([name, method, output, answer]) =>
        define({
          name,
          method,
          ...(output === undefined ? {} : { output }),
          authorize: () => true,
          execute: () => answer,
        }),
      ),
    );
    logs.length = 0;

    const statuses: number[] = [];
    for (const [name, method] of answers) {
      statuses.push((await app.call(method, name, {}, asAda)).status);
    }

    expect(statuses).toEqual([500, 500, 500, 500, 500, 500]);
    expect(logs).toEqual([
      "[appkit:database:operations] Operation answer.mismatch answered 500: its result does not match its output schema",
      "[appkit:database:operations] Operation answer.unbounded answered 500: its result is not bounded JSON",
      "[appkit:database:operations] Operation answer.huge answered 500: its answer exceeds the response limit",
      "[appkit:database:operations] Operation answer.refused answered 500: its output schema threw DatabaseValidationError",
      "[appkit:database:operations] Operation answer.undeclared answered 500: it returned a value but declares no output",
      "[appkit:database:operations] Operation answer.broken answered 500: its output schema threw TypeError",
    ]);
    expect(logs.join("\n")).not.toContain(SENTINEL.row);
    expect(logs.join("\n")).not.toContain(SENTINEL.error);
  });

  test("asynchronous refinements and transforms run on input and output", async () => {
    const execute = vi.fn((ctx: Ctx) => ({
      title: ` ${String(Reflect.get(Object(ctx.input), "title"))} `,
    }));
    const app = await boot([
      define({
        name: "notes.checked",
        method: "POST",
        input: z.object({
          title: z.string().refine(async (title) => title !== "taken"),
        }),
        output: z.object({
          title: z.string().transform(async (title) => title.trim()),
        }),
        authorize: () => true,
        execute,
      }),
    ]);

    const created = await app.call(
      "POST",
      "notes.checked",
      { title: "t" },
      asAda,
    );
    const refused = await app.call(
      "POST",
      "notes.checked",
      { title: "taken" },
      asAda,
    );

    expect([created.status, json(created)]).toEqual([201, { title: "t" }]);
    expect(refused.status).toBe(400);
    expect(execute).toHaveBeenCalledTimes(1);
  });

  test("execution failures stay opaque and a write runs once", async () => {
    let failure: unknown;
    const execute = vi.fn(() => {
      throw failure;
    });
    const app = await boot([
      define({
        name: "notes.create",
        method: "POST",
        input: z.object({ title: z.string() }).strict(),
        authorize: () => true,
        execute,
      }),
    ]);

    const replies: Reply[] = [];
    for (const error of [
      new Error(SENTINEL.error),
      new DatabasePluginError("CONFLICT", "write"),
      new DatabasePluginError("TRANSIENT", "write"),
      new DatabasePluginError("UNAUTHENTICATED", "write"),
    ]) {
      failure = error;
      replies.push(
        await app.call("POST", "notes.create", { title: "t" }, asAda),
      );
    }

    expect(replies.map((reply) => reply.status)).toEqual([500, 409, 503, 500]);
    expect(json(replies[0])).toEqual({ error: "Database operation failed" });
    expect(execute).toHaveBeenCalledTimes(4);
    expect(logs.join("\n")).not.toContain(SENTINEL.error);
  });

  test("a note and its event commit together or not at all", async () => {
    const app = await boot([
      define({
        name: "notes.publish",
        method: "POST",
        input: z.object({ title: z.string() }).strict(),
        output: z.object({ id: z.number(), title: z.string() }),
        authorize: () => true,
        execute: ({ db, input, actor }: Ctx) =>
          db.transaction(async (tx: any) => {
            const note = await tx.notes.create({ ...input, ownerId: actor.id });
            await tx.events.create({
              noteId: note.id,
              action: input.title === "fail" ? "explode" : "created",
            });
            return note;
          }),
      }),
    ]);

    const ok = await app.call(
      "POST",
      "notes.publish",
      { title: "kept" },
      asAda,
    );
    const failed = await app.call(
      "POST",
      "notes.publish",
      { title: "fail" },
      asAda,
    );

    expect(ok.status).toBe(201);
    expect(failed.status).toBe(500);
    expect(app.database.committed.notes.map((note) => note.title)).toEqual([
      "kept",
    ]);
    expect(app.database.committed.events).toHaveLength(1);
    expect(app.database.log).toEqual([
      "begin",
      "insert:notes",
      "insert:events",
      "commit",
      "begin",
      "insert:notes",
      "rollback",
    ]);
  });
});

describe("browser origin", () => {
  test("refuses cross-site and same-site browser requests before reading input", async () => {
    const execute = vi.fn(() => ({ id: 1, title: "t" }));
    const get = ownedNoteGet();
    const app = await boot([
      get.operation,
      define({
        name: "notes.create",
        method: "POST",
        input: z.object({ title: z.string() }).strict(),
        output: z.object({ id: z.number(), title: z.string() }),
        authorize: () => true,
        execute,
      }),
    ]);
    const note = await seedNote(app.db());
    const host = new URL(app.url).host;
    const write = (headers: Record<string, string>) =>
      app.call(
        "POST",
        "notes.create",
        { title: "t" },
        { ...asAda, ...headers },
      );

    const refused = [
      await write({ "sec-fetch-site": "cross-site" }),
      await write({ "sec-fetch-site": "same-site" }),
      await write({ "sec-fetch-site": "none" }),
      await write({ origin: "https://attacker.example" }),
      await write({ origin: "null" }),
      await app.call(
        "GET",
        "notes.get",
        { id: note.id },
        { ...asAda, "sec-fetch-site": "cross-site" },
      ),
    ];
    expect(refused.map((reply) => reply.status)).toEqual([
      403, 403, 403, 403, 403, 403,
    ]);
    expect(execute).not.toHaveBeenCalled();
    expect(get.spies.lookup).not.toHaveBeenCalled();

    expect((await write({ "sec-fetch-site": "same-origin" })).status).toBe(201);
    expect((await write({ origin: `http://${host}` })).status).toBe(201);
    expect(
      (
        await app.call(
          "GET",
          "notes.get",
          { id: note.id },
          { ...asAda, "sec-fetch-site": "none" },
        )
      ).status,
    ).toBe(200);
  });

  test("refuses a cross-site request before asking the workspace who sent it", async () => {
    const app = await boot([whoami]);
    const crossSite = { "sec-fetch-site": "cross-site" };

    const withToken = await app.call("GET", "me.get", undefined, {
      ...asAda,
      ...crossSite,
    });
    const anonymous = await app.call("GET", "me.get", undefined, crossSite);

    expect([withToken.status, anonymous.status]).toEqual([403, 403]);
    expect(withToken.headers["x-appkit-database-actor"]).toBeUndefined();
    expect(workspace.authorizations).toEqual([]);
  });

  test("a write must carry Origin or fetch metadata, while a read need not", async () => {
    const execute = vi.fn(() => undefined);
    const app = await boot([
      whoami,
      define({
        name: "notes.purge",
        method: "DELETE",
        authorize: () => true,
        execute,
      }),
    ]);
    const operation = (name: string) =>
      `${app.url}/api/database/operations/${name}`;

    const write = await send(operation("notes.purge"), {
      method: "DELETE",
      headers: asAda,
    });
    expect(write.status).toBe(403);
    expect(execute).not.toHaveBeenCalled();
    expect(workspace.authorizations).toEqual([]);

    const read = await send(operation("me.get"), { headers: asAda });
    expect([read.status, json(read)]).toEqual([200, { id: SENTINEL.actorId }]);
    const head = await send(operation("me.get"), {
      method: "HEAD",
      headers: asAda,
    });
    expect(head.status).toBe(404);
    const browserWrite = await app.call(
      "DELETE",
      "notes.purge",
      undefined,
      asAda,
    );
    expect(browserWrite.status).toBe(204);
    expect(execute).toHaveBeenCalledTimes(1);
  });
});

describe("telemetry", () => {
  test("operation spans carry bounded metadata and lower spans are suppressed", async () => {
    const get = ownedNoteGet();
    const app = await boot([
      get.operation,
      define({
        name: "notes.create",
        method: "POST",
        input: z.object({ title: z.string() }).strict(),
        authorize: policy({
          allow: () => ({ deny: "forbidden", reason: SENTINEL.reason }),
        }),
        execute: () => null,
      }),
      define({
        name: "notes.explode",
        method: "POST",
        input: z.object({ title: z.string() }).strict(),
        authorize: () => true,
        execute: ({ db }: Ctx) =>
          db.notes.create({ title: "explode", secret: SENTINEL.row }),
      }),
    ]);
    const note = await seedNote(app.db());
    // The control: the same lower span outside an operation is exported.
    expect(
      stringify(exporter.getFinishedSpans().map((span) => span.attributes)),
    ).toContain(SENTINEL.row);
    exporter.reset();

    await app.call("GET", "notes.get", { id: note.id }, asAda);
    await app.call("GET", "notes.get", { id: SENTINEL.input }, asAda);
    await app.call("POST", "notes.create", { title: SENTINEL.input }, asAda);
    await app.call("POST", "notes.explode", { title: SENTINEL.input }, asAda);
    await app.call(
      "GET",
      "notes.get",
      { id: 1 },
      { "x-forwarded-access-token": "token-forged" },
    );

    // The fake workspace runs in-process; its server spans are the workspace's, not the app's.
    const workspacePort = Number(new URL(workspace.url).port);
    const spans = exporter
      .getFinishedSpans()
      .filter((span) => span.attributes["server.port"] !== workspacePort);
    const operationSpans = spans.filter(
      (span) => span.name === "database.operation",
    );
    const serverSpans = spans.filter((span) => span.kind === SpanKind.SERVER);
    // Only the request span and the operation span: every lower span was suppressed.
    expect(spans).toHaveLength(10);
    expect(serverSpans.map((span) => span.name)).toEqual([
      "GET /api/database/operations/notes.get",
      "GET /api/database/operations/notes.get",
      "POST /api/database/operations/notes.create",
      "POST /api/database/operations/notes.explode",
      "GET /api/database/operations/notes.get",
    ]);
    expect(serverSpans[1].attributes["url.path"]).toBe(
      "/api/database/operations/notes.get",
    );
    expect(serverSpans[1].attributes["url.query"]).toBe("REDACTED");
    expect(operationSpans.map((span) => span.attributes)).toEqual([
      expect.objectContaining({
        "database.operation.name": "notes.get",
        "database.operation.outcome": "success",
        "http.response.status_code": 200,
      }),
      expect.objectContaining({
        "database.operation.outcome": "INVALID_REQUEST",
        "database.operation.stage": "input",
      }),
      expect.objectContaining({
        "database.operation.name": "notes.create",
        "database.operation.outcome": "FORBIDDEN",
        "database.operation.stage": "allow",
      }),
      expect.objectContaining({
        "database.operation.name": "notes.explode",
        "database.operation.outcome": "INTERNAL",
        "database.operation.stage": "execute",
      }),
      expect.objectContaining({
        "database.operation.outcome": "UNAUTHENTICATED",
        "database.operation.stage": "actor",
      }),
    ]);
    const exported = JSON.stringify(
      spans.map((span) => ({
        name: span.name,
        attributes: span.attributes,
        events: span.events,
        status: span.status,
      })),
    );
    for (const value of Object.values(SENTINEL)) {
      expect(exported).not.toContain(value);
      expect(logs.join("\n")).not.toContain(value);
    }
    expect(exported).not.toContain(discriminator(SENTINEL.actorId));
  });
});

describe("local development boundary", () => {
  test("serves only the signed-in developer, on a same-origin loopback request", async () => {
    const identity = vi.fn(async () => ({
      token: "local-token",
      userId: "dev-user-1",
      email: "dev@example.com",
    }));
    const execute = vi.fn((ctx: Ctx) => ({ term: ctx.actor.id }));
    const app = await boot(
      [
        define({
          name: "me.get",
          method: "GET",

          output: z.object({ term: z.string() }),
          authorize: () => true,
          execute,
        }),
      ],
      {
        resolveActor: createActorResolver({
          kind: "local",
          host: "https://dev.example",
          identity,
        }),
      },
    );
    const target = `${app.url}/api/database/operations/me.get?input=%7B%7D`;
    const host = new URL(app.url).host;

    const ok = await send(target, {
      headers: {
        "x-forwarded-access-token": SENTINEL.token,
        "x-forwarded-user": "789@12345",
      },
    });
    const foreignHost = await send(target, {
      headers: { host: `localhost.attacker.example:${new URL(app.url).port}` },
    });
    const foreignOrigin = await send(target, {
      headers: { host, origin: "http://evil.example" },
    });
    identity.mockRejectedValueOnce(new Error(SENTINEL.error));
    const signedOut = await send(target, { headers: { host } });

    expect([ok.status, json(ok)]).toEqual([200, { term: "dev-user-1" }]);
    expect(ok.headers["x-appkit-database-actor"]).toBe(
      createHash("sha256")
        .update("https://dev.example\0dev-user-1")
        .digest("hex"),
    );
    expect([
      foreignHost.status,
      foreignOrigin.status,
      signedOut.status,
    ]).toEqual([401, 403, 401]);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(workspace.authorizations).toEqual([]);
    expect(logs.join("\n")).not.toContain(SENTINEL.error);
  });

  test("a local write needs the loopback page's own origin", async () => {
    const execute = vi.fn(() => undefined);
    const app = await boot(
      [
        define({
          name: "notes.purge",
          method: "DELETE",
          authorize: () => true,
          execute,
        }),
      ],
      {
        resolveActor: createActorResolver({
          kind: "local",
          host: "https://dev.example",
          identity: async () => ({
            token: "local-token",
            userId: "dev-user-1",
          }),
        }),
      },
    );
    const target = `${app.url}/api/database/operations/notes.purge`;

    const page = await send(target, {
      method: "DELETE",
      headers: app.sameOrigin,
    });
    const script = await send(target, { method: "DELETE" });
    const foreign = await send(target, {
      method: "DELETE",
      headers: { origin: "http://evil.example" },
    });

    expect([page.status, script.status, foreign.status]).toEqual([
      204, 403, 403,
    ]);
    expect(execute).toHaveBeenCalledTimes(1);
  });

  test("an unsupported deployment authenticates no one", async () => {
    const get = ownedNoteGet();
    const app = await boot([get.operation], {
      resolveActor: createActorResolver({ kind: "unsupported" }),
    });

    const reply = await app.call(
      "GET",
      "notes.get",
      { id: 1 },
      {
        ...asAda,
        "x-forwarded-user": "789@12345",
      },
    );

    expect(reply.status).toBe(401);
    expect(workspace.authorizations).toEqual([]);
    expect(get.spies.lookup).not.toHaveBeenCalled();
  });
});
