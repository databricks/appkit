import { afterEach, describe, expect, test } from "vitest";

import { classifyBranch, everyBranchRefusal } from "../guard";
import { devBranchId } from "../naming";
import {
  parseProject,
  parseResourceName,
  readBundle,
  readDeployBoundary,
  readDeployTarget,
  readLocalTarget,
} from "../targets";
import { cleanupTempApps, databricksYml, tempApp } from "./fakes";

afterEach(cleanupTempApps);

describe("parseResourceName", () => {
  test("splits project, branch, endpoint and database names", () => {
    expect(
      parseResourceName("projects/p/branches/b/endpoints/primary"),
    ).toEqual({
      project: "projects/p",
      branch: "projects/p/branches/b",
      endpoint: "projects/p/branches/b/endpoints/primary",
    });
    expect(
      parseResourceName("projects/p/branches/b/databases/databricks-postgres"),
    ).toEqual({
      project: "projects/p",
      branch: "projects/p/branches/b",
      database: "projects/p/branches/b/databases/databricks-postgres",
    });
    expect(parseResourceName("projects/p")).toEqual({ project: "projects/p" });
  });

  test("template placeholders and junk are null", () => {
    expect(parseResourceName("your_postgres_endpointPath")).toBeNull();
    expect(parseResourceName("")).toBeNull();
    expect(parseResourceName(undefined)).toBeNull();
  });
});

describe("parseProject", () => {
  test("accepts projects/<id> or a bare <id>, normalized to the resource name", () => {
    expect(parseProject("projects/my-app")).toBe("projects/my-app");
    expect(parseProject(" my-app ")).toBe("projects/my-app");
  });

  test("placeholders, branch paths and junk are null", () => {
    expect(parseProject("your_postgres_project")).toBeNull();
    expect(parseProject("projects/p/branches/b")).toBeNull();
    expect(parseProject("")).toBeNull();
    expect(parseProject(undefined)).toBeNull();
  });
});

describe("readLocalTarget", () => {
  test("reads a real .env target", () => {
    expect(
      readLocalTarget({
        LAKEBASE_PROJECT: "p",
        LAKEBASE_ENDPOINT: "projects/p/branches/b/endpoints/primary",
        PGHOST: "ep.example.com",
        PGDATABASE: "databricks_postgres",
        PGUSER: "alice@example.com",
        APPKIT_DB_SESSION: "k2x9q0ab",
      }),
    ).toEqual({
      project: "projects/p",
      endpoint: "projects/p/branches/b/endpoints/primary",
      database: "databricks_postgres",
      session: "k2x9q0ab",
    });
  });

  test("placeholders from .env.example read as not configured", () => {
    expect(
      readLocalTarget({
        LAKEBASE_PROJECT: "your_postgres_project",
        LAKEBASE_ENDPOINT: "your_postgres_endpointPath",
        PGHOST: "your_postgres_host",
        PGDATABASE: "your_postgres_databaseName",
      }),
    ).toEqual({
      project: null,
      endpoint: null,
      database: null,
      session: null,
    });
  });

  test("an APPKIT_DB_SESSION set to an invalid id is refused, not read as unset", () => {
    expect(() => readLocalTarget({ APPKIT_DB_SESSION: "NOT VALID" })).toThrow(
      'Invalid APPKIT_DB_SESSION "NOT VALID": use 1-48 lowercase letters or digits.',
    );
    expect(readLocalTarget({ APPKIT_DB_SESSION: "" }).session).toBeNull();
  });
});

