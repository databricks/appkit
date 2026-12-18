import fs from "node:fs";
import path from "node:path";

import { Command } from "commander";
import yaml from "js-yaml";

import { DATABRICKS_YML_FILE } from "../../deploy-config";
import {
  DatabricksApiError,
  databricksApi,
  parseFqn,
  SERVICES_PATH,
  encodeFqn,
  servicePath,
  workspaceAuth,
} from "./databricks-cli";
import { printNextSteps, workspaceHostType } from "./next-steps";

interface RegisterOptions {
  app?: string;
  grant: string[];
  profile?: string;
}

/** App name from `databricks.yml` (`resources.apps.<key>.name`); errors if absent or ambiguous. */
function appFromBundle(cwd: string): string {
  let doc: any;
  try {
    doc = yaml.load(
      fs.readFileSync(path.resolve(cwd, DATABRICKS_YML_FILE), "utf-8"),
    );
  } catch {
    doc = undefined;
  }
  const apps = Object.entries<any>(doc?.resources?.apps ?? {});
  if (apps.length === 1) {
    // The resource key is not the app's name, so never fall back to it.
    const name = apps[0][1]?.name;
    if (typeof name === "string" && name) return name;
    throw new Error(
      `${DATABRICKS_YML_FILE} declares app "${apps[0][0]}" without a name: pass --app <name>.`,
    );
  }
  throw new Error(
    apps.length === 0
      ? `No app found: pass --app <name> or run from a directory with a ${DATABRICKS_YML_FILE} that declares one.`
      : `${DATABRICKS_YML_FILE} declares ${apps.length} apps: pass --app <name>.`,
  );
}

/** `@` means user, a UUID means service principal application id, anything else is a group. */
export function principalField(principal: string): string {
  if (principal.includes("@")) return "user_name";
  if (
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      principal,
    )
  ) {
    return "service_principal_name";
  }
  return "group_name";
}

const isObject = (v: unknown): v is Record<string, any> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const FLAG_OFF =
  /enableMcpAppSource|unknown field.*source_app|source_app.*(not (enabled|supported)|unknown field)|(feature|app source).*not (enabled|supported)/i;
const NOT_FOUND = /404|NOT_FOUND|does not exist|not found/i;

