import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { addCommand } from "./add";
import { fetchRegistryItem, fetchVerifiedNames } from "./client";

vi.mock("node:child_process", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:child_process")>()),
  spawnSync: vi.fn(),
}));

vi.mock("./client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./client")>()),
  fetchRegistryItem: vi.fn(),
  fetchVerifiedNames: vi.fn(),
}));

vi.mock("./constants", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./constants")>()),
  resolveToken: () => null,
}));

describe("registry add package manager", () => {
  let cwd: string;

  beforeEach(() => {
    cwd = fs.mkdtempSync(path.join(os.tmpdir(), "registry-pm-"));
    fs.writeFileSync(
      path.join(cwd, "package.json"),
      JSON.stringify({ name: "test-app" }),
    );
    vi.stubEnv("npm_config_user_agent", undefined);
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.mocked(fetchRegistryItem).mockResolvedValue({
      name: "pm-fixture",
      dependencies: ["kleur@4.1.5"],
      files: [],
    });
    vi.mocked(fetchVerifiedNames).mockResolvedValue(new Set(["pm-fixture"]));
    vi.mocked(spawnSync).mockReturnValue({
      pid: 0,
      output: [],
      stdout: "",
      stderr: "",
      status: 0,
      signal: null,
    });
  });

  afterEach(() => {
    fs.rmSync(cwd, { recursive: true, force: true });
    vi.restoreAllMocks();
    vi.clearAllMocks();
    vi.unstubAllEnvs();
  });

  it.each([
    ["pnpm-lock.yaml", "npm/11.8.0", "pnpm"],
    ["yarn.lock", "npm/11.8.0", "yarn"],
    ["package-lock.json", "pnpm/11.0.8", "npm"],
    ["npm-shrinkwrap.json", undefined, "npm"],
    ["bun.lock", undefined, "bun"],
    ["bun.lockb", undefined, "bun"],
    [null, undefined, "npm"],
  ] as const)(
    "installs with %s and launcher %s using %s",
    async (lockfile, userAgent, pm) => {
      if (lockfile) fs.writeFileSync(path.join(cwd, lockfile), "");
      vi.stubEnv("npm_config_user_agent", userAgent);

      await addCommand.parseAsync(["pm-fixture", "--cwd", cwd, "--yes"], {
        from: "user",
      });

      expect(spawnSync).toHaveBeenCalledExactlyOnceWith(
        pm,
        [pm === "npm" ? "install" : "add", "--", "kleur@4.1.5"],
        { cwd, stdio: "inherit" },
      );
    },
  );

  it.each([
    ["database", "lakebase"],
    ["lakebase", "database"],
  ])(
    "rejects %s beside %s before writes or installs, even with --force",
    async (next, existing) => {
      fs.mkdirSync(path.join(cwd, "server/plugins/pm-fixture"), {
        recursive: true,
      });
      const server = path.join(cwd, "server/server.ts");
      const source = `createApp({ plugins: [${existing}()] });\n`;
      fs.writeFileSync(server, source);
      const index = path.join(cwd, "server/plugins/pm-fixture/index.ts");
      fs.writeFileSync(index, "original plugin\n");
      vi.mocked(fetchRegistryItem).mockResolvedValue({
        name: "pm-fixture",
        dependencies: ["kleur@4.1.5"],
        files: [
          { type: "registry:file", path: "manifest.json", content: "{}" },
          {
            type: "registry:file",
            path: "index.ts",
            content: `export { ${next} } from './plugin';`,
          },
        ],
      });
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      vi.spyOn(process, "exit").mockImplementation(() => {
        throw new Error("exit");
      });
      const before = fs.readdirSync(cwd, { recursive: true }).sort();

      await expect(
        addCommand.parseAsync(
          ["pm-fixture", "--cwd", cwd, "--yes", "--force"],
          { from: "user" },
        ),
      ).rejects.toThrow("exit");

      expect(error).toHaveBeenCalledWith(
        expect.objectContaining({
          message: expect.stringContaining("Postgres plugin"),
        }),
      );
      expect(spawnSync).not.toHaveBeenCalled();
      expect(fs.readFileSync(server, "utf8")).toBe(source);
      expect(fs.readFileSync(index, "utf8")).toBe("original plugin\n");
      expect(fs.readdirSync(cwd, { recursive: true }).sort()).toEqual(before);
    },
  );

  it("rejects conflicts between registry items before writing either item", async () => {
    fs.mkdirSync(path.join(cwd, "server"));
    fs.writeFileSync(
      path.join(cwd, "server/server.ts"),
      "createApp({ plugins: [] });\n",
    );
    vi.mocked(fetchRegistryItem).mockImplementation(async (name) => ({
      name,
      files: [
        { type: "registry:file", path: "manifest.json", content: "{}" },
        {
          type: "registry:file",
          path: "index.ts",
          content: `export { ${name} } from './plugin';`,
        },
      ],
    }));
    vi.mocked(fetchVerifiedNames).mockResolvedValue(
      new Set(["database", "lakebase"]),
    );
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(process, "exit").mockImplementation(() => {
      throw new Error("exit");
    });
    const before = fs.readdirSync(cwd, { recursive: true }).sort();

    await expect(
      addCommand.parseAsync(["database", "lakebase", "--cwd", cwd, "--yes"], {
        from: "user",
      }),
    ).rejects.toThrow("exit");

    expect(fs.readdirSync(cwd, { recursive: true }).sort()).toEqual(before);
    expect(spawnSync).not.toHaveBeenCalled();
  });

  it("adds a UI-only item to a bundle with several apps", async () => {
    fs.writeFileSync(
      path.join(cwd, "databricks.yml"),
      "resources:\n  apps:\n    frontend: {}\n    backend: {}\n",
    );
    vi.mocked(fetchRegistryItem).mockResolvedValue({
      name: "pm-fixture",
      files: [
        {
          type: "registry:component",
          path: "banner.tsx",
          target: "components/banner.tsx",
          content: "export {};\n",
        },
      ],
    });

    await addCommand.parseAsync(["pm-fixture", "--cwd", cwd, "--yes"], {
      from: "user",
    });

    expect(fs.existsSync(path.join(cwd, "components", "banner.tsx"))).toBe(
      true,
    );
  });
});
