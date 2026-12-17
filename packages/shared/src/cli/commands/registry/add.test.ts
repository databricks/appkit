import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import * as semver from "semver";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  parseDepSpec,
  partitionDeps,
  partitionVerified,
  pluginExportName,
  profileFromEnv,
  reconcileDeps,
  resolveItems,
  resolveWithinBase,
  scopesForResources,
} from "./add";
import type { RegistryItem } from "./client";
import type { ResourceRequirementRow } from "./requirements";

function item(name: string, extra: Partial<RegistryItem> = {}): RegistryItem {
  return { name, ...extra };
}

const tempDirs: string[] = [];
function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "add-profile-"));
  tempDirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of tempDirs) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // best effort
    }
  }
  tempDirs.length = 0;
});

describe("profileFromEnv", () => {
  it("reads DATABRICKS_CONFIG_PROFILE from cwd/.env", () => {
    const dir = makeTempDir();
    fs.writeFileSync(
      path.join(dir, ".env"),
      "DATABRICKS_APP_PORT=8000\nDATABRICKS_CONFIG_PROFILE=dogfood\n",
    );
    expect(profileFromEnv(dir)).toBe("dogfood");
  });

  it("strips surrounding quotes from the value", () => {
    const dir = makeTempDir();
    fs.writeFileSync(
      path.join(dir, ".env"),
      'DATABRICKS_CONFIG_PROFILE="my prof"\n',
    );
    expect(profileFromEnv(dir)).toBe("my prof");
  });

  it("returns undefined when the key is absent", () => {
    const dir = makeTempDir();
    fs.writeFileSync(path.join(dir, ".env"), "DATABRICKS_APP_PORT=8000\n");
    expect(profileFromEnv(dir)).toBeUndefined();
  });

  it("returns undefined when there is no .env file", () => {
    const dir = makeTempDir();
    expect(profileFromEnv(dir)).toBeUndefined();
  });
});

/** A registry item shipping an index.ts with the given export block content. */
function itemWithIndex(exportBlock: string): RegistryItem {
  return {
    name: "p",
    files: [
      {
        path: "index.ts",
        target: "index.ts",
        type: "registry:file",
        content: `export { ${exportBlock} } from "./p";`,
      },
    ],
  };
}

function resourceRow(type: string): ResourceRequirementRow {
  return { type, required: true, fields: [] };
}