export const mcpRegisterCommand = new Command("register")
  .description("Register an AppKit app as a Unity Catalog MCP Service")
  .argument("<fqn>", "MCP Service name: <catalog>.<schema>.<name>")
  .option("--app <name>", "App name (default: the app in databricks.yml)")
  .option(
    "--grant <principal>",
    "Principal to grant EXECUTE on the service and CAN_USE on the app (repeatable)",
    (v: string, prev: string[]) => [...prev, v],
    [] as string[],
  )
  .option("--profile <profile>", "Databricks CLI profile")
  .action(async (fqn: string, opts: RegisterOptions) => {
    try {
      parseFqn(fqn);
      const app = opts.app ?? appFromBundle(process.cwd());
      if (!/^[a-z0-9-]+$/.test(app)) {
        throw new Error(
          `Invalid app name "${app}": app names are lowercase letters, digits and hyphens.${
            app.includes("${")
              ? " Bundle variables aren't resolved here; pass --app <name>."
              : ""
          }`,
        );
      }
      const { profile } = opts;
      const [catalog, schema, name] = fqn.split(".");
      const config = { source_app: { name: app, mcp_path: "/mcp" } };
      const url = servicePath(fqn);

      const existing = await databricksApi("get", url, { profile }).then(
        (svc) => {
          // Fail closed: a replacement built from a partial read would clear selectors and
          // rate limits, and one without an etag could overwrite a concurrent change.
          const c = svc?.config;
          const source = isObject(c) && (c.source_app ?? c.source_connection);
          if (
            !isObject(source) ||
            typeof source.name !== "string" ||
            !source.name ||
            typeof svc.etag !== "string" ||
            !svc.etag
          ) {
            throw new Error(
              `Could not read the current config and etag of MCP Service ${fqn}; it was not changed.`,
            );
          }
          return svc;
        },
        (err) => {
          if (err instanceof DatabricksApiError && NOT_FOUND.test(err.message))
            return undefined;
          throw err;
        },
      );
      const exists = existing !== undefined;
      try {
        if (exists) {
          // "config" replaces the whole config and drops omitted fields, so keep every existing
          // field and override only the source; a source_connection can't sit beside source_app.
          const { source_connection: _replaced, ...kept } = existing.config;
          const merged = { ...kept, ...config };
          // The etag makes the server reject the update if the service changed since the GET.
          await databricksApi(
            "patch",
            `${url}?update_mask=config&etag=${encodeURIComponent(existing.etag)}`,
            { body: { config: merged }, profile },
          );
        } else {
          // parent and mcp_service_id are query params; the body is the service itself.
          await databricksApi(
            "post",
            `${SERVICES_PATH}?mcp_service_id=${encodeURIComponent(name)}&parent=${encodeURIComponent(`schemas/${catalog}.${schema}`)}`,
            { body: { config }, profile },
          );
        }
      } catch (err) {
        if (err instanceof DatabricksApiError && FLAG_OFF.test(err.message)) {
          throw new Error(
            `This workspace does not support App sources for MCP Services: the flag databricks.unitycatalog.aigov.enableMcpAppSource is off. Use a workspace where it is on.\n${err.message}`,
          );
        }
        throw err;
      }
      console.log(
        `${exists ? "Updated" : "Created"} MCP Service ${fqn} -> app ${app}.`,
      );

      const appPermsPath = `/api/2.0/permissions/apps/${app}`;
      for (const principal of opts.grant) {
        // EXECUTE first: if it fails, the principal gets no direct access to the app.
        await databricksApi(
          "patch",
          `/api/2.1/unity-catalog/permissions/mcp_service/${encodeFqn(fqn)}`,
          {
            body: { changes: [{ principal, add: ["EXECUTE"] }] },
            profile,
          },
        );
        const field = principalField(principal);
        let held: string[] = [];
        try {
          // A CAN_USE patch replaces the principal's direct level (CAN_MANAGE, CAN_BUILD, ...), and
          // CAN_USE is the lowest app level, so anyone who already holds a level is left alone.
          // shortcut: the Permissions API has no etag or conditional update, so a level granted
          // between this read and the patch right after it is still overwritten;
          // read just before each patch to keep that window to one call, until the API offers one.
          const perms = await databricksApi("get", appPermsPath, { profile });
          // Fail closed: without the current ACL a CAN_USE patch could downgrade a higher level.
          if (!Array.isArray(perms?.access_control_list)) {
            throw new Error(`Could not read the permissions of app ${app}.`);
          }
          const own = perms.access_control_list.filter(
            (e: any) =>
              String(e?.[field]).toLowerCase() === principal.toLowerCase(),
          );
          // Fail closed: an entry without its permission levels can't rule out a higher one.
          if (
            own.some(
              (e: any) =>
                !Array.isArray(e.all_permissions) ||
                e.all_permissions.some(
                  (p: any) => typeof p?.permission_level !== "string",
                ),
            )
          ) {
            throw new Error(
              `Could not read the permissions of ${principal} on app ${app}.`,
            );
          }
          held = [
            ...new Set<string>(
              own.flatMap((e: any) =>
                e.all_permissions.map((p: any) => p.permission_level),
              ),
            ),
          ];
          if (held.length === 0) {
            await databricksApi("patch", appPermsPath, {
              body: {
                access_control_list: [
                  { [field]: principal, permission_level: "CAN_USE" },
                ],
              },
              profile,
            });
          }
        } catch (err) {
          throw new Error(
            `Granted EXECUTE on ${fqn} to ${principal}, but not CAN_USE on app ${app}: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
        console.log(
          held.length > 0
            ? `Granted EXECUTE on ${fqn} to ${principal}; it already has ${held.join(", ")} on app ${app}, left unchanged.`
            : `Granted EXECUTE on ${fqn} and CAN_USE on app ${app} to ${principal}.`,
        );
      }

      const gatewayPath = `/ai-gateway/mcp-services/${encodeFqn(fqn)}`;
      // The service and grants are in place by now, so a missing host is a warning, not a failure.
      const auth = await workspaceAuth(profile).catch((err) => {
        console.warn(
          `Registered, but could not determine the workspace host (${err instanceof Error ? err.message : String(err)}). Append ${gatewayPath} to your workspace URL.`,
        );
        return undefined;
      });
      if (auth) {
        const workspaceId =
          auth.workspaceId ??
          (await databricksApi(
            "get",
            "/api/2.1/unity-catalog/current-metastore-assignment",
            { profile },
          ).then(
            (a) =>
              a?.workspace_id != null ? String(a.workspace_id) : undefined,
            () => undefined,
          ));
        printNextSteps({
          fqn,
          host: auth.host,
          // Checked like any other: environment variables can point even a named profile elsewhere.
          profile: auth.profile,
          workspaceId,
          hostType: await workspaceHostType(auth.host),
        });
      }
    } catch (err) {
      console.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    }
  });
