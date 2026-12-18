import {
  connectorWire,
  type ConnectorName,
  type ConnectorRead,
  type BasePluginConfig,
  type IAppRouter,
} from "shared";

import { createRequestScope } from "../../context/request-scope";
import { Plugin } from "../../plugin";
import { ConnectorError, type ToolArguments, type ToolRead } from "./managed";
import { currentViewer } from "./managed-viewer";

export type Viewer = Awaited<ReturnType<typeof currentViewer>>;
type Method<N extends ConnectorName> = {
  [K in ConnectorRead]: K extends `${N}.${infer M}` ? M : never;
}[ConnectorRead];
type Config<N extends ConnectorName> = BasePluginConfig & {
  reads?: readonly Method<N>[];
};

function input<T>(
  schema: {
    safeParse(value: unknown): { success: true; data: T } | { success: false };
  },
  body: unknown,
) {
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new ConnectorError("invalid_input");
  return parsed.data;
}

const operations = {
  "gmail.search": (v: Viewer, body: unknown) =>
    v.gmail.search(input(connectorWire.searchInput, body)),
  "googleCalendar.listEvents": (v: Viewer, body: unknown) =>
    v.googleCalendar.listEvents(input(connectorWire.calendarRange, body)),
  "github.searchRepositories": (v: Viewer, body: unknown) =>
    v.github.searchRepositories(input(connectorWire.searchInput, body)),
  "github.getContents": (v: Viewer, body: unknown) =>
    v.github.getContents(input(connectorWire.browse, body)),
  "github.listPullRequests": (v: Viewer, body: unknown) =>
    v.github.listPullRequests(input(connectorWire.repository, body)),
  "googleDrive.listRecent": (v: Viewer, body: unknown) => {
    input(connectorWire.empty, body);
    return v.googleDrive.listRecent();
  },
};

function isRead(key: string): key is ConnectorRead {
  return Object.hasOwn(operations, key);
}

async function status(
  viewer: Viewer,
  provider: ConnectorName,
  reads: ConnectorRead[],
) {
  if (reads.length === 0) await viewer.mcp(provider).listTools();
  else if (provider === "github" || provider === "googleDrive")
    await viewer[provider].check(...reads);
  else if (provider === "gmail" || provider === "googleCalendar")
    await viewer[provider].check();
  return { available: true, signInUrl: viewer.mcp(provider).signInUrl };
}

const statusCodes = {
  invalid_input: 400,
  missing_viewer: 401,
  needs_login: 409,
  denied: 403,
  unavailable: 502,
};

/** A service has one plugin and one fixed endpoint per explicitly enabled read. */
export abstract class ConnectorPlugin<N extends ConnectorName> extends Plugin<
  Config<N>
> {
  protected abstract readonly provider: N;

  exports() {
    return {
      listTools: async () =>
        (await currentViewer(null)).mcp(this.provider).listTools(),
      callTool: async <I extends ToolArguments, O>(operation: ToolRead<I, O>) =>
        (await currentViewer(null)).mcp(this.provider).callTool(operation),
    };
  }

  injectRoutes(router: IAppRouter) {
    if (this.name !== this.provider)
      throw new Error("A managed connector uses its manifest name");
    const reads: ConnectorRead[] = [];
    const routes = new Map<
      string,
      (viewer: Viewer, body: unknown) => Promise<unknown>
    >();
    for (const method of new Set(this.config.reads ?? [])) {
      const key = this.provider + "." + method;
      if (!isRead(key))
        throw new Error("Unsupported connector operation: " + key);
      reads.push(key);
      routes.set(method, operations[key]);
    }
    routes.set("status", (viewer) => status(viewer, this.provider, reads));
    for (const [name, run] of routes) {
      this.route(router, {
        name,
        method: "post",
        path: "/" + name,
        handler: async (req, res) => {
          res.set("Cache-Control", "private, no-store");
          if (
            !req.is("application/json") ||
            req.get("X-AppKit-Connector") !== "1"
          ) {
            res.status(400).json({ code: "invalid_input", signInUrl: null });
            return;
          }
          const controller = new AbortController();
          const disconnected = () => controller.abort();
          res.once("close", disconnected);
          if (res.destroyed) controller.abort();
          let url: string | null = null;
          try {
            if (
              !req.header("x-forwarded-access-token")?.trim() ||
              !req.header("x-forwarded-user")?.trim()
            )
              throw new ConnectorError("missing_viewer");
            const viewer = await createRequestScope(req).run(() =>
              currentViewer(controller.signal),
            );
            url = viewer.mcp(this.provider).signInUrl;
            const reply = await run(
              viewer,
              input(connectorWire.body, req.body).input,
            );
            if (!controller.signal.aborted) res.json(reply);
          } catch (e) {
            if (controller.signal.aborted) return;
            const code = e instanceof ConnectorError ? e.code : "unavailable";
            res
              .status(statusCodes[code])
              .json({ code, signInUrl: code === "needs_login" ? url : null });
          } finally {
            res.removeListener("close", disconnected);
          }
        },
      });
    }
  }
}
