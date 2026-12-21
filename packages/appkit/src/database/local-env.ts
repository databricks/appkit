import path from "node:path";

import dotenv from "dotenv";

import { developmentBranchKind } from "./branch-names";
import { parseResourceName, resourceId } from "./resource-name";

function isBuilderPreview(env: NodeJS.ProcessEnv): boolean {
  return (
    env.NODE_ENV === "development" &&
    !!env.DATABRICKS_APP_NAME &&
    env.DATABRICKS_APPS_AGENTIC_MODE === "true"
  );
}

function workingTarget(endpoint: string | undefined) {
  const target = parseResourceName(endpoint);
  if (
    target?.endpoint &&
    target.branch &&
    developmentBranchKind(resourceId(target.branch))
  ) {
    return { endpoint: target.endpoint, project: target.project };
  }
  return undefined;
}

// Reads the env as loaded by plugins/server, so import that module before calling database().
export function requirePreviewTarget(env: NodeJS.ProcessEnv): void {
  if (isBuilderPreview(env) && !workingTarget(env.LAKEBASE_ENDPOINT)) {
    throw new Error(
      "App Builder preview needs a working database branch. Run `appkit db init --session` and `appkit db migrate` before starting preview.",
    );
  }
}

export function loadDatabaseEnv(
  root: string,
  env: NodeJS.ProcessEnv,
  preferWorkingBranch: boolean,
  source: "server" | "cli" = "cli",
): void {
  const preview = source === "server" && isBuilderPreview(env);
  const attachedHost = env.PGHOST;
  const appUser = env.DATABRICKS_CLIENT_ID;
  const { parsed: file } = dotenv.config({
    path: path.join(root, ".env"),
    processEnv: {},
  });
  if (!file) return;
  for (const [key, value] of Object.entries(file)) env[key] ??= value;
  const target = workingTarget(file.LAKEBASE_ENDPOINT);
  if (!preferWorkingBranch || !target) return;

  for (const key of ["PGHOST", "PGDATABASE", "PGUSER"] as const) {
    if (!file[key]?.trim())
      throw new Error(
        `Incomplete working database target in .env: set ${key} beside LAKEBASE_ENDPOINT.`,
      );
  }
  if (
    file.LAKEBASE_PROJECT &&
    file.LAKEBASE_PROJECT !== target.project &&
    file.LAKEBASE_PROJECT !== resourceId(target.project)
  ) {
    throw new Error(
      "LAKEBASE_PROJECT and LAKEBASE_ENDPOINT in .env name different projects.",
    );
  }
  if (
    env.PGSSLMODE !== "require" &&
    file.PGSSLMODE &&
    file.PGSSLMODE !== "require"
  ) {
    throw new Error(
      "Set PGSSLMODE=require for the working database target in .env.",
    );
  }
  if (preview) {
    // db init records the developer for the CLI. Only the preview server uses the app's credentials.
    if (!appUser?.trim())
      throw new Error("App Builder preview needs the app service principal.");
    if (!attachedHost?.trim())
      throw new Error("App Builder preview needs the attached database host.");
    if (parentDomain(attachedHost) !== parentDomain(file.PGHOST)) {
      throw new Error(
        "Preview PGHOST must be in the attached database's domain.",
      );
    }
    env.APPKIT_DB_MIGRATE_ON_START = "false";
    // init can persist the CLI's user profile, which the preview container doesn't have.
    if (file.DATABRICKS_CONFIG_PROFILE === env.DATABRICKS_CONFIG_PROFILE) {
      delete env.DATABRICKS_CONFIG_PROFILE;
    }
  }
  Object.assign(env, {
    LAKEBASE_ENDPOINT: target.endpoint,
    LAKEBASE_PROJECT: target.project,
    PGHOST: file.PGHOST,
    PGDATABASE: file.PGDATABASE,
    PGUSER: preview ? appUser : file.PGUSER,
    PGPORT: file.PGPORT || "5432",
    PGSSLMODE: "require",
  });
  if (file.APPKIT_DB_SESSION) env.APPKIT_DB_SESSION = file.APPKIT_DB_SESSION;
  else delete env.APPKIT_DB_SESSION;
}

function parentDomain(host: string | undefined): string {
  const match = host?.match(/^[a-z0-9-]+\.([a-z0-9.-]+)$/i);
  if (!match?.[1]) throw new Error("Expected a database hostname in PGHOST.");
  return match[1].toLowerCase();
}