describe("readDeployBoundary", () => {
  test("reads the default target's postgres resource and postgres_branch", () => {
    const root = tempApp({
      "databricks.yml": databricksYml(
        "projects/p/branches/production",
        "projects/p/branches/production/databases/databricks-postgres",
      ),
    });
    expect(readDeployBoundary(root, {})).toEqual({
      branches: new Set(["projects/p/branches/production"]),
      unresolved: [],
    });
  });

  test("every target's branch counts, and the variable's default", () => {
    const root = tempApp({
      "databricks.yml": `variables:
  postgres_branch:
    default: projects/p/branches/main
targets:
  default:
    default: true
  personal:
    variables:
      postgres_branch: projects/p/branches/dev-alice-1a2b3c
  staging:
    variables:
      postgres_branch: projects/p/branches/staging
`,
    });
    expect(readDeployBoundary(root, {}).branches).toEqual(
      new Set([
        "projects/p/branches/main",
        "projects/p/branches/dev-alice-1a2b3c",
        "projects/p/branches/staging",
      ]),
    );
  });

  test("every postgres resource of every app counts, in an included file too", () => {
    const root = tempApp({
      "databricks.yml": `include:
  - resources/*.yml
resources:
  apps:
    app:
      resources:
        - name: postgres
          postgres:
            branch: projects/p/branches/production
        - name: archive
          postgres:
            branch: projects/p/branches/archive
`,
      "resources/reports.yml": `resources:
  apps:
    reports:
      resources:
        - name: postgres
          postgres:
            branch: projects/p/branches/reports
            database: projects/p/branches/reports/databases/db
`,
    });
    expect(readDeployBoundary(root, {})).toEqual({
      branches: new Set([
        "projects/p/branches/production",
        "projects/p/branches/archive",
        "projects/p/branches/reports",
      ]),
      unresolved: [],
    });
  });

  test("an include pattern with glob syntax beyond * and ? throws instead of matching nothing", () => {
    const root = tempApp({
      "databricks.yml": "include:\n  - resources/[ab]*.yml\n",
      "resources/app.yml": `resources:
  apps:
    app:
      resources:
        - name: postgres
          postgres:
            branch: projects/p/branches/production
`,
    });
    expect(() => readDeployBoundary(root, {})).toThrow(
      'Cannot read include pattern "resources/[ab]*.yml", so the branches it deploys to are unknown: only * and ? are supported, not [, ] or \\.',
    );
  });

  test("a target that gives a declared variable no value leaves its references unresolved", () => {
    const root = tempApp({
      "databricks.yml": `${databricksYml(
        "projects/p/branches/production",
        "projects/p/branches/production/databases/db",
      )}  prod: {}
`,
    });
    expect(readDeployBoundary(root, {})).toEqual({
      branches: new Set(["projects/p/branches/production"]),
      unresolved: [
        {
          target: "prod",
          at: "resources.apps.app.resources[0].postgres.branch",
          written: "${var.postgres_branch}",
        },
        {
          target: "prod",
          at: "resources.apps.app.resources[0].postgres.database",
          written: "${var.postgres_database}",
        },
        { target: "prod", at: "variables.postgres_branch", written: "" },
      ],
    });
  });

  test("a reference only a deploy resolves, or a value that is not a branch, is unresolved", () => {
    const root = tempApp({
      "databricks.yml": `resources:
  apps:
    app:
      resources:
        - name: postgres
          postgres:
            branch: projects/p/branches/dev-\${workspace.current_user.short_name}
        - name: other
          postgres:
            branch: main
`,
    });
    expect(readDeployBoundary(root, {})).toEqual({
      branches: new Set(),
      unresolved: [
        {
          target: "default",
          at: "resources.apps.app.resources[0].postgres.branch",
          written:
            "projects/p/branches/dev-${workspace.current_user.short_name}",
        },
        {
          target: "default",
          at: "resources.apps.app.resources[1].postgres.branch",
          written: "main",
        },
      ],
    });
  });

  test("a ${var…} in place of an app's resources, one of them, or its postgres block is unresolved, not unbound", () => {
    const root = tempApp({
      "databricks.yml": `variables:
  app_resources:
    type: complex
  postgres_resource:
    type: complex
  postgres:
    type: complex
resources:
  apps:
    app:
      resources: \${var.app_resources}
    reports:
      resources:
        - \${var.postgres_resource}
    archive:
      resources:
        - name: postgres
          postgres: \${var.postgres}
`,
    });

    const boundary = readDeployBoundary(root, {});

    expect(boundary).toEqual({
      branches: new Set(),
      unresolved: [
        {
          target: "default",
          at: "resources.apps.app.resources",
          written: "${var.app_resources}",
        },
        {
          target: "default",
          at: "resources.apps.reports.resources[0]",
          written: "${var.postgres_resource}",
        },
        {
          target: "default",
          at: "resources.apps.archive.resources[0].postgres",
          written: "${var.postgres}",
        },
      ],
    });
    expect(
      classifyBranch({
        branch: {
          name: `projects/p/branches/${devBranchId("alice@example.com")}`,
          status: {},
        },
        userName: "alice@example.com",
        sessionId: null,
        boundary,
      }).kind,
    ).toBe("deploy-target");
  });

  test("a variable-overrides.json value binds its target too, so the dev branch it names is a deploy target", () => {
    const dev = `projects/p/branches/${devBranchId("alice@example.com")}`;
    const root = tempApp({
      "databricks.yml": databricksYml(
        "projects/p/branches/production",
        "projects/p/branches/production/databases/db",
      ),
      ".databricks/bundle/default/variable-overrides.json": JSON.stringify({
        postgres_branch: dev,
        postgres_database: `${dev}/databases/db`,
      }),
    });

    const boundary = readDeployBoundary(root, {});

    expect(boundary).toEqual({
      branches: new Set(["projects/p/branches/production", dev]),
      unresolved: [],
    });
    expect(
      classifyBranch({
        branch: { name: dev, status: {} },
        userName: "alice@example.com",
        sessionId: null,
        boundary,
      }),
    ).toEqual({
      kind: "deploy-target",
      reason: "it is a branch databricks.yml deploys to",
    });
  });

  test("a BUNDLE_VAR_ value in the environment binds every target too, ahead of variable-overrides.json", () => {
    const dev = `projects/p/branches/${devBranchId("alice@example.com")}`;
    const root = tempApp({
      "databricks.yml": databricksYml(
        "projects/p/branches/production",
        "projects/p/branches/production/databases/db",
      ),
      ".databricks/bundle/default/variable-overrides.json": JSON.stringify({
        postgres_branch: "projects/p/branches/staging",
      }),
    });

    const boundary = readDeployBoundary(root, {
      BUNDLE_VAR_postgres_branch: dev,
    });

    expect(boundary).toEqual({
      branches: new Set([
        "projects/p/branches/production",
        "projects/p/branches/staging",
        dev,
      ]),
      unresolved: [],
    });
    expect(
      classifyBranch({
        branch: { name: dev, status: {} },
        userName: "alice@example.com",
        sessionId: null,
        boundary,
      }),
    ).toEqual({
      kind: "deploy-target",
      reason: "it is a branch databricks.yml deploys to",
    });
  });

  test("a set BUNDLE_VAR_ value that is not a branch name is unresolved, and names the variable", () => {
    const root = tempApp({
      "databricks.yml": databricksYml(
        "projects/p/branches/production",
        "projects/p/branches/production/databases/db",
      ),
    });

    const boundary = readDeployBoundary(root, {
      BUNDLE_VAR_postgres_branch: "",
    });

    expect(boundary.unresolved).toEqual([
      {
        target: "default",
        at: "resources.apps.app.resources[0].postgres.branch",
        written: "${var.postgres_branch}",
        environment: "BUNDLE_VAR_postgres_branch",
      },
      {
        target: "default",
        at: "variables.postgres_branch",
        written: "",
        environment: "BUNDLE_VAR_postgres_branch",
      },
    ]);
    expect(
      classifyBranch({
        branch: {
          name: `projects/p/branches/${devBranchId("alice@example.com")}`,
          status: {},
        },
        userName: "alice@example.com",
        sessionId: null,
        boundary,
      }).kind,
    ).toBe("deploy-target");
    expect(everyBranchRefusal(boundary)).toBe(
      'The files do not resolve resources.apps.app.resources[0].postgres.branch in target default with BUNDLE_VAR_postgres_branch ("${var.postgres_branch}"), variables.postgres_branch in target default with BUNDLE_VAR_postgres_branch (no value), so `appkit db migrate` applies migrations to no branch, and `init`, `introspect`, `clean` and `seed` refuse every branch. Give them values in databricks.yml or the BUNDLE_VAR_ variable named',
    );
  });

  test("a variable-overrides.json value that is not a branch name is unresolved, and names the file", () => {
    const root = tempApp({
      "databricks.yml": databricksYml(
        "projects/p/branches/production",
        "projects/p/branches/production/databases/db",
      ),
      ".databricks/bundle/default/variable-overrides.json": JSON.stringify({
        postgres_branch: { lookup: { name: "dev" } },
      }),
    });

    expect(readDeployBoundary(root, {}).unresolved).toEqual([
      {
        target: "default",
        at: "resources.apps.app.resources[0].postgres.branch",
        written: "${var.postgres_branch}",
        file: ".databricks/bundle/default/variable-overrides.json",
      },
      {
        target: "default",
        at: "variables.postgres_branch",
        written: "",
        file: ".databricks/bundle/default/variable-overrides.json",
      },
    ]);
  });

  test.each([
    [
      "{",
      /^Cannot read \.databricks\/bundle\/default\/variable-overrides\.json, so the branches it deploys to are unknown: .+/,
    ],
    [
      "[]",
      /^Cannot read \.databricks\/bundle\/default\/variable-overrides\.json, so the branches it deploys to are unknown: it is not a JSON object$/,
    ],
  ])(
    "a variable-overrides.json of %s throws instead of reading as no override",
    (contents, message) => {
      const root = tempApp({
        "databricks.yml": databricksYml(
          "projects/p/branches/production",
          "projects/p/branches/production/databases/db",
        ),
        ".databricks/bundle/default/variable-overrides.json": contents,
      });
      expect(() => readDeployBoundary(root, {})).toThrow(message);
    },
  );

  test("empty without databricks.yml or without a postgres binding", () => {
    const empty = { branches: new Set(), unresolved: [] };
    expect(readDeployBoundary(tempApp(), {})).toEqual(empty);
    expect(
      readDeployBoundary(
        tempApp({ "databricks.yml": "bundle:\n  name: x\n" }),
        {},
      ),
    ).toEqual(empty);
  });

  test("an invalid databricks.yml throws instead of reading as no binding", () => {
    const root = tempApp({ "databricks.yml": "targets:\n  default: [\n" });
    expect(() => readDeployBoundary(root, {})).toThrow(
      /^Cannot read databricks\.yml, so the branches it deploys to are unknown: .+\(\d+:\d+\)$/,
    );
  });
});