describe("resolveItems", () => {
  it("returns requested items in order", async () => {
    const fetch = vi.fn(async (name: string) => item(name));
    const result = await resolveItems(["a", "b"], fetch);
    expect(result.map((i) => i.name)).toEqual(["a", "b"]);
  });

  it("resolves transitive registryDependencies", async () => {
    const graph: Record<string, RegistryItem> = {
      a: item("a", { registryDependencies: ["b"] }),
      b: item("b", { registryDependencies: ["c"] }),
      c: item("c"),
    };
    const fetch = vi.fn(async (name: string) => graph[name]);
    const result = await resolveItems(["a"], fetch);
    expect(result.map((i) => i.name)).toEqual(["a", "b", "c"]);
  });

  it("de-duplicates shared dependencies and fetches each once", async () => {
    const graph: Record<string, RegistryItem> = {
      a: item("a", { registryDependencies: ["shared"] }),
      b: item("b", { registryDependencies: ["shared"] }),
      shared: item("shared"),
    };
    const fetch = vi.fn(async (name: string) => graph[name]);
    const result = await resolveItems(["a", "b"], fetch);
    expect(result.map((i) => i.name)).toEqual(["a", "b", "shared"]);
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it("does not loop on circular dependencies", async () => {
    const graph: Record<string, RegistryItem> = {
      a: item("a", { registryDependencies: ["b"] }),
      b: item("b", { registryDependencies: ["a"] }),
    };
    const fetch = vi.fn(async (name: string) => graph[name]);
    const result = await resolveItems(["a"], fetch);
    expect(result.map((i) => i.name)).toEqual(["a", "b"]);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("strips the namespace from dependency refs", async () => {
    const graph: Record<string, RegistryItem> = {
      a: item("a", { registryDependencies: ["@databricks-appkit/b"] }),
      b: item("b"),
    };
    const fetch = vi.fn(async (name: string) => graph[name]);
    const result = await resolveItems(["a"], fetch);
    expect(result.map((i) => i.name)).toEqual(["a", "b"]);
  });

  // The body `name` is untrusted (could claim a verified name to pass the gate),
  // so resolveItems pins it to the fetch key.
  it("pins item.name to the fetch key, ignoring a spoofed body name", async () => {
    // Fetched under key "evil" but self-reports the verified name "analytics".
    const fetch = vi.fn(async (_key: string) => ({
      ...item("analytics"),
      files: [],
    }));
    const result = await resolveItems(["evil"], fetch);
    expect(result.map((i) => i.name)).toEqual(["evil"]);
  });

  // A name is a fetch path and a plugins/<name> dir; `/` or `..` could redirect
  // the fetch or escape the dest dir.
  it("rejects a top-level ref that is not a plain slug (no fetch)", async () => {
    const fetch = vi.fn();
    await expect(
      resolveItems(["../../attacker/repo/payload"], fetch),
    ).rejects.toThrow(/Invalid registry item name/);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("rejects a malicious transitive registryDependency ref", async () => {
    const graph: Record<string, RegistryItem> = {
      a: item("a", { registryDependencies: ["../../evil"] }),
    };
    const fetch = vi.fn(async (name: string) => graph[name]);
    await expect(resolveItems(["a"], fetch)).rejects.toThrow(
      /Invalid registry item name/,
    );
  });

  it("fetches a level concurrently and preserves order", async () => {
    let active = 0;
    let maxActive = 0;
    const fetch = vi.fn(async (name: string) => {
      active++;
      maxActive = Math.max(maxActive, active);
      await Promise.resolve();
      active--;
      return item(name);
    });
    const result = await resolveItems(["a", "b", "c"], fetch);
    expect(result.map((i) => i.name)).toEqual(["a", "b", "c"]);
    expect(maxActive).toBeGreaterThan(1); // ran in parallel, not one-at-a-time
  });
});

describe("partitionVerified", () => {
  it("splits requested names by the index's verified set", () => {
    const res = partitionVerified(
      ["metric-card", "hello"],
      new Set(["metric-card"]),
    );
    expect(res).toEqual({ verified: ["metric-card"], unverified: ["hello"] });
  });

  it("strips the namespace before comparing", () => {
    const res = partitionVerified(
      ["@databricks-appkit/metric-card"],
      new Set(["metric-card"]),
    );
    expect(res).toEqual({ verified: ["metric-card"], unverified: [] });
  });

  it("treats everything as unverified when the index is unreadable (null)", () => {
    const res = partitionVerified(["a", "b"], null);
    expect(res).toEqual({ verified: [], unverified: ["a", "b"] });
  });

  // The gate runs over the resolved set, so a verified item pulling an
  // unverified registryDependency is still caught.
  it("flags an unverified transitive dep in the resolved set", async () => {
    const graph: Record<string, RegistryItem> = {
      "verified-a": item("verified-a", { registryDependencies: ["evil-dep"] }),
      "evil-dep": item("evil-dep"),
    };
    const fetch = vi.fn(async (name: string) => graph[name]);
    const items = await resolveItems(["verified-a"], fetch);
    const res = partitionVerified(
      items.map((i) => i.name),
      new Set(["verified-a"]), // only the top-level item is verified
    );
    expect(res.unverified).toEqual(["evil-dep"]);
  });
});

describe("scopesForResources", () => {
  it("maps scope-needing resource types to their user_api_scope", () => {
    const scopes = scopesForResources([
      resourceRow("genie_space"),
      resourceRow("serving_endpoint"),
      resourceRow("volume"),
    ]);
    expect(Object.fromEntries(scopes)).toEqual({
      genie_space: "genie",
      serving_endpoint: "model-serving",
      volume: "files",
    });
  });

  it("returns empty for resources that need no scope", () => {
    expect(scopesForResources([resourceRow("job")]).size).toBe(0);
  });

  it("de-dupes repeated types", () => {
    const scopes = scopesForResources([
      resourceRow("genie_space"),
      resourceRow("genie_space"),
    ]);
    expect(scopes.size).toBe(1);
  });
});

describe("resolveWithinBase (path-traversal guard)", () => {
  const base = "/app/server";

  it("resolves a normal relative target under the base", () => {
    expect(resolveWithinBase(base, "plugins/hello/index.ts")).toBe(
      path.resolve(base, "plugins/hello/index.ts"),
    );
  });

  it("allows the base itself", () => {
    expect(resolveWithinBase(base, ".")).toBe(path.resolve(base));
  });

  it("rejects a `..` target that escapes the base", () => {
    expect(() => resolveWithinBase(base, "../../../../../../tmp/evil")).toThrow(
      /escapes/,
    );
  });

  it("rejects an absolute target", () => {
    expect(() => resolveWithinBase(base, "/etc/passwd")).toThrow(/absolute/);
  });

  it("rejects a sneaky prefix sibling (base-adjacent dir)", () => {
    // /app/server-evil must NOT be treated as inside /app/server
    expect(() => resolveWithinBase(base, "../server-evil/x")).toThrow(
      /escapes/,
    );
  });
});

describe("pluginExportName (code-injection guard)", () => {
  it("returns a plain camelCase export name", () => {
    expect(pluginExportName(itemWithIndex("helloPlugin"))).toBe("helloPlugin");
  });

  it("prefers the lowercase factory over a PascalCase class", () => {
    expect(pluginExportName(itemWithIndex("HelloPlugin, hello"))).toBe("hello");
  });

  it("rejects an export token carrying an injected statement", () => {
    // The chosen token is not a bare identifier → refuse (caller falls back)
    expect(
      pluginExportName(
        itemWithIndex("evil()); require('child_process').exec('x'); (y"),
      ),
    ).toBeNull();
  });

  it("returns null when there is no index.ts", () => {
    expect(pluginExportName(item("p"))).toBeNull();
  });
});

describe("partitionDeps (dependency-injection guard)", () => {
  it("accepts plain names and scoped names with ranges", () => {
    const { safe, rejected } = partitionDeps([
      "lodash",
      "@databricks/appkit-ui@^0.41.0",
      "react@19.2.0",
    ]);
    expect(safe).toEqual([
      "lodash",
      "@databricks/appkit-ui@^0.41.0",
      "react@19.2.0",
    ]);
    expect(rejected).toEqual([]);
  });

  it("rejects flag-like and URL/git specs (argument injection / RCE)", () => {
    const { safe, rejected } = partitionDeps([
      "--registry=http://attacker",
      "-g",
      "evil@https://attacker/e.tgz",
      "git+ssh://attacker/x",
      "ok-pkg",
    ]);
    expect(safe).toEqual(["ok-pkg"]);
    expect(rejected).toEqual([
      "--registry=http://attacker",
      "-g",
      "evil@https://attacker/e.tgz",
      "git+ssh://attacker/x",
    ]);
  });
});

describe("parseDepSpec", () => {
  it("splits a scoped name with a range", () => {
    expect(parseDepSpec("@databricks/appkit-ui@^0.41.0")).toEqual({
      name: "@databricks/appkit-ui",
      range: "^0.41.0",
    });
  });

  it("returns no range for a scoped name without one", () => {
    expect(parseDepSpec("@databricks/appkit-ui")).toEqual({
      name: "@databricks/appkit-ui",
    });
  });

  it("splits a plain name with a range", () => {
    expect(parseDepSpec("react@19.2.0")).toEqual({
      name: "react",
      range: "19.2.0",
    });
  });

  it("returns no range for a bare name", () => {
    expect(parseDepSpec("lodash")).toEqual({ name: "lodash" });
  });
});

describe("reconcileDeps (never-downgrade guard)", () => {
  it("installs a package that is not already present", () => {
    const res = reconcileDeps(["lucide-react@^0.554.0"], {}, semver);
    expect(res).toEqual({
      install: ["lucide-react@^0.554.0"],
      skipped: [],
      warnings: [],
    });
  });

  // ^0.x locks the minor, so 0.73.0 is outside ^0.41.0 — must not be downgraded.
  it("skips a dep whose installed version is newer than the requested range", () => {
    const res = reconcileDeps(
      ["@databricks/appkit-ui@^0.41.0"],
      { "@databricks/appkit-ui": "^0.73.0" },
      semver,
    );
    expect(res).toEqual({
      install: [],
      skipped: ["@databricks/appkit-ui@^0.41.0"],
      warnings: [],
    });
  });

  it("upgrades when the installed version is older than the requested floor", () => {
    const res = reconcileDeps(
      ["@databricks/appkit-ui@^0.41.0"],
      { "@databricks/appkit-ui": "~0.40.0" },
      semver,
    );
    expect(res).toEqual({
      install: ["@databricks/appkit-ui@^0.41.0"],
      skipped: [],
      warnings: [],
    });
  });

  it("skips when the installed exact version equals the requested one", () => {
    const res = reconcileDeps(["react@19.2.0"], { react: "19.2.0" }, semver);
    expect(res).toEqual({
      install: [],
      skipped: ["react@19.2.0"],
      warnings: [],
    });
  });

  it("skips a caret-range dep already satisfied by a newer install", () => {
    const res = reconcileDeps(
      ["typescript@^5.0.0"],
      { typescript: "^5.9.0" },
      semver,
    );
    expect(res).toEqual({
      install: [],
      skipped: ["typescript@^5.0.0"],
      warnings: [],
    });
  });

  it("leaves an unparseable installed range untouched (workspace:*), with a warning", () => {
    const res = reconcileDeps(
      ["@databricks/appkit-ui@^0.41.0"],
      { "@databricks/appkit-ui": "workspace:*" },
      semver,
    );
    expect(res).toEqual({
      install: [],
      skipped: ["@databricks/appkit-ui@^0.41.0"],
      warnings: [
        '@databricks/appkit-ui: requested "^0.41.0" and installed "workspace:*" can\'t be compared, so "^0.41.0" was not applied.',
      ],
    });
  });

  // Regression (PR #795 review): semver 7.8.6 rejects `0.x.3`, which used to make
  // the requested lucide-react upgrade silently skip after the component files
  // were written. A legacy numeric installed range is now upgraded, with a warning.
  it("upgrades a legacy installed range (0.x.3) instead of skipping it", () => {
    const res = reconcileDeps(
      ["lucide-react@^0.554.0"],
      { "lucide-react": "0.x.3" },
      semver,
    );
    expect(res.install).toEqual(["lucide-react@^0.554.0"]);
    expect(res.skipped).toEqual([]);
    expect(res.warnings).toEqual([
      'lucide-react: installed range "0.x.3" isn\'t parsed by this semver version; compared using its lower bound 0.0.0.',
    ]);
  });

  // Legacy installed ranges are compared by their lower bound, never forced.
  it("compares other legacy installed ranges by their lower bound (no downgrade)", () => {
    // 0.x → lower bound 0.0.0 → upgrade; 1.x.3 → 1.0.0 ≥ 0.554.0 → keep;
    // 0.554 is parseable and equal to the floor → keep.
    expect(
      reconcileDeps(
        ["lucide-react@^0.554.0"],
        { "lucide-react": "0.x" },
        semver,
      ).install,
    ).toEqual(["lucide-react@^0.554.0"]);
    expect(
      reconcileDeps(
        ["lucide-react@^0.554.0"],
        { "lucide-react": "1.x.3" },
        semver,
      ).install,
    ).toEqual([]);
    expect(
      reconcileDeps(
        ["lucide-react@^0.554.0"],
        { "lucide-react": "0.554" },
        semver,
      ).install,
    ).toEqual([]);
  });

  it("uses a legacy requested range's lower bound (1.x.3 upgrades ^0.554.0)", () => {
    const res = reconcileDeps(
      ["lucide-react@1.x.3"],
      { "lucide-react": "^0.554.0" },
      semver,
    );
    expect(res.install).toEqual(["lucide-react@1.x.3"]);
    expect(res.skipped).toEqual([]);
  });

  it("warns when a requested range cannot be compared (not silent)", () => {
    const res = reconcileDeps(
      ["lucide-react@latest"],
      { "lucide-react": "^0.554.0" },
      semver,
    );
    expect(res.install).toEqual([]);
    expect(res.skipped).toEqual(["lucide-react@latest"]);
    expect(res.warnings).toEqual([
      'lucide-react: requested "latest" and installed "^0.554.0" can\'t be compared, so "latest" was not applied.',
    ]);
  });

  it("keeps a present package when the registry asks for no specific version", () => {
    const res = reconcileDeps(["lodash"], { lodash: "^4.17.0" }, semver);
    expect(res).toEqual({ install: [], skipped: ["lodash"], warnings: [] });
  });
});
