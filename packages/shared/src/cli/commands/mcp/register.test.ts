import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import pc from "picocolors";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Fake `databricks` CLI: each call is recorded; `respond` decides the outcome.
const calls: string[][] = [];
// The arguments exactly as passed to execFile, before the body file's content is recorded into `calls`.
const rawCalls: string[][] = [];
let respond: (args: string[]) => { out?: string; err?: string; code?: string };
vi.mock("node:child_process", () => ({
  execFile: (_bin: string, args: string[], cb: any) => {
    rawCalls.push([...args]);
    // The body arrives as `--json @<file>`; the file is removed after the call, so read it now.
    const i = args.indexOf("--json") + 1;
    if (i > 0 && args[i].startsWith("@")) {
      args = [...args];
      args[i] = fs.readFileSync(args[i].slice(1), "utf-8");
    }
    calls.push(args);
    const r = describedWithAuthType(args, respond(args));
    if (r.err !== undefined || r.code) {
      cb(
        Object.assign(new Error(r.err ?? ""), { code: r.code }),
        "",
        r.err ?? "",
      );
    } else cb(null, r.out ?? "", "");
  },
}));

// The real `auth describe` always names the auth type it signed in with; a fixture that names none
// stands for a `databricks auth login` (OAuth U2M) profile. `auth_type: null` is "none reported".
function describedWithAuthType(
  args: string[],
  r: { out?: string; err?: string; code?: string },
) {
  if (args[0] !== "auth" || args[1] !== "describe" || !r.out) return r;
  try {
    const parsed = JSON.parse(r.out);
    if (parsed?.details && !("auth_type" in parsed.details)) {
      parsed.details.auth_type = "databricks-cli";
      return { ...r, out: JSON.stringify(parsed) };
    }
  } catch {
    // Not JSON: passed through, as the command must handle it.
  }
  return r;
}

import { mcpCommand } from "./index";

const FQN = "main.default.my_app";
// `databricks auth profiles --skip-validate -o json`: the profiles the config file holds.
const listed = (...profiles: object[]) => JSON.stringify({ profiles });
const PROFILES = listed(
  { name: "DEFAULT", host: "https://ws.example.com", workspace_id: "123" },
  { name: "dev", host: "https://ws.example.com", workspace_id: "123" },
);
const ok = (out = "{}") => ({ out });
const notFound = { err: "Error: 404 NOT_FOUND mcp service does not exist" };
const api = (method: string) => calls.filter((c) => c[1] === method);
const body = (c: string[]) => JSON.parse(c[c.indexOf("--json") + 1]);
const APP_PERMS = "/api/2.0/permissions/apps/";
const appAcl = (acl: unknown[] = []) =>
  ok(JSON.stringify({ access_control_list: acl }));

async function run(...argv: string[]) {
  // Commander keeps option values on the singleton between parses.
  for (const c of mcpCommand.commands) {
    c.setOptionValue("app", undefined);
    c.setOptionValue("profile", undefined);
    c.setOptionValue("grant", []);
  }
  await mcpCommand.parseAsync(argv, { from: "user" });
}