describe("readDeployTarget", () => {
  test.each([
    ["app", "reports"],
    ["reports", "app"],
  ])("does not choose a fork by app order (%s, %s)", (first, second) => {
    const apps = Object.fromEntries(
      [first, second].map((name) => [
        name,
        {
          resources: [{ postgres: { branch: `projects/p/branches/${name}` } }],
        },
      ]),
    );
    const root = tempApp({
      "databricks.yml": JSON.stringify({ resources: { apps } }),
    });
    expect(() => readDeployTarget(root, {})).toThrow(/multiple .*bindings/);
  });

  test("reads the default target's postgres variables", () => {
    const root = tempApp({
      "databricks.yml": databricksYml(
        "projects/p/branches/production",
        "projects/p/branches/production/databases/databricks-postgres",
      ),
    });
    expect(readDeployTarget(root, {})).toEqual({
      branch: "projects/p/branches/production",
      databases: [
        "projects/p/branches/production/databases/databricks-postgres",
      ],
    });
  });

  test("falls back to top-level variable defaults", () => {
    const root = tempApp({
      "databricks.yml": `variables:
  postgres_branch:
    default: projects/p/branches/main
targets:
  dev:
    default: true
`,
    });
    expect(readDeployTarget(root, {})).toEqual({
      branch: "projects/p/branches/main",
      databases: [null],
    });
  });

  test("a variable-overrides.json value wins, as it does for a deploy from this checkout", () => {
    const root = tempApp({
      "databricks.yml": databricksYml(
        "projects/p/branches/production",
        "projects/p/branches/production/databases/db",
      ),
      ".databricks/bundle/default/variable-overrides.json": JSON.stringify({
        postgres_branch: "projects/q/branches/staging",
        postgres_database: "projects/q/branches/staging/databases/staging-db",
      }),
    });

    expect(readDeployTarget(root, {})).toEqual({
      branch: "projects/q/branches/staging",
      databases: ["projects/q/branches/staging/databases/staging-db"],
    });
  });

  test("a BUNDLE_VAR_ value wins over variable-overrides.json, as it does for a deploy from this shell", () => {
    const root = tempApp({
      "databricks.yml": databricksYml(
        "projects/p/branches/production",
        "projects/p/branches/production/databases/db",
      ),
      ".databricks/bundle/default/variable-overrides.json": JSON.stringify({
        postgres_branch: "projects/q/branches/staging",
        postgres_database: "projects/q/branches/staging/databases/staging-db",
      }),
    });

    expect(
      readDeployTarget(root, {
        BUNDLE_VAR_postgres_branch: "projects/q/branches/qa",
      }),
    ).toEqual({
      branch: "projects/q/branches/qa",
      databases: ["projects/q/branches/staging/databases/staging-db"],
    });
  });

  test("a variable-overrides.json that leaves the branch unresolved gives no deploy target", () => {
    const root = tempApp({
      "databricks.yml": databricksYml(
        "projects/p/branches/production",
        "projects/p/branches/production/databases/db",
      ),
      ".databricks/bundle/default/variable-overrides.json": JSON.stringify({
        postgres_branch: { lookup: { name: "dev" } },
      }),
    });

    expect(readDeployTarget(root, {})).toBeNull();
  });

  test("null without databricks.yml or without a postgres binding", () => {
    expect(readDeployTarget(tempApp(), {})).toBeNull();
    expect(
      readDeployTarget(
        tempApp({ "databricks.yml": "bundle:\n  name: x\n" }),
        {},
      ),
    ).toBeNull();
  });

  test("null when several targets mark no default; a lone target is the default", () => {
    const variables =
      "variables:\n  postgres_branch:\n    default: projects/p/branches/main\n";
    expect(
      readDeployTarget(
        tempApp({
          "databricks.yml": `${variables}targets:\n  dev: {}\n  prod: {}\n`,
        }),
        {},
      ),
    ).toBeNull();
    expect(
      readDeployTarget(
        tempApp({ "databricks.yml": `${variables}targets:\n  dev: {}\n` }),
        {},
      ),
    ).toEqual({ branch: "projects/p/branches/main", databases: [null] });
  });
});

