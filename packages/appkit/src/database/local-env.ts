import path from "node:path";

import dotenv from "dotenv";

import { developmentBranchKind } from "./branch-names";
import { parseResourceName, resourceId } from "./resource-name";

export function loadDatabaseEnv(
  root: string,
  env: NodeJS.ProcessEnv,
  preferWorkingBranch: boolean,
): void {
  const { parsed: file } = dotenv.config({
    path: path.join(root, ".env"),
    processEnv: {},
  });
  if (!file) return;
  for (const [key, value] of Object.entries(file)) env[key] ??= value;
  const target = parseResourceName(file.LAKEBASE_ENDPOINT);
  if (
    !preferWorkingBranch ||
    !target?.endpoint ||
    !target.branch ||
    !developmentBranchKind(resourceId(target.branch))
  )
    return;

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
  Object.assign(env, {
    LAKEBASE_ENDPOINT: target.endpoint,
    LAKEBASE_PROJECT: target.project,
    PGHOST: file.PGHOST,
    PGDATABASE: file.PGDATABASE,
    PGUSER: file.PGUSER,
    PGPORT: file.PGPORT || "5432",
    PGSSLMODE: "require",
  });
  if (file.APPKIT_DB_SESSION) env.APPKIT_DB_SESSION = file.APPKIT_DB_SESSION;
  else delete env.APPKIT_DB_SESSION;
}