describe("appkit mcp", () => {
  let log: ReturnType<typeof vi.spyOn>;
  let errLog: ReturnType<typeof vi.spyOn>;
  let binDir: string;
  // The unauthenticated /.well-known/databricks-config read that tells a unified host apart.
  let hostConfig: ReturnType<typeof vi.fn>;
  // The profile step 3's `ug mcp add` signs in with, when that command is printed.
  const addedProfile = () =>
    log.mock.calls
      .flat()
      .find((msg: string) => msg.startsWith("     $ ug mcp add "))
      ?.match(/--profile (\S+) --names/)?.[1];
  // Without a profile checked for this workspace, Claude Code would sign in as whatever ug has saved.
  const expectNoProfile = () => {
    const out = log.mock.calls.flat().join("\n");
    expect(out).not.toContain("ug mcp add");
    expect(out).toContain(
      "     Not printed: no Databricks CLI profile for this workspace was found",
    );
  };
  beforeEach(() => {
    binDir = fs.mkdtempSync(
      path.join(process.env.TMPDIR ?? os.tmpdir(), "mcp-bin-"),
    );
    for (const cmd of ["ug", "databricks"]) {
      fs.writeFileSync(path.join(binDir, cmd), "", { mode: 0o755 });
    }
    vi.stubEnv("PATH", binDir);
    vi.stubEnv("DATABRICKS_CONFIG_FILE", undefined);
    // ug's saved state (~/.ucode/state.json) is read too: never the developer's own.
    vi.stubEnv("HOME", binDir);
    // What a single-workspace host answers.
    hostConfig = vi.fn(async () =>
      Response.json({ host_type: "workspace", workspace_id: "123" }),
    );
    vi.stubGlobal("fetch", hostConfig);
    calls.length = 0;
    rawCalls.length = 0;
    process.exitCode = undefined;
    log = vi.spyOn(console, "log").mockImplementation(() => {});
    errLog = vi.spyOn(console, "error").mockImplementation(() => {});
    respond = (args) => {
      if (args[0] === "auth" && args[1] === "profiles") return ok(PROFILES);
      if (args[0] === "auth")
        return ok(
          JSON.stringify({
            details: {
              host: "https://ws.example.com/",
              configuration: {
                // Like the CLI: the profile --profile names, else the default one.
                profile: {
                  value: args.includes("--profile")
                    ? args[args.indexOf("--profile") + 1]
                    : "DEFAULT",
                },
                workspace_id: { value: "123" },
              },
            },
          }),
        );
      if (args[1] === "get")
        return args[2].startsWith(APP_PERMS) ? appAcl() : notFound;
      return ok();
    };
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    fs.rmSync(binDir, { recursive: true, force: true });
    process.exitCode = undefined;
  });

  it("creates the service with source_app and no include_tool_selectors, then prints the next steps", async () => {
    await run("register", FQN, "--app", "my-app");
    const [post] = api("post");
    expect(post[2]).toBe(
      "/api/2.1/unity-catalog/mcp-services?mcp_service_id=my_app&parent=schemas%2Fmain.default",
    );
    expect(body(post)).toEqual({
      config: { source_app: { name: "my-app", mcp_path: "/mcp" } },
    });
    expect(log).toHaveBeenCalledWith(`✔ Registered ${FQN} (app my-app)`);
    expect(log).toHaveBeenCalledWith("\nNext steps\n");
    expect(log).toHaveBeenCalledWith("  1  Sign in (each user, once)");
    expect(log).toHaveBeenCalledWith(
      `     https://ws.example.com/mcp-service-login?name=${FQN}&o=123\n`,
    );
    expect(log).toHaveBeenCalledWith(
      "  2  Use it from Genie One or a connector",
    );
    expect(log).toHaveBeenCalledWith(
      `     https://ws.example.com/ai-gateway/mcp-services/${FQN}\n`,
    );
    expect(log).toHaveBeenCalledWith("  3  Add it to Claude Code");
    // A single-workspace host: the bare host, the workspace key ug already has for it. The profile
    // that registered the service is the one ug saves for it, not one ug had saved before.
    expect(hostConfig).toHaveBeenCalledWith(
      "https://ws.example.com/.well-known/databricks-config",
      expect.objectContaining({ redirect: "error" }),
    );
    expect(log).toHaveBeenCalledWith(
      `     $ ug mcp add --agents claude --profile DEFAULT --names ${FQN}`,
    );
    expect(log).toHaveBeenCalledWith(
      `     ug set up for another workspace? Run first: ug configure --workspace https://ws.example.com --profile DEFAULT`,
    );
    // The whole output, as plain text: stdout here is not a terminal.
    expect(log.mock.calls.map(([msg]: string[]) => msg)).toEqual([
      `✔ Registered ${FQN} (app my-app)`,
      "\nNext steps\n",
      "  1  Sign in (each user, once)",
      `     https://ws.example.com/mcp-service-login?name=${FQN}&o=123\n`,
      "  2  Use it from Genie One or a connector",
      `     https://ws.example.com/ai-gateway/mcp-services/${FQN}\n`,
      "  3  Add it to Claude Code",
      `     $ ug mcp add --agents claude --profile DEFAULT --names ${FQN}`,
      "     ug set up for another workspace? Run first: ug configure --workspace https://ws.example.com --profile DEFAULT",
    ]);
    // ug sets up Claude Desktop itself, through its plugins.
    expect(log.mock.calls.flat().join("\n")).not.toContain("Claude Desktop");
    expect(log.mock.calls.flat().join("\n")).not.toContain("uv tool install");
    expect(log.mock.calls.flat().join("\n")).not.toContain(
      "no Databricks CLI profile",
    );
    expect(api("get")).toHaveLength(1);
    expect(process.exitCode).toBeUndefined();
  });

  it("colors the output on a terminal, and not with NO_COLOR", async () => {
    const isTTY = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");
    Object.defineProperty(process.stdout, "isTTY", {
      value: true,
      configurable: true,
    });
    try {
      vi.stubEnv("NO_COLOR", "");
      await run("register", FQN, "--app", "my-app");
      const c = pc.createColors(true);
      expect(log).toHaveBeenCalledWith(
        `${c.green("✔")} Registered ${c.bold(FQN)} ${c.dim("(app my-app)")}`,
      );
      expect(log).toHaveBeenCalledWith(`\n${c.bold("Next steps")}\n`);
      expect(log).toHaveBeenCalledWith(
        `  ${c.cyan("1")}  ${c.bold("Sign in")} ${c.dim("(each user, once)")}`,
      );
      expect(log).toHaveBeenCalledWith(
        `     ${c.dim("$")} ug mcp add --agents claude --profile DEFAULT --names ${FQN}`,
      );
      expect(log).toHaveBeenCalledWith(
        `     ${c.dim("ug set up for another workspace? Run first: ug configure --workspace https://ws.example.com --profile DEFAULT")}`,
      );

      vi.stubEnv("NO_COLOR", "1");
      log.mockClear();
      await run("register", FQN, "--app", "my-app");
      expect(log.mock.calls.flat().join("\n")).not.toContain("\u001b[");
      expect(log).toHaveBeenCalledWith(`✔ Registered ${FQN} (app my-app)`);
    } finally {
      if (isTTY) Object.defineProperty(process.stdout, "isTTY", isTTY);
      else delete (process.stdout as { isTTY?: boolean }).isTTY;
    }
  });

  const UG_HINT =
    "     ug not on PATH? Install it with: uv tool install git+https://github.com/databricks/unity-gateway@73e0d197d0f454dae0b65e02f9b2d12665acae9b";
  it("prints an install hint when ug is not on PATH", async () => {
    fs.rmSync(path.join(binDir, "ug"));
    await run("register", FQN, "--app", "my-app");
    expect(addedProfile()).toBe("DEFAULT");
    expect(log).toHaveBeenCalledWith(UG_HINT);
    expect(
      log.mock.calls.filter(([msg]: string[]) =>
        msg.includes("uv tool install"),
      ),
    ).toHaveLength(1);
  });

  it("prints no client setup without a profile for this workspace, and how to create one", async () => {
    const base = respond;
    respond = (args) =>
      args[1] === "describe"
        ? ok(
            '{"details":{"host":"https://ws.example.com","configuration":{"workspace_id":{"value":"123"}}}}',
          )
        : base(args);
    await run("register", FQN, "--app", "my-app");
    expectNoProfile();
    expect(log).toHaveBeenCalledWith(
      "     Not printed: no Databricks CLI profile for this workspace was found, and ug signs in with one. Create it with `databricks auth login --host https://ws.example.com`, then run this command again with --profile <its name>.",
    );

    // On a host that may serve several workspaces, the profile to create names this one.
    hostConfig.mockImplementation(async () =>
      Response.json({ host_type: "unified" }),
    );
    log.mockClear();
    await run("register", FQN, "--app", "my-app");
    expect(log.mock.calls.flat().join("\n")).toContain(
      "Create it with `databricks auth login --host https://ws.example.com --workspace-id 123`, then",
    );

    // With a custom config file, the profile must be created there, where the clients will look.
    vi.stubEnv("DATABRICKS_CONFIG_FILE", "~/alt.databrickscfg");
    log.mockClear();
    await run("register", FQN, "--app", "my-app");
    expect(log.mock.calls.flat().join("\n")).toContain(
      `--workspace-id 123\` with DATABRICKS_CONFIG_FILE set to ${path.join(os.homedir(), "alt.databrickscfg")}, then run this command again`,
    );
  });

  it("uses the CLI's resolved profile only when `databricks auth profiles` lists it", async () => {
    // What `databricks auth describe` says with DATABRICKS_HOST and DATABRICKS_TOKEN and no config file.
    const envOnly = JSON.stringify({
      details: {
        host: "https://ws.example.com",
        configuration: {
          host: {
            value: "https://ws.example.com",
            source: { type: "environment variable", name: "DATABRICKS_HOST" },
          },
          profile: {
            value: "default",
            source: { type: "dynamic configuration" },
          },
          workspace_id: { value: "123" },
        },
      },
    });
    const base = respond;
    respond = (args) => (args[1] === "describe" ? ok(envOnly) : base(args));
    await run("register", FQN, "--app", "my-app");
    expectNoProfile();

    // DATABRICKS_CONFIG_PROFILE=dev with the host from DATABRICKS_HOST: a real profile, so it's kept.
    const envProfile = JSON.stringify({
      details: {
        host: "https://ws.example.com",
        configuration: {
          host: {
            value: "https://ws.example.com",
            source: { type: "environment variable", name: "DATABRICKS_HOST" },
          },
          profile: {
            value: "dev",
            source: {
              type: "environment variable",
              name: "DATABRICKS_CONFIG_PROFILE",
            },
          },
          workspace_id: { value: "123" },
        },
      },
    });
    respond = (args) => (args[1] === "describe" ? ok(envProfile) : base(args));
    log.mockClear();
    await run("register", FQN, "--app", "my-app");
    expect(addedProfile()).toBe("dev");
    expect(log.mock.calls.flat().join("\n")).not.toContain(
      "no Databricks CLI profile",
    );

    // No profile list (no config file): nothing proves the profile, so it's left out.
    respond = (args) =>
      args[1] === "profiles"
        ? {
            err: "Error: cannot parse config file: no configuration file found",
          }
        : args[1] === "describe"
          ? ok(envProfile)
          : base(args);
    log.mockClear();
    await run("register", FQN, "--app", "my-app");
    expectNoProfile();

    // A listed profile of the same name that points elsewhere would give Claude Code another
    // workspace's credentials: environment variables overrode its host, or it names another id.
    for (const other of [
      { name: "dev", host: "https://other.example.com", workspace_id: "123" },
      { name: "dev", host: "https://ws.example.com", workspace_id: "999" },
    ]) {
      respond = (args) =>
        args[1] === "profiles"
          ? ok(listed(other))
          : args[1] === "describe"
            ? ok(envProfile)
            : base(args);
      log.mockClear();
      await run("register", FQN, "--app", "my-app");
      expectNoProfile();
    }
    // The same hostname over http is another origin.
    respond = (args) =>
      args[1] === "profiles"
        ? ok(listed({ name: "dev", host: "http://ws.example.com" }))
        : args[1] === "describe"
          ? ok(envProfile)
          : base(args);
    log.mockClear();
    await run("register", FQN, "--app", "my-app");
    expectNoProfile();

    // The same host written without its scheme or with a trailing slash is still this host.
    respond = (args) =>
      args[1] === "profiles"
        ? ok(listed({ name: "dev", host: "ws.example.com/" }))
        : args[1] === "describe"
          ? ok(envProfile)
          : base(args);
    log.mockClear();
    await run("register", FQN, "--app", "my-app");
    expect(addedProfile()).toBe("dev");

    // The workspace id can come from the metastore assignment instead of `auth describe`; the
    // profile is checked against that final id, and dropped when no id can prove it.
    const noId =
      '{"details":{"host":"https://ws.example.com","configuration":{"profile":{"value":"dev"}}}}';
    for (const [metastore, kept] of [
      [ok('{"workspace_id":123}'), false],
      [ok('{"workspace_id":999}'), true],
      [{ err: "Error: no metastore assignment" }, false],
    ] as const) {
      respond = (args) =>
        args[1] === "profiles"
          ? ok(
              listed({
                name: "dev",
                host: "https://ws.example.com",
                workspace_id: "999",
              }),
            )
          : args[1] === "describe"
            ? ok(noId)
            : args[2] === "/api/2.1/unity-catalog/current-metastore-assignment"
              ? metastore
              : base(args);
      log.mockClear();
      await run("register", FQN, "--app", "my-app");
      if (kept) expect(addedProfile()).toBe("dev");
      else expectNoProfile();
    }

    // An explicit --profile that holds this host is kept, and no hint is printed.
    respond = base;
    log.mockClear();
    await run("register", FQN, "--app", "my-app", "--profile", "dev");
    expect(addedProfile()).toBe("dev");
    expect(log.mock.calls.flat().join("\n")).not.toContain(
      "no Databricks CLI profile",
    );

    // Even an explicit --profile is checked: DATABRICKS_HOST can override its host for this run.
    respond = (args) =>
      args[1] === "describe"
        ? ok(
            '{"details":{"host":"https://other.example.com","configuration":{"profile":{"value":"dev"},"workspace_id":{"value":"123"}}}}',
          )
        : base(args);
    log.mockClear();
    await run("register", FQN, "--app", "my-app", "--profile", "dev");
    expectNoProfile();
    expect(log.mock.calls.flat().join("\n")).toContain(
      "no Databricks CLI profile",
    );
  });

  // The one rule: only a 200 with a plain JSON object whose host_type is the string "workspace"
  // drops the selector. Every other outcome keeps it, with the note unless the host is unified.
  const json =
    (body: unknown, status = 200) =>
    async () =>
      Response.json(body, { status });
  const fails = (err: Error) => async (): Promise<Response> => {
    throw err;
  };
  const single = { host_type: "workspace", workspace_id: "123" };
  it.each<[string, () => Promise<Response>, "drop" | "keep" | "keep, no note"]>(
    [
      ["200 with host_type workspace", json(single), "drop"],
      [
        "200 with host_type WORKSPACE",
        json({ host_type: "WORKSPACE", workspace_id: 123 }),
        "drop",
      ],
      [
        "200 with host_type workspace for another workspace",
        json({ host_type: "workspace", workspace_id: "999" }),
        "keep",
      ],
      [
        "200 with host_type workspace and an array workspace_id",
        json({ host_type: "workspace", workspace_id: ["123"] }),
        "keep",
      ],
      [
        "200 with host_type workspace and no workspace_id",
        json({ host_type: "workspace" }),
        "keep",
      ],
      ["201", json(single, 201), "keep"],
      ["401", json(single, 401), "keep"],
      ["404", json(single, 404), "keep"],
      ["429", json(single, 429), "keep"],
      ["500", json(single, 500), "keep"],
      ["503", json(single, 503), "keep"],
      ["a network error", fails(new TypeError("fetch failed")), "keep"],
      [
        "a timeout",
        fails(new DOMException("The operation timed out.", "TimeoutError")),
        "keep",
      ],
      ["invalid JSON", async () => new Response("<html>"), "keep"],
      ["an empty body", async () => new Response(""), "keep"],
      ["an array body", json([single]), "keep"],
      ["a string body", json("workspace"), "keep"],
      ["a number body", json(42), "keep"],
      ["a null body", json(null), "keep"],
      ["no host_type", json({}), "keep"],
      ["a null host_type", json({ host_type: null }), "keep"],
      ["an array host_type", json({ host_type: ["workspace"] }), "keep"],
      [
        "an object host_type",
        json({ host_type: { value: "workspace" } }),
        "keep",
      ],
      ["a number host_type", json({ host_type: 1 }), "keep"],
      ["an unknown host_type", json({ host_type: "account" }), "keep"],
      ["an empty host_type", json({ host_type: "" }), "keep"],
      ["host_type unified", json({ host_type: "UNIFIED" }), "keep, no note"],
    ],
  )(
    "keeps or drops the workspace selector for a host config answering %s",
    async (_case, answer, outcome) => {
      hostConfig.mockImplementation(answer);
      await run("register", FQN, "--app", "my-app");
      const keep = outcome !== "drop";
      // Double-quoted, which every shell reads alike: `?` is a glob character in POSIX shells.
      const ws = keep
        ? '"https://ws.example.com?o=123"'
        : "https://ws.example.com";
      expect(log).toHaveBeenCalledWith(
        `     $ ug mcp add --agents claude --profile DEFAULT --names ${FQN}`,
      );
      expect(log).toHaveBeenCalledWith(
        `     ug set up for another workspace? Run first: ug configure --workspace ${ws} --profile DEFAULT`,
      );
      expect(
        log.mock.calls.flat().join("\n").includes("Could not confirm"),
      ).toBe(outcome === "keep");
      expect(errLog).not.toHaveBeenCalled();
      expect(process.exitCode).toBeUndefined();
    },
  );

  it("accepts a numeric workspace id from resolved auth", async () => {
    const base = respond;
    respond = (args) =>
      args[1] === "describe"
        ? ok(
            '{"details":{"host":"https://ws.example.com","configuration":{"workspace_id":{"value":456}}}}',
          )
        : base(args);
    await run("register", FQN, "--app", "my-app");
    expect(log).toHaveBeenCalledWith(
      `     https://ws.example.com/mcp-service-login?name=${FQN}&o=456\n`,
    );
    expect(api("get")).toHaveLength(1);
  });

  it.each([undefined, ""])(
    "falls back to the metastore assignment for workspace id %s",
    async (workspaceId) => {
      const base = respond;
      respond = (args) =>
        args[1] === "describe"
          ? ok(
              JSON.stringify({
                details: {
                  host: "https://ws.example.com",
                  configuration: { workspace_id: { value: workspaceId } },
                },
              }),
            )
          : args[2] === "/api/2.1/unity-catalog/current-metastore-assignment"
            ? ok('{"workspace_id":789}')
            : base(args);
      await run("register", FQN, "--app", "my-app", "--profile", "dev");
      expect(calls).toContainEqual([
        "api",
        "get",
        "/api/2.1/unity-catalog/current-metastore-assignment",
        "--profile",
        "dev",
      ]);
      expect(log).toHaveBeenCalledWith(
        `     https://ws.example.com/mcp-service-login?name=${FQN}&o=789\n`,
      );
    },
  );

  it.each([{ err: "Error: no metastore assignment" }, ok("{}")])(
    "prints a sign-in link without workspace id when the fallback has none: %j",
    async (fallback) => {
      const base = respond;
      respond = (args) =>
        args[1] === "profiles"
          ? ok(listed({ name: "DEFAULT", host: "https://ws.example.com" }))
          : args[1] === "describe"
            ? ok(
                '{"details":{"host":"https://ws.example.com","configuration":{"profile":{"value":"DEFAULT"}}}}',
              )
            : args[2] === "/api/2.1/unity-catalog/current-metastore-assignment"
              ? fallback
              : base(args);
      await run("register", FQN, "--app", "my-app");
      expect(log).toHaveBeenCalledWith(
        `     https://ws.example.com/mcp-service-login?name=${FQN}\n`,
      );
      expect(log.mock.calls.flat().join("\n")).not.toContain("&o=");
      expect(log).toHaveBeenCalledWith(
        `     $ ug mcp add --agents claude --profile DEFAULT --names ${FQN}`,
      );
      expect(log).toHaveBeenCalledWith(
        "     ug set up for another workspace? Run first: ug configure --workspace https://ws.example.com --profile DEFAULT",
      );
      // A single-workspace host (the default fake) needs no selector, so nothing is said.
      expect(log.mock.calls.flat().join("\n")).not.toContain(
        "Could not read the workspace id",
      );
      expect(errLog).not.toHaveBeenCalled();
      expect(process.exitCode).toBeUndefined();

      // Any other host might serve several workspaces, and none can be selected, so the Claude Code
      // setup would reach whatever workspace ug has saved: it's withheld, with the reason.
      hostConfig.mockImplementation(async () =>
        Response.json({ host_type: "unified" }),
      );
      log.mockClear();
      await run("register", FQN, "--app", "my-app");
      const out = log.mock.calls.flat().join("\n");
      expect(out).toContain(
        `https://ws.example.com/ai-gateway/mcp-services/${FQN}`,
      );
      expect(out).not.toContain("ug mcp add");
      expect(out).toContain(
        "     Not printed: the workspace id could not be read",
      );
      expect(process.exitCode).toBeUndefined();
    },
  );

  it("prints no sign-in link or Claude Code setup for a host without TLS, except this machine", async () => {
    const base = respond;
    const at = (host: string) => (args: string[]) =>
      args[1] === "profiles"
        ? ok(listed({ name: "DEFAULT", host, workspace_id: "123" }))
        : args[1] === "describe"
          ? ok(
              JSON.stringify({
                details: {
                  host,
                  configuration: {
                    profile: { value: "DEFAULT" },
                    workspace_id: { value: "123" },
                  },
                },
              }),
            )
          : base(args);
    respond = at("http://ws.example.com");
    await run("register", FQN, "--app", "my-app");
    // Unauthenticated over plain HTTP, so its host config isn't trusted either.
    expect(hostConfig).not.toHaveBeenCalled();
    const out = log.mock.calls.flat().join("\n");
    expect(out).not.toContain("ug mcp add");
    // Nor the sign-in page, which takes credentials too; the gateway URL is still printed.
    expect(out).not.toContain("mcp-service-login");
    expect(log).toHaveBeenCalledWith(
      "     Not printed: http://ws.example.com isn't served over https, so it would get your credentials unencrypted.\n",
    );
    expect(log).toHaveBeenCalledWith(
      "     Not printed: http://ws.example.com isn't served over https, so it would get your credentials unencrypted.",
    );
    expect(out).toContain(
      `http://ws.example.com/ai-gateway/mcp-services/${FQN}`,
    );

    respond = at("http://localhost:8080");
    log.mockClear();
    await run("register", FQN, "--app", "my-app");
    expect(log).toHaveBeenCalledWith(
      `     http://localhost:8080/mcp-service-login?name=${FQN}&o=123\n`,
    );
    expect(addedProfile()).toBe("DEFAULT");
    expect(log.mock.calls.flat().join("\n")).toContain(
      'Run first: ug configure --workspace "http://localhost:8080?o=123"',
    );
  });

  it("reads the host config of an https host whatever the scheme's case", async () => {
    const base = respond;
    respond = (args) =>
      args[1] === "describe"
        ? ok(
            '{"details":{"host":"HTTPS://ws.example.com","configuration":{"profile":{"value":"DEFAULT"},"workspace_id":{"value":"123"}}}}',
          )
        : base(args);
    await run("register", FQN, "--app", "my-app");
    expect(hostConfig).toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith(
      "     ug set up for another workspace? Run first: ug configure --workspace HTTPS://ws.example.com --profile DEFAULT",
    );
  });

  it("leaves out Claude Code for a profile that authenticates with a personal access token", async () => {
    const base = respond;
    for (const [profiles, describeType] of [
      [
        listed({
          name: "DEFAULT",
          host: "https://ws.example.com",
          auth_type: "pat",
        }),
        "databricks-cli",
      ],
      // Unvalidated, the list types no profile; this run's own type then tells.
      [listed({ name: "DEFAULT", host: "https://ws.example.com" }), "pat"],
    ]) {
      respond = (args) =>
        args[1] === "profiles"
          ? ok(profiles)
          : args[1] === "describe"
            ? ok(
                JSON.stringify({
                  details: {
                    host: "https://ws.example.com",
                    auth_type: describeType,
                    configuration: {
                      profile: { value: "DEFAULT" },
                      workspace_id: { value: "123" },
                    },
                  },
                }),
              )
            : base(args);
      log.mockClear();
      await run("register", FQN, "--app", "my-app");
      // `ug mcp add --profile` resets the profile to OAuth, so Claude Code isn't set up with it.
      expect(log).toHaveBeenCalledWith(
        "     Not printed: `ug mcp add` signs in with OAuth, and profile DEFAULT uses a personal access token.",
      );
    }
    // An OAuth profile is set up (the default fake).
    respond = base;
    log.mockClear();
    await run("register", FQN, "--app", "my-app");
    expect(addedProfile()).toBe("DEFAULT");
  });

  it("leaves out Claude Code for a profile in a custom config file, which it names absolute", async () => {
    vi.stubEnv("DATABRICKS_CONFIG_FILE", "~/alt.databrickscfg");
    await run("register", FQN, "--app", "my-app");
    // The shell that runs `ug mcp add` may read another config file, so it isn't printed.
    expect(log.mock.calls.flat().join("\n")).not.toContain(
      "ug mcp add --agents",
    );
    expect(log).toHaveBeenCalledWith(
      `     Not printed: \`ug mcp add\` reads the config file of the shell it runs in, and profile DEFAULT is in ${path.join(os.homedir(), "alt.databrickscfg")}.`,
    );
    vi.stubEnv("DATABRICKS_CONFIG_FILE", "alt.databrickscfg");
    log.mockClear();
    await run("register", FQN, "--app", "my-app");
    expect(log.mock.calls.flat().join("\n")).toContain(
      `profile DEFAULT is in ${path.resolve("alt.databrickscfg")}.`,
    );
  });

  it("leaves out Claude Code for a profile naming no workspace on a host not proven single-workspace", async () => {
    const base = respond;
    respond = (args) =>
      args[1] === "profiles"
        ? ok(listed({ name: "DEFAULT", host: "https://ws.example.com" }))
        : base(args);
    hostConfig.mockImplementation(async () =>
      Response.json({ host_type: "unified" }),
    );
    await run("register", FQN, "--app", "my-app");
    // ug keys the workspace by the profile's own id, so without one it couldn't select this workspace.
    expect(log).toHaveBeenCalledWith(
      "     Not printed: profile DEFAULT names no workspace id, so ug couldn't select workspace 123 with it. Add workspace_id = 123 to the profile and run this command again.",
    );
  });

  it("accepts only a workspace id made of id characters, so no control sequence reaches the terminal", async () => {
    const base = respond;
    respond = (args) =>
      args[1] === "describe"
        ? ok(
            JSON.stringify({
              details: {
                host: "https://ws.example.com",
                configuration: {
                  profile: { value: "DEFAULT" },
                  workspace_id: { value: "123\u001b]0;MARKER\u0007" },
                },
              },
            }),
          )
        : args[2] === "/api/2.1/unity-catalog/current-metastore-assignment"
          ? ok(JSON.stringify({ workspace_id: "456\u001b[2J" }))
          : base(args);
    hostConfig.mockImplementation(async () => {
      throw new TypeError("fetch failed");
    });
    await run("register", FQN, "--app", "my-app");
    const out = log.mock.calls.flat().join("\n");
    expect(out).not.toContain("\u001b");
    expect(out).toContain("the workspace id could not be read");
  });

  it("quotes shell commands so POSIX shells, cmd.exe and PowerShell all read them alike", async () => {
    // The text may be pasted on another platform than the one that printed it, so no platform check:
    // inside double quotes, `&` (a command separator in cmd.exe and POSIX shells) is literal everywhere.
    await run("register", "a.b.c&calc", "--app", "my-app");
    expect(log).toHaveBeenCalledWith(
      `     $ ug mcp add --agents claude --profile DEFAULT --names "a.b.c&calc"`,
    );

    // `%` (cmd.exe), `$` (PowerShell and POSIX shells) and `!` stay active even in double quotes, so
    // no quoting is safe everywhere: the command isn't printed.
    for (const name of ["a.b.c%PATH%", "a.b.c$(calc)", "a.b.c!x"]) {
      log.mockClear();
      await run("register", name, "--app", "my-app");
      const out = log.mock.calls.flat().join("\n");
      expect(out).not.toContain(
        "ug mcp add --agents claude --profile DEFAULT --names",
      );
      expect(out).toContain(
        "Not printed: the profile or service name holds characters",
      );
    }
  });

  it("skips relative PATH entries when finding ug", async () => {
    // ug only in a relative entry: the install hint is printed.
    const other = fs.mkdtempSync(
      path.join(process.env.TMPDIR ?? os.tmpdir(), "mcp-rel-"),
    );
    fs.renameSync(path.join(binDir, "ug"), path.join(other, "ug"));
    vi.stubEnv(
      "PATH",
      `${path.relative(process.cwd(), other)}${path.delimiter}${binDir}`,
    );
    await run("register", FQN, "--app", "my-app");
    expect(log).toHaveBeenCalledWith(UG_HINT);
    fs.rmSync(other, { recursive: true, force: true });
  });

  it("prints no Claude Code setup when the databricks CLI is only in a project's bin folder or a relative entry", async () => {
    // Registration can run such a CLI (npx puts node_modules/.bin first on PATH), but `ug mcp-proxy`
    // runs `databricks` from Claude Code's PATH, outside this project.
    for (const folder of ["node_modules", "Node_Modules"]) {
      const projectBin = path.join(binDir, "project", folder, ".bin");
      fs.mkdirSync(projectBin, { recursive: true });
      fs.renameSync(
        path.join(binDir, "databricks"),
        path.join(projectBin, "databricks"),
      );
      for (const entry of [
        projectBin,
        path.relative(process.cwd(), projectBin),
      ]) {
        vi.stubEnv("PATH", `${entry}${path.delimiter}${binDir}`);
        log.mockClear();
        await run("register", FQN, "--app", "my-app");
        const out = log.mock.calls.flat().join("\n");
        expect(out).not.toContain("ug mcp add");
        expect(out).toContain(
          "     Not printed: the `databricks` CLI was found only in a project's node_modules/.bin or a relative PATH entry, which Claude Code doesn't run.",
        );
        expect(process.exitCode).toBeUndefined();
      }
      fs.renameSync(
        path.join(projectBin, "databricks"),
        path.join(binDir, "databricks"),
      );
    }
  });

  it.each([
    ["oauth-m2m", "oauth-m2m"],
    ["azure-cli", "azure-cli"],
    ["an unknown auth type", null],
  ])(
    "prints no client setup for a profile that signs in with %s, which ug can't get a token for",
    async (label, authType) => {
      // ug gets its token from `databricks auth token`, which only covers `databricks auth login`
      // (OAuth U2M) profiles, or uses a personal access token with --use-pat.
      const base = respond;
      respond = (args) =>
        args[1] === "profiles"
          ? ok(
              listed({
                name: "DEFAULT",
                host: "https://ws.example.com",
                workspace_id: "123",
                ...(authType ? { auth_type: authType } : {}),
              }),
            )
          : args[1] === "describe"
            ? ok(
                JSON.stringify({
                  details: {
                    host: "https://ws.example.com",
                    auth_type: authType,
                    configuration: {
                      profile: { value: "DEFAULT" },
                      workspace_id: { value: "123" },
                    },
                  },
                }),
              )
            : base(args);
      await run("register", FQN, "--app", "my-app");
      const out = log.mock.calls.flat().join("\n");
      expect(out).not.toContain("ug mcp add");
      expect(out).toContain(
        `     Not printed: profile DEFAULT signs in with ${label}, and ug can get a token only for a profile from \`databricks auth login\` or one with a personal access token.`,
      );
      expect(process.exitCode).toBeUndefined();
    },
  );

  describe("with ug's saved state", () => {
    const saveUgState = (state: unknown) => {
      fs.mkdirSync(path.join(binDir, ".ucode"), { recursive: true });
      fs.writeFileSync(
        path.join(binDir, ".ucode", "state.json"),
        JSON.stringify(state),
      );
    };
    const workspace = (usePat: boolean) => ({
      workspace_id: "123",
      ...(usePat && { use_pat: true }),
    });
    const PAT_REASON =
      "ug's saved state (~/.ucode/state.json) sets this workspace or ug's active one to sign in with a personal access token, or can't be read here";

    it("prints no client setup when ug's active workspace signs in with a personal access token", async () => {
      // `ug mcp-proxy` takes use_pat from ug's active workspace whatever its --profile says.
      saveUgState({
        state_version: 3,
        current_workspace: "https://other.example.com",
        workspaces: { "https://other.example.com": workspace(true) },
      });
      await run("register", FQN, "--app", "my-app");
      const out = log.mock.calls.flat().join("\n");
      expect(out).not.toContain("ug mcp add");
      expect(out).toContain(
        `     Not printed: ug's saved state (~/.ucode/state.json) sets this workspace or ug's active one to sign in with a personal access token, or can't be read here, so Claude Code would sign in that way instead of with profile DEFAULT. Switch ug with \`ug configure --workspace https://ws.example.com --profile DEFAULT\` (without --use-pat), then run this command again.`,
      );
    });

    it("follows ug's current workspace key on a host that serves several workspaces", async () => {
      saveUgState({
        state_version: 3,
        current_workspace: "https://other.example.com",
        current_workspace_key: "https://other.example.com?w=7",
        workspaces: {
          "https://other.example.com": {
            alias_of: "https://other.example.com?w=7",
          },
          "https://other.example.com?w=7": workspace(true),
        },
      });
      await run("register", FQN, "--app", "my-app");
      expect(log.mock.calls.flat().join("\n")).toContain(
        "ug's saved state (~/.ucode/state.json) sets this workspace or ug's active one to sign in with a personal access token, or can't be read here",
      );
    });

    it.each([
      [
        // ug's key pattern doesn't match `?w=invalid`, so ug follows alias_of instead.
        "a current key ug's pattern rejects",
        {
          state_version: 3,
          current_workspace: "https://ws.example.com",
          current_workspace_key: "https://ws.example.com?w=invalid",
          workspaces: {
            "https://ws.example.com": {
              alias_of: "https://ws.example.com?w=123",
            },
            "https://ws.example.com?w=123": workspace(true),
          },
        },
      ],
      [
        "a truthy use_pat that isn't true, which Python counts as set",
        {
          state_version: 3,
          current_workspace: "https://o.example.com",
          workspaces: { "https://o.example.com": { use_pat: "yes" } },
        },
      ],
      [
        "workspaces that aren't an object, which ug fails on",
        {
          state_version: 3,
          current_workspace: "https://o.example.com",
          workspaces: ["x"],
        },
      ],
      [
        "workspaces that aren't an object under a current key that matches",
        {
          state_version: 3,
          current_workspace: "https://o.example.com",
          current_workspace_key: "https://o.example.com?w=7",
          workspaces: ["bad"],
        },
      ],
      [
        // `ug mcp add --profile` keeps the mode saved for the workspace it selects.
        "this workspace saved with a personal access token and no active workspace",
        {
          state_version: 3,
          current_workspace: null,
          workspaces: {
            "https://ws.example.com": { profile: "DEFAULT", use_pat: true },
          },
        },
      ],
      [
        "this workspace's id key saved with a personal access token",
        {
          state_version: 3,
          current_workspace: "https://other.example.com",
          workspaces: {
            "https://other.example.com": workspace(false),
            "https://ws.example.com?w=123": workspace(true),
          },
        },
      ],
      [
        "this workspace aliasing a block saved with a personal access token",
        {
          state_version: 3,
          workspaces: {
            "https://ws.example.com": {
              alias_of: "https://ws.example.com?w=123",
            },
            "https://ws.example.com?w=123": workspace(true),
          },
        },
      ],
    ])("prints no client setup with %s", async (_case, state) => {
      saveUgState(state);
      await run("register", FQN, "--app", "my-app");
      expect(log.mock.calls.flat().join("\n")).toContain(
        "ug's saved state (~/.ucode/state.json) sets this workspace or ug's active one to sign in with a personal access token, or can't be read here",
      );
    });

    it("prints no client setup when ug's state file isn't JSON Node can read, since Python's json may", async () => {
      fs.mkdirSync(path.join(binDir, ".ucode"), { recursive: true });
      fs.writeFileSync(
        path.join(binDir, ".ucode", "state.json"),
        '{"state_version":3,"current_workspace":"https://o.example.com","workspaces":{"https://o.example.com":{"use_pat":true,"x":NaN}}}',
      );
      await run("register", FQN, "--app", "my-app");
      const out = log.mock.calls.flat().join("\n");
      expect(out).not.toContain("ug mcp add");
      expect(out).toContain(PAT_REASON);
    });

    it.each([
      [
        "a PAT workspace that isn't the active one",
        {
          state_version: 3,
          current_workspace: "https://ws.example.com",
          workspaces: {
            "https://ws.example.com": workspace(false),
            "https://other.example.com": workspace(true),
          },
        },
      ],
      [
        "a PAT block for another workspace of the same host",
        {
          state_version: 3,
          current_workspace: "https://ws.example.com",
          workspaces: {
            "https://ws.example.com": workspace(false),
            "https://ws.example.com?w=999": workspace(true),
          },
        },
      ],
      [
        "another state version, which ug reads as no state",
        {
          state_version: 2,
          current_workspace: "https://other.example.com",
          workspaces: { "https://other.example.com": workspace(true) },
        },
      ],
    ])("still prints the Claude Code setup with %s", async (_case, state) => {
      saveUgState(state);
      await run("register", FQN, "--app", "my-app");
      expect(addedProfile()).toBe("DEFAULT");
    });

    it("gives a PAT profile the PAT reason, not ug's saved PAT mode", async () => {
      saveUgState({
        state_version: 3,
        current_workspace: "https://other.example.com",
        workspaces: { "https://other.example.com": workspace(true) },
      });
      const base = respond;
      respond = (args) =>
        args[1] === "profiles"
          ? ok(
              listed({
                name: "DEFAULT",
                host: "https://ws.example.com",
                auth_type: "pat",
              }),
            )
          : base(args);
      await run("register", FQN, "--app", "my-app");
      expect(log).toHaveBeenCalledWith(
        "     Not printed: `ug mcp add` signs in with OAuth, and profile DEFAULT uses a personal access token.",
      );
    });
  });

  it("accepts only a numeric workspace id, the only kind ug takes", async () => {
    const base = respond;
    respond = (args) =>
      args[1] === "describe"
        ? ok(
            JSON.stringify({
              details: {
                host: "https://ws.example.com",
                configuration: {
                  profile: { value: "DEFAULT" },
                  workspace_id: { value: "abc" },
                },
              },
            }),
          )
        : args[2] === "/api/2.1/unity-catalog/current-metastore-assignment"
          ? ok("{}")
          : base(args);
    await run("register", FQN, "--app", "my-app");
    const out = log.mock.calls.flat().join("\n");
    expect(out).toContain(
      `     https://ws.example.com/mcp-service-login?name=${FQN}\n`,
    );
    expect(out).not.toContain("abc");
  });

  it("quotes an argument that starts with `=`, which zsh would replace with a command's path", async () => {
    const base = respond;
    respond = (args) =>
      args[1] === "profiles"
        ? ok(
            listed({
              name: "=ls",
              host: "https://ws.example.com",
              workspace_id: "123",
            }),
          )
        : args[1] === "describe"
          ? ok(
              JSON.stringify({
                details: {
                  host: "https://ws.example.com",
                  configuration: {
                    profile: { value: "=ls" },
                    workspace_id: { value: "123" },
                  },
                },
              }),
            )
          : base(args);
    await run("register", FQN, "--app", "my-app");
    expect(log).toHaveBeenCalledWith(
      `     $ ug mcp add --agents claude --profile "=ls" --names ${FQN}`,
    );
  });

  it("prints no client setup when the run signed in with credentials from the environment", async () => {
    // What `auth describe` reports with DATABRICKS_TOKEN set next to a listed profile: the token,
    // not the profile, may be what registered the service.
    const withEnvToken = JSON.stringify({
      details: {
        host: "https://ws.example.com",
        configuration: {
          profile: {
            value: "DEFAULT",
            source: { type: "flag", name: "--profile" },
          },
          host: {
            source: { type: "config file", name: "/home/me/.databrickscfg" },
          },
          token: {
            value: "********",
            source: { type: "environment variable", name: "DATABRICKS_TOKEN" },
          },
          workspace_id: { value: "123" },
        },
      },
    });
    const base = respond;
    respond = (args) =>
      args[1] === "describe" ? ok(withEnvToken) : base(args);
    await run("register", FQN, "--app", "my-app");
    const out = log.mock.calls.flat().join("\n");
    expect(out).not.toContain("ug mcp add");
    expect(out).toContain(
      "     Not printed: this run signed in with credentials from DATABRICKS_TOKEN, which Claude Code doesn't get",
    );

    // Settings that don't change who signs in may still come from the environment.
    respond = (args) =>
      args[1] === "describe"
        ? ok(
            JSON.stringify({
              details: {
                host: "https://ws.example.com",
                configuration: {
                  profile: {
                    value: "DEFAULT",
                    source: {
                      type: "environment variable",
                      name: "DATABRICKS_CONFIG_PROFILE",
                    },
                  },
                  warehouse_id: {
                    value: "abc",
                    source: {
                      type: "environment variable",
                      name: "DATABRICKS_WAREHOUSE_ID",
                    },
                  },
                  workspace_id: { value: "123" },
                },
              },
            }),
          )
        : base(args);
    log.mockClear();
    await run("register", FQN, "--app", "my-app");
    expect(addedProfile()).toBe("DEFAULT");
  });

  it("leaves out the Claude Code command for a service name with a comma, which ug reads as a list", async () => {
    await run("register", "main.default.my,app", "--app", "my-app");
    expect(log).toHaveBeenCalledWith(
      "     Not printed: `ug mcp add --names` reads the comma in main.default.my,app as a list of names.",
    );
    expect(log.mock.calls.flat().join("\n")).not.toContain(
      "ug mcp add --agents",
    );
    // The gateway URL addresses the service by its encoded name.
    expect(log).toHaveBeenCalledWith(
      "     https://ws.example.com/ai-gateway/mcp-services/main.default.my%2Capp\n",
    );
  });

  it("prints the install hint when ug is missing even if step 3 is held back", async () => {
    fs.rmSync(path.join(binDir, "ug"));
    const base = respond;
    respond = (args) =>
      args[1] === "describe"
        ? ok(
            '{"details":{"host":"https://ws.example.com","configuration":{"workspace_id":{"value":"123"}}}}',
          )
        : base(args);
    await run("register", FQN, "--app", "my-app");
    expectNoProfile();
    expect(log).toHaveBeenCalledWith(UG_HINT);
  });

  it.each(["node_modules", "Node_Modules"])(
    "skips %s folders, which npx puts first on PATH, when finding ug",
    async (folder) => {
      const projectBin = path.join(binDir, "project", folder, ".bin");
      fs.mkdirSync(projectBin, { recursive: true });
      fs.renameSync(path.join(binDir, "ug"), path.join(projectBin, "ug"));
      vi.stubEnv("PATH", `${projectBin}${path.delimiter}${binDir}`);
      await run("register", FQN, "--app", "my-app");
      expect(log).toHaveBeenCalledWith(UG_HINT);
    },
  );

  it("ignores non-executable files and directories when finding ug on PATH", async () => {
    fs.chmodSync(path.join(binDir, "ug"), 0o644);
    const other = path.join(binDir, "other");
    fs.mkdirSync(path.join(other, "ug"), { recursive: true });
    vi.stubEnv("PATH", `${binDir}${path.delimiter}${other}`);
    await run("register", FQN, "--app", "my-app");
    expect(log).toHaveBeenCalledWith(UG_HINT);
    expect(process.exitCode).toBeUndefined();
  });

  it("updates with PATCH, keeping tool selectors and rate limits and dropping source_connection", async () => {
    respond = (args) =>
      args[1] === "describe"
        ? ok('{"details":{"host":"https://h"}}')
        : args[1] === "get"
          ? ok(
              JSON.stringify({
                etag: "e/1",
                config: {
                  source_connection: { name: "c", options: {} },
                  include_tool_selectors: [{ name: "t" }],
                  rate_limits: [{ calls: 5 }],
                },
              }),
            )
          : ok();
    await run("register", FQN, "--app", "my-app");
    expect(api("post")).toHaveLength(0);
    expect(log).toHaveBeenCalledWith(`✔ Updated ${FQN} (app my-app)`);
    const [patch] = api("patch");
    // The etag from the GET guards against overwriting a concurrent change.
    expect(patch[2]).toBe(
      `/api/2.1/unity-catalog/mcp-services/${FQN}?update_mask=config&etag=e%2F1`,
    );
    expect(body(patch)).toEqual({
      config: {
        source_app: { name: "my-app", mcp_path: "/mcp" },
        include_tool_selectors: [{ name: "t" }],
        rate_limits: [{ calls: 5 }],
      },
    });
  });

  it("keeps service_policies and every other existing config field on re-register, overriding only source_app", async () => {
    const existingConfig = {
      source_app: { name: "old-app", mcp_path: "/old" },
      service_policies: [{ policy: "main.default.pii_guard" }],
      include_tool_selectors: [{ name: "t" }],
      rate_limits: [{ calls: 5 }],
      some_future_field: { enabled: true },
    };
    respond = (args) =>
      args[1] === "describe"
        ? ok('{"details":{"host":"https://h"}}')
        : args[1] === "get"
          ? ok(JSON.stringify({ etag: "e", config: existingConfig }))
          : ok();
    await run("register", FQN, "--app", "my-app");
    const [patch] = api("patch");
    expect(body(patch)).toEqual({
      config: {
        ...existingConfig,
        source_app: { name: "my-app", mcp_path: "/mcp" },
      },
    });
  });

  it("sends a large config in a file, not as an argument the OS would reject (E2BIG)", async () => {
    const include_tool_selectors = Array.from({ length: 600 }, (_, i) => ({
      name: `${i}`.padStart(239, "t"),
    }));
    respond = (args) =>
      args[1] === "describe"
        ? ok('{"details":{"host":"https://h"}}')
        : args[1] === "get"
          ? ok(
              JSON.stringify({
                etag: "e",
                config: {
                  source_app: { name: "my-app", mcp_path: "/mcp" },
                  include_tool_selectors,
                },
              }),
            )
          : ok();
    await run("register", FQN, "--app", "my-app");
    const raw = rawCalls.find((c) => c[1] === "patch");
    expect(raw?.[3]).toBe("--json");
    for (const c of rawCalls)
      for (const a of c) expect(a.length).toBeLessThan(500);
    expect(body(api("patch")[0]).config.include_tool_selectors).toEqual(
      include_tool_selectors,
    );
    expect(errLog).not.toHaveBeenCalled();
  });

  it("passes bodies as a private absolute-path file, never `@-` or a cwd-relative path, and removes it", async () => {
    // Older CLIs read `@-` as a file named "-" in the cwd, which a cloned project could plant.
    await run("register", FQN, "--app", "my-app", "--grant", "a@x.com");
    const files = rawCalls
      .filter((c) => c.includes("--json"))
      .map((c) => c[c.indexOf("--json") + 1]);
    expect(files.length).toBe(3);
    for (const f of files) {
      expect(f).toMatch(/^@/);
      const file = f.slice(1);
      expect(path.isAbsolute(file)).toBe(true);
      expect(path.basename(path.dirname(file))).toMatch(/^appkit-mcp-/);
      expect(fs.existsSync(path.dirname(file))).toBe(false);
    }
  });

  it("does not update a service whose current config or etag can't be read", async () => {
    const bad = [
      "{",
      "",
      "{}",
      '{"etag":"e","config":null}',
      '{"etag":"e","config":[]}',
      '{"etag":"e","config":{"rate_limits":[]}}', // no source: a partial read
      '{"etag":"e","config":{"source_app":{}}}', // a source without a name
      '{"etag":"e","config":{"source_connection":{"name":""}}}',
      '{"config":{"source_app":{"name":"a"}}}', // no etag: the update can't be guarded
      '{"etag":"","config":{"source_app":{"name":"a"}}}',
    ];
    for (const out of bad) {
      calls.length = 0;
      respond = (args) => (args[1] === "get" ? ok(out) : ok());
      await run("register", FQN, "--app", "my-app");
      expect(api("patch")).toHaveLength(0);
      expect(api("post")).toHaveLength(0);
    }
    expect(errLog.mock.calls[0][0]).toContain("Could not parse");
    for (const [msg] of errLog.mock.calls.slice(1)) {
      expect(msg).toContain(
        `Could not read the current config and etag of MCP Service ${FQN}`,
      );
    }
    expect(errLog).toHaveBeenCalledTimes(bad.length);
    expect(process.exitCode).toBe(1);
  });

  it("rejects invalid app names (including unresolved bundle variables) without calling databricks", async () => {
    await run("register", FQN, "--app", "../../sql/x?y=");
    expect(errLog.mock.calls[0][0]).toContain(
      'Invalid app name "../../sql/x?y="',
    );
    const dir = fs.mkdtempSync(
      path.join(process.env.TMPDIR ?? os.tmpdir(), "mcp-"),
    );
    fs.writeFileSync(
      path.join(dir, "databricks.yml"),
      "resources:\n  apps:\n    a:\n      name: ${var.app_name}\n",
    );
    const cwd = vi.spyOn(process, "cwd").mockReturnValue(dir);
    await run("register", FQN);
    cwd.mockRestore();
    fs.rmSync(dir, { recursive: true });
    expect(errLog.mock.calls[1][0]).toContain("pass --app <name>");
    expect(calls).toHaveLength(0);
    expect(process.exitCode).toBe(1);
  });

  it("grants EXECUTE on the service and CAN_USE on the app per principal", async () => {
    await run(
      "register",
      FQN,
      "--app",
      "my-app",
      "--grant",
      "a@x.com",
      "--grant",
      "analysts",
      "--grant",
      "11111111-2222-3333-4444-555555555555",
    );
    const patches = api("patch");
    expect(patches).toHaveLength(6);
    expect(patches[0][2]).toBe(
      `/api/2.1/unity-catalog/permissions/mcp_service/${FQN}`,
    );
    expect(body(patches[0])).toEqual({
      changes: [{ principal: "a@x.com", add: ["EXECUTE"] }],
    });
    expect(patches[1][2]).toBe("/api/2.0/permissions/apps/my-app");
    expect(body(patches[1]).access_control_list[0]).toEqual({
      user_name: "a@x.com",
      permission_level: "CAN_USE",
    });
    expect(body(patches[3]).access_control_list[0]).toEqual({
      group_name: "analysts",
      permission_level: "CAN_USE",
    });
    expect(body(patches[5]).access_control_list[0]).toEqual({
      service_principal_name: "11111111-2222-3333-4444-555555555555",
      permission_level: "CAN_USE",
    });
  });

  it("leaves an app manager's CAN_MANAGE in place and fails closed on an unreadable app ACL", async () => {
    const base = respond;
    const withAppPerms = (perms: ReturnType<typeof ok>) => (args: string[]) =>
      args[1] === "get" && args[2].startsWith(APP_PERMS) ? perms : base(args);
    respond = withAppPerms(
      appAcl([
        {
          user_name: "Boss@x.com",
          all_permissions: [
            { permission_level: "CAN_MANAGE", inherited: false },
          ],
        },
      ]),
    );
    await run(
      "register",
      FQN,
      "--app",
      "my-app",
      "--grant",
      "boss@x.com",
      "--grant",
      "a@x.com",
    );
    const appPatches = api("patch").filter((c) => c[2].startsWith(APP_PERMS));
    expect(appPatches).toHaveLength(1);
    expect(body(appPatches[0]).access_control_list[0].user_name).toBe(
      "a@x.com",
    );
    expect(
      api("patch").filter((c) => c[2].includes("/mcp_service/")),
    ).toHaveLength(2);
    expect(errLog).not.toHaveBeenCalled();

    // The ACL is read again just before each principal's patch, so a promotion
    // that lands after an earlier principal's grant is seen and kept.
    calls.length = 0;
    let reads = 0;
    respond = (args) =>
      args[1] === "get" && args[2].startsWith(APP_PERMS)
        ? appAcl(
            ++reads === 1
              ? []
              : [
                  {
                    user_name: "boss@x.com",
                    all_permissions: [{ permission_level: "CAN_MANAGE" }],
                  },
                ],
          )
        : base(args);
    await run(
      "register",
      FQN,
      "--app",
      "my-app",
      "--grant",
      "a@x.com",
      "--grant",
      "boss@x.com",
    );
    expect(reads).toBe(2);
    const later = api("patch").filter((c) => c[2].startsWith(APP_PERMS));
    expect(later.map((c) => body(c).access_control_list[0].user_name)).toEqual([
      "a@x.com",
    ]);

    calls.length = 0;
    respond = withAppPerms(ok("{}"));
    await run("register", FQN, "--app", "my-app", "--grant", "a@x.com");
    expect(errLog.mock.calls[0][0]).toBe(
      `Granted EXECUTE on ${FQN} to a@x.com, but not CAN_USE on app my-app: Could not read the permissions of app my-app.`,
    );
    expect(api("patch").filter((c) => c[2].startsWith(APP_PERMS))).toEqual([]);
    expect(process.exitCode).toBe(1);
  });

  it("does not patch CAN_USE when the principal's ACL entry lacks its permission levels", async () => {
    const base = respond;
    for (const entry of [
      { user_name: "boss@x.com" },
      { user_name: "boss@x.com", all_permissions: [{}] },
    ]) {
      calls.length = 0;
      errLog.mockClear();
      respond = (args) =>
        args[1] === "get" && args[2].startsWith(APP_PERMS)
          ? appAcl([entry])
          : base(args);
      await run("register", FQN, "--app", "my-app", "--grant", "boss@x.com");
      expect(errLog.mock.calls[0][0]).toBe(
        `Granted EXECUTE on ${FQN} to boss@x.com, but not CAN_USE on app my-app: Could not read the permissions of boss@x.com on app my-app.`,
      );
      expect(api("patch").filter((c) => c[2].startsWith(APP_PERMS))).toEqual(
        [],
      );
      expect(process.exitCode).toBe(1);
    }
  });

  it("warns but succeeds when the workspace host can't be read after registering", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const base = respond;
    respond = (args) =>
      args[0] === "auth" ? { err: "Error: no host" } : base(args);
    await run("register", FQN, "--app", "my-app");
    expect(api("post")).toHaveLength(1);
    expect(warn.mock.calls[0][0]).toContain(
      `Append /ai-gateway/mcp-services/${FQN} to your workspace URL.`,
    );
    expect(errLog).not.toHaveBeenCalled();
    expect(log.mock.calls.flat().join("\n")).not.toContain("Next steps");
    expect(process.exitCode).toBeUndefined();
  });

  it("grants nothing on the app when the EXECUTE grant fails", async () => {
    const base = respond;
    respond = (args) =>
      args[1] === "patch" && args[2].includes("/mcp_service/")
        ? { err: "Error: PERMISSION_DENIED" }
        : base(args);
    await run("register", FQN, "--app", "my-app", "--grant", "a@x.com");
    expect(errLog.mock.calls[0][0]).toBe("Error: PERMISSION_DENIED");
    expect(calls.filter((c) => c[2].startsWith(APP_PERMS))).toEqual([]);
    expect(process.exitCode).toBe(1);
  });

  it("explains a workspace without App sources enabled", async () => {
    respond = (args) =>
      args[1] === "get"
        ? notFound
        : args[1] === "post"
          ? { err: "Error: unknown field: source_app" }
          : ok();
    await run("register", FQN, "--app", "my-app");
    expect(errLog.mock.calls[0][0]).toContain(
      "databricks.unitycatalog.aigov.enableMcpAppSource",
    );
    expect(process.exitCode).toBe(1);
  });

  it("does not report an app-not-found error mentioning source_app as flag-off", async () => {
    respond = (args) =>
      args[1] === "get"
        ? notFound
        : { err: "Error: app 'x' not found (config.source_app.name)" };
    await run("register", FQN, "--app", "my-app");
    expect(errLog.mock.calls[0][0]).toBe(
      "Error: app 'x' not found (config.source_app.name)",
    );
    expect(process.exitCode).toBe(1);
  });

  it("passes other errors through with a non-zero exit", async () => {
    respond = (args) =>
      args[1] === "get" ? notFound : { err: "Error: PERMISSION_DENIED" };
    await run("register", FQN, "--app", "my-app");
    expect(errLog.mock.calls[0][0]).toBe("Error: PERMISSION_DENIED");
    expect(process.exitCode).toBe(1);
  });

  it("passes --profile to every databricks call", async () => {
    await run(
      "register",
      FQN,
      "--app",
      "my-app",
      "--grant",
      "g",
      "--profile",
      "dev",
    );
    expect(calls.length).toBeGreaterThan(3);
    for (const c of calls) expect(c.slice(-2)).toEqual(["--profile", "dev"]);
    expect(addedProfile()).toBe("dev");
  });

  it("reads the app name from databricks.yml", async () => {
    const dir = fs.mkdtempSync(
      path.join(process.env.TMPDIR ?? os.tmpdir(), "mcp-"),
    );
    fs.writeFileSync(
      path.join(dir, "databricks.yml"),
      "resources:\n  apps:\n    a:\n      name: bundle-app\n",
    );
    const cwd = vi.spyOn(process, "cwd").mockReturnValue(dir);
    await run("register", FQN);
    cwd.mockRestore();
    fs.rmSync(dir, { recursive: true });
    expect(body(api("post")[0]).config.source_app.name).toBe("bundle-app");
  });

  it("rejects a databricks.yml app without a name instead of using its resource key", async () => {
    for (const entry of ["prod: null", "prod: {}", "prod:\n      name: ''"]) {
      calls.length = 0;
      errLog.mockClear();
      const dir = fs.mkdtempSync(
        path.join(process.env.TMPDIR ?? os.tmpdir(), "mcp-"),
      );
      fs.writeFileSync(
        path.join(dir, "databricks.yml"),
        `resources:\n  apps:\n    ${entry}\n`,
      );
      const cwd = vi.spyOn(process, "cwd").mockReturnValue(dir);
      await run("register", FQN);
      cwd.mockRestore();
      fs.rmSync(dir, { recursive: true });
      expect(errLog.mock.calls[0][0]).toBe(
        'databricks.yml declares app "prod" without a name: pass --app <name>.',
      );
      expect(calls).toEqual([]);
      expect(process.exitCode).toBe(1);
    }
  });

  it("leaves any level the principal already holds on the app, such as CAN_BUILD", async () => {
    const base = respond;
    respond = (args) =>
      args[1] === "get" && args[2].startsWith(APP_PERMS)
        ? appAcl([
            {
              user_name: "builder@x.com",
              all_permissions: [{ permission_level: "CAN_BUILD" }],
            },
            {
              group_name: "readers",
              all_permissions: [
                { permission_level: "CAN_USE", inherited: true },
              ],
            },
          ])
        : base(args);
    await run(
      "register",
      FQN,
      "--app",
      "my-app",
      "--grant",
      "builder@x.com",
      "--grant",
      "readers",
      "--grant",
      "new@x.com",
    );
    const appPatches = api("patch").filter((c) => c[2].startsWith(APP_PERMS));
    expect(
      appPatches.map((c) => body(c).access_control_list[0].user_name),
    ).toEqual(["new@x.com"]);
    expect(
      api("patch").filter((c) => c[2].includes("/mcp_service/")),
    ).toHaveLength(3);
    expect(log).toHaveBeenCalledWith(
      `Granted EXECUTE on ${FQN} to builder@x.com; it already has CAN_BUILD on app my-app, left unchanged.`,
    );
    expect(errLog).not.toHaveBeenCalled();
  });

  it("fails when no app is given or found, on a bad name, and when the CLI is missing", async () => {
    const empty = fs.mkdtempSync(
      path.join(process.env.TMPDIR ?? os.tmpdir(), "mcp-"),
    );
    const cwd = vi.spyOn(process, "cwd").mockReturnValue(empty);
    await run("register", FQN);
    expect(errLog.mock.calls[0][0]).toContain("pass --app");
    cwd.mockRestore();
    fs.rmSync(empty, { recursive: true });

    await run("register", "a.b", "--app", "x");
    expect(errLog.mock.calls[1][0]).toContain("Invalid MCP service name");

    respond = () => ({ err: "", code: "ENOENT" });
    await run("register", FQN, "--app", "x");
    expect(errLog.mock.calls[2][0]).toContain("`databricks` CLI was not found");
    expect(process.exitCode).toBe(1);
  });

  it("unregister encodes the name so a # cannot truncate the path", async () => {
    await run("unregister", "a.b.c#x");
    expect(calls).toEqual([
      ["api", "delete", "/api/2.1/unity-catalog/mcp-services/a.b.c%23x"],
    ]);
  });

  it("encodes # in URLs and quotes it in the Claude Code command", async () => {
    await run("register", "a.b.c#x", "--app", "my-app");
    expect(log).toHaveBeenCalledWith(
      "     https://ws.example.com/ai-gateway/mcp-services/a.b.c%23x\n",
    );
    expect(log).toHaveBeenCalledWith(
      "     https://ws.example.com/mcp-service-login?name=a.b.c%23x&o=123\n",
    );
    expect(log).toHaveBeenCalledWith(
      `     $ ug mcp add --agents claude --profile DEFAULT --names "a.b.c#x"`,
    );
  });

  it("keeps apostrophes literal in the Claude Code command", async () => {
    await run("register", "a.b.c'x", "--app", "my-app");
    expect(log).toHaveBeenCalledWith(
      `     $ ug mcp add --agents claude --profile DEFAULT --names "a.b.c'x"`,
    );
  });

  it("unregister deletes only the service", async () => {
    await run("unregister", FQN, "--profile", "dev");
    expect(calls).toEqual([
      [
        "api",
        "delete",
        `/api/2.1/unity-catalog/mcp-services/${FQN}`,
        "--profile",
        "dev",
      ],
    ]);
  });
});