describe("readBundle", () => {
  test("resolves each target's app name and host; a name only a deploy resolves is null, and so is a host no file declares", () => {
    const root = tempApp({
      "databricks.yml": `bundle:
  name: shop
variables:
  suffix:
    default: dev
  host:
    description: workspace host, set per deploy
workspace:
  host: https://dev.cloud.databricks.com
resources:
  apps:
    app:
      name: \${bundle.name}-\${var.suffix}
targets:
  default:
    default: true
  prod:
    workspace:
      host: https://prod.cloud.databricks.com
    variables:
      suffix: \${bundle.target}
  mine:
    resources:
      apps:
        app:
          name: shop-\${workspace.current_user.short_name}
  elsewhere:
    workspace:
      host: \${var.host}
`,
    });

    const bundle = readBundle(root, {});

    expect(bundle?.file).toBe("databricks.yml");
    expect(
      bundle?.targets.map((target) => ({
        name: target.name,
        host: target.host,
        apps: target.apps.map(({ declaredName, name }) => ({
          declaredName,
          name,
        })),
      })),
    ).toEqual([
      {
        name: "default",
        host: { kind: "resolved", name: "https://dev.cloud.databricks.com" },
        apps: [
          { declaredName: "${bundle.name}-${var.suffix}", name: "shop-dev" },
        ],
      },
      {
        name: "prod",
        host: { kind: "resolved", name: "https://prod.cloud.databricks.com" },
        apps: [
          { declaredName: "${bundle.name}-${var.suffix}", name: "shop-prod" },
        ],
      },
      {
        name: "mine",
        host: { kind: "resolved", name: "https://dev.cloud.databricks.com" },
        apps: [
          {
            declaredName: "shop-${workspace.current_user.short_name}",
            name: null,
          },
        ],
      },
      {
        name: "elsewhere",
        host: { kind: "unresolved", written: "${var.host}" },
        apps: [
          { declaredName: "${bundle.name}-${var.suffix}", name: "shop-dev" },
        ],
      },
    ]);

    const noHost = tempApp({
      "databricks.yml": "resources:\n  apps:\n    app:\n      name: my-app\n",
    });
    expect(
      readBundle(noHost, {})?.targets.map((target) => target.host),
    ).toEqual([null]);
  });

  test.each([
    [
      "an absolute path, which stays as it is",
      "/Workspace/Shared/shop",
      { kind: "resolved", name: "/Workspace/Shared/shop" },
    ],
    [
      "a relative path, which is relative to the included file",
      "../app",
      { kind: "resolved", name: "app" },
    ],
    [
      "nothing, which stays unresolved as written",
      undefined,
      { kind: "unresolved", written: "${var.source}" },
    ],
  ])(
    "an included file's source_code_path whose variable resolves to %s",
    (_label, source, expected) => {
      const root = tempApp({
        "databricks.yml": `include:
  - resources/*.yml
${source === undefined ? "" : `variables:\n  source:\n    default: ${source}\n`}`,
        "resources/app.yml": `resources:
  apps:
    app:
      name: shop
      source_code_path: \${var.source}
`,
      });

      expect(readBundle(root, {})?.targets[0]?.apps[0]?.sourceCodePath).toEqual(
        expected,
      );
    },
  );
});
