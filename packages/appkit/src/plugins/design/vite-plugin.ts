import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { Writable } from "node:stream";

import type { Plugin, ViteDevServer } from "vite";
import { z } from "zod";

import {
  BINDING_MODULE,
  BINDINGS_ID,
  importsMock,
  renderablePartial,
  streamHostModule,
} from "./stream";

/** Virtual page entry; `.mjs` so plugin-react doesn't inject Fast Refresh into it. */
const ENTRY_PREFIX = "virtual:appkit-design-page:";
const ENTRY_SUFFIX = ".mjs";
/** Script added to the app's own pages (not /design) to post appkit:app-ready. */
const APP_READY_ID = "virtual:appkit-app-ready.mjs";
/** Host page of a streamed TSX draft: `virtual:appkit-design-stream:<name>.mjs`. */
const STREAM_HOST_PREFIX = "virtual:appkit-design-stream:";

/** Marks the template's placeholder home: the app isn't reported ready while it's shown. */
const TEMPLATE_HOME_ATTR = "data-appkit-template-home";
const PAGE_FILE = /^(index|pages\/[A-Za-z0-9_-]+)\.(tsx|jsx)$/;
const DESIGN_ROUTE = /^\/design(?:\/([A-Za-z0-9_-]+))?\/?$/;
const STATUS_PATH = "/design/__status";
/** `/design/__stream/<name>`: a TSX draft rendered while it's being written. */
const STREAM_ROUTE = /^\/design\/__stream\/([A-Za-z0-9_-]+)\/?$/;
/** At most one published version per stream in this long. */
const STREAM_INTERVAL_MS = 150;
const EXTENSIONS = [".tsx", ".jsx"];

/** `pages/index` would collide with `/design`, `__*` with the plugin's endpoints. */
const isReservedName = (name: string) =>
  name === "index" || name.startsWith("__");

/** Page files the browser entry may route to (reserved names excluded). */
const PAGE_GLOBS = [
  "/src/design/index.{tsx,jsx}",
  "/src/design/pages/*.{tsx,jsx}",
  "!/src/design/pages/index.{tsx,jsx}",
  "!/src/design/pages/__*",
];

/** Marks the template's starter page: never reported ready while exported. */
const PLACEHOLDER_EXPORT = /export\s+const\s+designPlaceholder\s*=\s*true/;

/** A design page as listed in the status and ready payloads. */
interface DesignPageInfo {
  /** `index`, or the `<name>` of `pages/<name>.tsx`. */
  name: string;
  /** URL of the page: `/design` or `/design/<name>`. */
  path: string;
}

/**
 * `/design` → `index.tsx`, `/design/<name>` → `pages/<name>.tsx`; `undefined` outside
 * `/design`, `null` for a missing page (404).
 *
 * @internal
 */
export function resolveDesignPage(
  clientRoot: string,
  pathname: string,
): string | null | undefined {
  if (pathname !== "/design" && !pathname.startsWith("/design/")) {
    return undefined;
  }
  const match = DESIGN_ROUTE.exec(pathname);
  if (!match || (match[1] && isReservedName(match[1]))) return null;
  const base = match[1]
    ? path.join(clientRoot, "src/design/pages", match[1])
    : path.join(clientRoot, "src/design/index");
  for (const ext of EXTENSIONS) {
    if (fs.existsSync(base + ext)) return base + ext;
  }
  return null;
}

/** Every existing design page, index first. @internal */
export function listDesignPages(clientRoot: string): DesignPageInfo[] {
  const pages: DesignPageInfo[] = [];
  if (resolveDesignPage(clientRoot, "/design")) {
    pages.push({ name: "index", path: "/design" });
  }
  const dir = path.join(clientRoot, "src/design/pages");
  const names = fs.existsSync(dir)
    ? fs
        .readdirSync(dir)
        .map((f) => /^([A-Za-z0-9_-]+)\.(tsx|jsx)$/.exec(f)?.[1])
        .filter((n): n is string => !!n && !isReservedName(n))
    : [];
  for (const name of [...new Set(names)].sort()) {
    pages.push({ name, path: `/design/${name}` });
  }
  return pages;
}

function pageVersion(clientRoot: string, name: string) {
  const file = resolveDesignPage(
    clientRoot,
    name === "index" ? "/design" : `/design/${name}`,
  );
  if (!file) return undefined;
  const page = fs.statSync(file).mtimeMs;
  const binding = fs.statSync(
    path.join(clientRoot, "src/design/bindings", `${name}.tsx`),
    { throwIfNoEntry: false },
  );
  return binding ? `${page}:${binding.mtimeMs}` : page;
}

/** The app's entry module, from the `<script type="module" src>` of index.html. */
function appEntry(clientRoot: string): string | undefined {
  let html: string;
  try {
    html = fs.readFileSync(path.join(clientRoot, "index.html"), "utf-8");
  } catch {
    return undefined;
  }
  for (const tag of html.match(/<script\b[^>]*>/g) ?? []) {
    const src = /\bsrc=["']([^"']+)["']/.exec(tag)?.[1];
    if (/type=["']module["']/.test(tag) && src && !src.startsWith("/@")) {
      return src;
    }
  }
  return undefined;
}

type ReportedError = { error: string };

/**
 * Ready: a real `index.tsx` rendered since the page or its binding last changed.
 *
 * @internal
 */
export function designStatus(
  clientRoot: string,
  paintedVersion: ReturnType<typeof pageVersion>,
): { ready: boolean; placeholder: boolean; pages: DesignPageInfo[] } {
  const index = resolveDesignPage(clientRoot, "/design");
  const placeholder =
    !!index && PLACEHOLDER_EXPORT.test(fs.readFileSync(index, "utf-8"));
  const real = !!index && !placeholder;
  const painted =
    paintedVersion !== undefined &&
    paintedVersion === pageVersion(clientRoot, "index");
  return {
    ready: real && painted,
    placeholder,
    pages: listDesignPages(clientRoot),
  };
}

/** @internal `compile-error`, `rendering` (not rendered yet), `ready` or `failed` (errors reported). */
export function pageState(page: {
  compiled: boolean;
  rendered: boolean;
  errors: ReportedError[] | null;
}): "compile-error" | "rendering" | "ready" | "failed" {
  if (!page.compiled) return "compile-error";
  if (page.errors?.length) return "failed";
  return page.rendered ? "ready" : "rendering";
}

/**
 * The app's own copy: the nearest `node_modules/react-router` from the design
 * page up, as Vite resolves it. Not this plugin's folder (it may see a hoisted
 * older version), not Vite (it returns its nameless pre-bundle), and not Node's
 * resolution (it also searches NODE_PATH, which pnpm's bin shims point at the
 * workspace's hidden hoisted packages).
 */
function hasReactRouter(clientRoot: string): boolean {
  for (
    let dir = path.join(clientRoot, "src/design");
    ;
    dir = path.dirname(dir)
  ) {
    const pkg = path.join(dir, "node_modules/react-router/package.json");
    if (fs.existsSync(pkg)) {
      const { version } = JSON.parse(fs.readFileSync(pkg, "utf-8"));
      return Number.parseInt(String(version), 10) >= 7;
    }
    if (dir === path.dirname(dir)) return false;
  }
}

/** Browser code for page and app scripts: `settled()`; the includer defines `schedule()`. */
const SETTLE_SNIPPET = `
// CONTRACT: same key and shape as appkit-ui's use-design-ready.ts.
const host = (window.__appkitDesign ??= { blockers: 0 });

// Fetches the page started (not our status POSTs).
let pendingFetches = 0;
const realFetch = window.fetch.bind(window);
window.fetch = (input, init) => {
  const url = typeof input === "string" ? input : input?.url ?? String(input);
  if (url.includes("${STATUS_PATH}")) return realFetch(input, init);
  pendingFetches++;
  return realFetch(input, init).finally(() => {
    pendingFetches--;
    // Its response still has to render: the quiet window starts after it.
    lastMutation = performance.now();
    schedule();
  });
};

const QUIET_MS = 300;
// Automatic waits give up after this; useDesignReady(false) has no cap.
const SETTLE_CAP_MS = 10000;
const frame = () => new Promise((r) => requestAnimationFrame(r));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let lastMutation = performance.now();
new MutationObserver(() => (lastMutation = performance.now())).observe(document.getElementById("root"), {
  subtree: true,
  childList: true,
  characterData: true,
  attributes: true,
});

// Hidden frames (a builder's preview) get no animation frames: 100 ms fallback.
const painted = () => Promise.race([frame().then(frame), sleep(100)]);

// Fonts, no fetch in flight, a quiet DOM, then painted (or hidden).
async function settled(isCurrent) {
  await document.fonts?.ready;
  const start = performance.now();
  while (isCurrent()) {
    const capped = performance.now() - start > SETTLE_CAP_MS;
    const quiet = performance.now() - lastMutation >= QUIET_MS;
    if (host.blockers === 0 && (capped || (pendingFetches === 0 && quiet))) break;
    await sleep(50);
  }
  await painted();
}

// In order: a late report must not overtake a newer one.
let statusQueue = Promise.resolve();
function sendStatus(body) {
  statusQueue = statusQueue.then(() =>
    realFetch("${STATUS_PATH}", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).catch(() => {}),
  );
}

// Errors outside React's render: uncaught, unhandled rejections, Vite's.
function watchErrors(report) {
  addEventListener("error", (e) => report(e.error?.message ?? e.message ?? "Script error"));
  addEventListener("unhandledrejection", (e) =>
    report("Unhandled rejection: " + (e.reason?.message ?? String(e.reason))),
  );
  import.meta.hot?.on("vite:error", (payload) => report(payload?.err?.message ?? "Vite error"));
}
`;

/**
 * Entry for one page; other pages load when navigated to, so an unfinished one
 * can't break this one. With react-router, the basename is `/design`.
 *
 * @internal
 */
export function entryModule(
  file: string,
  builderOrigins: string[],
  router: boolean,
): string {
  const shared = `
import { Component, createElement, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { DesignPage } from "@databricks/appkit-ui/react/beta";
import * as initial from "/src/design/${file}";
import.meta.glob("/src/index.css", { eager: true });

const ORIGINS = ${JSON.stringify(builderOrigins)};
const pageName = (file) =>
  file.startsWith("/src/design/pages/") ? file.slice(18).replace(/\\.[jt]sx$/, "") : "index";
const pages = Object.keys(import.meta.glob(${JSON.stringify(PAGE_GLOBS)}))
  .map((file) => ({ name: pageName(file), path: pageName(file) === "index" ? "/design" : "/design/" + pageName(file) }))
  .sort((a, b) => (a.name === "index" ? -1 : b.name === "index" ? 1 : a.name.localeCompare(b.name)));

${BINDING_MODULE}
${SETTLE_SNIPPET}
function postStatus(name, ok, error) {
  sendStatus(error ? { page: name, ok, error } : { page: name, ok });
}

function reportReady(name) {
  postStatus(name, true);
  const target = window.parent !== window ? window.parent : window.opener;
  if (!target) return;
  for (const origin of ORIGINS) {
    target.postMessage({ type: "appkit:design-ready", version: 1, page: name, pages }, origin);
  }
}

// The page on screen and whether it rendered (not the placeholder, no error).
let current;
let run = 0;
// A new load of this page: earlier reports are replaced by this one's.
const initialPage = pageName("/src/design/${file}");
sendStatus({ page: initialPage, reset: true });
watchErrors((error) => sendStatus({ page: current?.name ?? initialPage, error }));

// A newer render or update cancels an older wait.
function schedule() {
  if (!current?.ok) return;
  const mine = ++run;
  const { name } = current;
  const isCurrent = () => mine === run && current?.ok && current.name === name;
  settled(isCurrent).then(() => {
    if (isCurrent() && host.blockers === 0) reportReady(name);
  });
}
host.changed = () => {
  if (host.blockers === 0) schedule();
};

// A Suspense fallback on screen means the page isn't showing yet.
function Pending() {
  useLayoutEffect(() => {
    host.blockers++;
    return () => {
      host.blockers--;
      // What it revealed may still draw (charts in effects): wait a quiet window.
      lastMutation = performance.now();
      host.changed();
    };
  }, []);
  return null;
}

// Ready only after a successful render (DesignPage keeps the last good frame).
function withReady(mod, name) {
  const placeholder = mod.designPlaceholder === true;
  function reportError(error) {
    current = { name, ok: false };
    postStatus(name, false, error?.message ?? String(error));
  }
  class DesignReady extends Component {
    state = { reset: 0 };
    // Set by DesignPage (it commits before this component's own lifecycle).
    failed = false;
    onError = (error) => {
      this.failed = true;
      reportError(error);
    };
    componentDidMount() {
      boundaries.add(this);
      this.settle();
    }
    componentWillUnmount() {
      boundaries.delete(this);
    }
    componentDidUpdate() {
      this.settle();
    }
    retry() {
      this.failed = false;
      this.setState(({ reset }) => ({ reset: reset + 1 }));
    }
    settle() {
      if (this.failed) return;
      current = { name, ok: !placeholder };
      schedule();
    }
    render() {
      return createElement(
        DesignPage,
        { onError: this.onError, resetKey: this.state.reset, pendingFallback: createElement(Pending) },
        createElement(mod.default, this.props.pageProps),
      );
    }
  }
  return withBinding(name, (_, pageProps) => createElement(DesignReady, { pageProps }), reportError, createElement(Pending));
}

// After a hot edit: drop earlier errors, settle and report again.
import.meta.hot?.on("vite:afterUpdate", () => {
  sendStatus({ page: current?.name ?? initialPage, reset: true });
  // Fast Refresh applies the edit a moment later; then retry errored boundaries.
  setTimeout(() => {
    retryFailed();
    schedule();
  }, 50);
});
`;

  if (!router) {
    return `${shared}
createRoot(document.getElementById("root")).render(
  createElement(withReady(initial, pageName("/src/design/${file}"))),
);
`;
  }

  return `${shared}
import { ErrorPage } from "@databricks/appkit-ui/react";
import { createBrowserRouter, Link, RouterProvider, useRouteError } from "react-router";

// AppKit's page, not React Router's default, for a page that fails to load or doesn't exist.
// Its home link is the router's, so it stays under /design.
const RouteErrorPage = () =>
  createElement(ErrorPage, { error: useRouteError(), homeLink: createElement(Link, { to: "/" }, "Back to home") });
const lazyPages = import.meta.glob(${JSON.stringify(PAGE_GLOBS)});
const routes = Object.keys(lazyPages).map((file) => {
  const name = pageName(file);
  const path = name === "index" ? "/" : "/" + name;
  return file === "/src/design/${file}"
    ? { path, Component: withReady(initial, name) }
    : { path, lazy: async () => ({ Component: withReady(await lazyPages[file](), name) }) };
});
const router = createBrowserRouter([{ ErrorBoundary: RouteErrorPage, children: routes }], { basename: "/design" });
createRoot(document.getElementById("root")).render(createElement(RouterProvider, { router }));
`;
}

/**
 * App pages in development: reports to `/design/__status`, and posts
 * `appkit:app-ready` v1 to builder origins (not on the template home).
 *
 * @internal
 */
export function appReadyModule(builderOrigins: string[]): string {
  return `
const ORIGINS = ${JSON.stringify(builderOrigins)};
${SETTLE_SNIPPET}

// A new load of the app: earlier reports are replaced by this one's.
sendStatus({ app: location.pathname, reset: true });
watchErrors((error) => sendStatus({ app: location.pathname, error }));

let run = 0;
function schedule() {
  const mine = ++run;
  settled(() => mine === run).then(() => {
    if (mine !== run || host.blockers > 0) return;
    // A crash without an error boundary leaves #root empty.
    const ok = (document.getElementById("root")?.childElementCount ?? 0) > 0;
    const template = !!document.querySelector("[${TEMPLATE_HOME_ATTR}]");
    sendStatus({ app: location.pathname, ok, template });
    if (!ok || template) return;
    const target = window.parent !== window ? window.parent : window.opener;
    if (!target) return;
    for (const origin of ORIGINS) {
      target.postMessage({ type: "appkit:app-ready", version: 1, path: location.pathname }, origin);
    }
  });
}
host.changed = () => {
  if (host.blockers === 0) schedule();
};

// Client-side navigation (react-router etc.) changes the page without a load.
for (const method of ["pushState", "replaceState"]) {
  const original = history[method];
  history[method] = function (...args) {
    const result = original.apply(this, args);
    schedule();
    return result;
  };
}
addEventListener("popstate", schedule);
// E.g. the template home replaced: drop earlier errors, report again.
import.meta.hot?.on("vite:afterUpdate", () => {
  sendStatus({ app: location.pathname, reset: true });
  setTimeout(schedule, 50);
});
schedule();
`;
}

/** Cap on modules compiled per status check, so a huge graph can't stall it. */
const COMPILE_GRAPH_LIMIT = 500;

/**
 * Compiles `url` and the app modules it imports, transitively (`transformRequest`
 * alone only resolves imports). Returns the first error.
 *
 * @internal
 */
export async function compileGraph(
  server: Pick<ViteDevServer, "transformRequest" | "moduleGraph">,
  url: string,
): Promise<string | undefined> {
  const seen = new Set<string>();
  const queue = [url];
  while (queue.length > 0 && seen.size < COMPILE_GRAPH_LIMIT) {
    const next = queue.shift() as string;
    if (seen.has(next)) continue;
    seen.add(next);
    try {
      await server.transformRequest(next);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // Name the failing module: the error may not say where.
      const loc = (error as { loc?: { file?: string; line?: number } }).loc;
      const where = loc?.file
        ? `${loc.file}${loc.line ? `:${loc.line}` : ""}`
        : next;
      return message.includes(path.basename(where.split(":")[0]))
        ? message
        : `${where}: ${message}`;
    }
    const mod = await server.moduleGraph.getModuleByUrl(next);
    for (const dep of mod?.importedModules ?? []) {
      const file = dep.file ?? "";
      if (
        !file ||
        file.includes("/node_modules/") ||
        dep.url.startsWith("/@id/")
      ) {
        continue;
      }
      // CSS and assets are imported too; only script modules can fail to build.
      if (!/\.[cm]?[jt]sx?$/.test(file)) continue;
      queue.push(dep.url);
    }
  }
  return undefined;
}

const pageHtml = (
  title: string,
  entryUrl: string,
  rootAttrs = "",
) => `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="color-scheme" content="light dark" />
    <title>${title}</title>
  </head>
  <body>
    <div id="root"${rootAttrs}></div>
    <script type="module" src="${entryUrl}"></script>
  </body>
</html>
`;

const fixtureBody = z.strictObject({
  format: z.literal("JSON_ARRAY"),
  parameters: z.strictObject({}).nullish(),
});

async function serveFixture(
  server: ViteDevServer,
  projectRoot: string,
  req: IncomingMessage & { body?: unknown },
  res: ServerResponse,
) {
  const fail = (status: number) => {
    res.statusCode = status;
    res.end();
  };
  if (req.method !== "POST") return fail(405);
  const url = req.url ?? "";
  if (
    !/^\/design\/__fixtures\/[A-Za-z0-9_~-][A-Za-z0-9_.~-]*\/[^/?#]+$/.test(
      url,
    ) ||
    req.headers["content-type"]?.split(";")[0].trim().toLowerCase() !==
      "application/json"
  )
    return fail(400);
  let body = req.body;
  try {
    const query = decodeURIComponent(path.basename(url));
    if (!query.trim() || query === "." || query === ".." || /[\\/]/.test(query))
      return fail(400);
    if (body === undefined) {
      let raw = "";
      for await (const chunk of req) {
        raw += chunk;
        if (raw.length > 4096) return fail(413);
      }
      body = JSON.parse(raw);
    }
  } catch {
    return fail(400);
  }
  if (!fixtureBody.safeParse(body).success) return fail(400);
  const file = path.join(projectRoot, "server/design/fixtures.ts");
  if (!fs.existsSync(file)) return fail(404);
  const controller = new AbortController();
  res.once("close", () => controller.abort());
  function reportError(error: unknown) {
    const detail =
      error instanceof Error ? (error.stack ?? error.message) : String(error);
    server.config.logger.error(`[design] ${url}: ${detail}`);
  }
  try {
    const { resolveFixture } = await server.ssrLoadModule(file);
    const request = new Request(new URL(url, "http://localhost"), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "text/event-stream",
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const response: unknown = await resolveFixture(request);
    if (response === undefined) return fail(404);
    if (!(response instanceof Response)) return fail(502);
    if (
      !response.ok ||
      response.redirected ||
      !response.body ||
      response.headers
        .get("content-type")
        ?.split(";")[0]
        .trim()
        .toLowerCase() !== "text/event-stream"
    ) {
      void response.body?.cancel().catch(reportError);
      return fail(502);
    }
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-store");
    await response.body.pipeTo(Writable.toWeb(res), {
      signal: controller.signal,
    });
  } catch (error) {
    if (!controller.signal.aborted) reportError(error);
    if (!res.headersSent && !res.destroyed) fail(500);
    else res.destroy();
  }
}

/** @internal `/design`, `/design/<name>`, `/design/__stream/<name>` and `/design/__status`. */
export function designVitePlugin({
  builderOrigins = [],
}: { builderOrigins?: string[] } = {}): Plugin {
  let root = process.cwd();
  // The app folder (the dev server's working directory).
  const projectRoot = process.cwd();
  const pageReports = new Map<
    string,
    {
      version: ReturnType<typeof pageVersion>;
      rendered: boolean;
      errors: ReportedError[];
    }
  >();
  // The app's pages, per path, and the path reported last.
  const appReports = new Map<
    string,
    { rendered: boolean; template: boolean; errors: ReportedError[] }
  >();
  let appPath: string | undefined;

  // Streamed drafts (.staging/<name>.tsx): by name, the published version and
  // the staging mtime it came from.
  const streams = new Map<
    string,
    {
      code: string | null;
      // The last watcher event: the staging file's mtime then, and when it came.
      written: number;
      seen: number;
      busy: boolean;
      pending: boolean;
      last: number;
    }
  >();
  // Pages whose latest version waits for mock.ts (kept when its draft is moved in).
  const waiting = new Set<string>();
  const stagingFile = (name: string) =>
    path.join(root, "src/design/.staging", `${name}.tsx`);
  const finalFile = (name: string) =>
    name === "mock"
      ? path.join(root, "src/design/mock.ts")
      : path.join(root, "src/design/pages", `${name}.tsx`);
  const streamName = (file: string): string | undefined => {
    const rel = path
      .relative(path.join(root, "src/design"), file)
      .split(path.sep)
      .join("/");
    if (rel === "mock.ts") return "mock";
    const name = /^(?:\.staging|pages)\/([A-Za-z0-9_-]+)\.tsx$/.exec(rel)?.[1];
    return name && name !== "mock" && !isReservedName(name) ? name : undefined;
  };
  const streamCssDir = path.join(
    projectRoot,
    "node_modules/.appkit-design-stream",
  );
  const streamCssIds = new Set<string>();
  // Words in streamed string literals: Tailwind rebuilds only for new ones.
  const streamTokens = new Set<string>();
  const newTokens = (code: string) => {
    let added = false;
    for (const m of code.matchAll(/["'`]([^"'`\n]*)["'`]/g)) {
      for (const token of m[1].split(/\s+/)) {
        if (token && !streamTokens.has(token)) {
          streamTokens.add(token);
          added = true;
        }
      }
    }
    return added;
  };
  let viteServer: ViteDevServer | undefined;
  /** The published version of a page while it streams, else null (from disk). */
  const streamedCode = (name: string) => {
    const code = streams.get(name)?.code ?? null;
    // A builder starting over deletes it; the watcher reports that later.
    return code !== null &&
      fs.existsSync(stagingFile(name)) &&
      !fs.existsSync(finalFile(name))
      ? code
      : null;
  };
  const reloadFile = async (file: string) => {
    for (const mod of viteServer?.moduleGraph.getModulesByFile(file) ?? []) {
      // Not imported (page closed): a hot update would reload every page.
      if (mod.importers.size === 0 && !mod.isSelfAccepting) continue;
      await viteServer?.reloadModule(mod);
    }
  };
  const reloadCss = async () => {
    for (const id of streamCssIds) {
      const mod = await viteServer?.moduleGraph.getModuleById(id);
      if (mod) await viteServer?.reloadModule(mod);
    }
  };
  const isValid = async (code: string) => {
    const vite = (await import("vite")) as typeof import("vite") & {
      transformWithOxc?: (
        code: string,
        file: string,
        opts: object,
      ) => Promise<unknown>;
    };
    try {
      if (vite.transformWithOxc) {
        await vite.transformWithOxc(code, "draft.tsx", { lang: "tsx" });
      } else {
        await vite.transformWithEsbuild(code, "draft.tsx", { loader: "tsx" });
      }
      return true;
    } catch {
      return false;
    }
  };
  /** Whether a page, compiled as Vite serves it (its tsconfig applies), imports the mock. */
  const usesMock = async (code: string, file: string) => {
    const vite = (await import("vite")) as typeof import("vite") & {
      transformWithOxc?: (
        code: string,
        file: string,
        opts: object,
      ) => Promise<{ code: string }>;
    };
    try {
      const js = vite.transformWithOxc
        ? await vite.transformWithOxc(code, file, {
            lang: "tsx",
            jsx: { runtime: "automatic" },
          })
        : await vite.transformWithEsbuild(code, file, {
            loader: "tsx",
            jsx: "automatic",
          });
      return importsMock(vite.parseAst(js.code));
    } catch {
      // It doesn't build: loading it shows that error, with or without the mock.
      return false;
    }
  };
  /** A page using `../mock` before mock.ts exists would render without its data. */
  const waitsForMock = async (code: string, file: string) =>
    !fs.existsSync(finalFile("mock")) &&
    (await usesMock(code, file)) &&
    // Again: it may have landed while compiling.
    !fs.existsSync(finalFile("mock"));
  /**
   * Whether the finished page exists and is published: one that waits for
   * mock.ts (streamed or not) is published when it lands.
   */
  const finalReady = async (name: string) => {
    let code: string;
    try {
      code = fs.readFileSync(finalFile(name), "utf-8");
    } catch {
      return false;
    }
    if (!(await waitsForMock(code, finalFile(name)))) return true;
    waiting.add(name);
    return false;
  };
  /** Publishes the renderable version of a staging file, if it changed. */
  const publish = async (name: string) => {
    const s = streams.get(name);
    if (!s) return;
    const wait = s.last + STREAM_INTERVAL_MS - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    if (fs.existsSync(finalFile(name))) return;
    let raw: string;
    try {
      raw = fs.readFileSync(stagingFile(name), "utf-8");
    } catch {
      return;
    }
    const code = await renderablePartial(raw, isValid);
    if (code === null || code === s.code) return;
    // Published once mock.ts lands, not before.
    if (await waitsForMock(code, finalFile(name))) {
      waiting.add(name);
      return;
    }
    waiting.delete(name);
    s.code = code;
    s.last = Date.now();
    // Styles first, so the version never shows without its classes.
    if (newTokens(code)) {
      fs.writeFileSync(path.join(streamCssDir, `${name}.tsx`), code);
      await reloadCss();
    }
    await reloadFile(finalFile(name));
    viteServer?.ws.send({
      type: "custom",
      event: "appkit:stream",
      // Times for measuring: written (staging mtime), seen by the watcher, published.
      data: { name, written: s.written, seen: s.seen, published: Date.now() },
    });
  };
  const onStagingChange = async (name: string) => {
    const seen = Date.now();
    let s = streams.get(name);
    if (!s) {
      s = {
        code: null,
        written: 0,
        seen: 0,
        busy: false,
        pending: false,
        last: 0,
      };
      streams.set(name, s);
    }
    s.seen = seen;
    try {
      s.written = fs.statSync(stagingFile(name)).mtimeMs;
    } catch {}
    if (s.busy) {
      s.pending = true;
      return;
    }
    s.busy = true;
    try {
      do {
        s.pending = false;
        await publish(name);
      } while (s.pending);
    } finally {
      s.busy = false;
    }
  };
  /** The finished file landed: Vite hot-updates the module from disk. */
  const onFinal = async (name: string) => {
    const file = finalFile(name);
    let code: string;
    let written: number;
    try {
      code = fs.readFileSync(file, "utf-8");
      written = fs.statSync(file).mtimeMs;
    } catch {
      // Deleted again already (a builder starting the draft over).
      return;
    }
    // Its done event too waits for mock.ts.
    if (await waitsForMock(code, file)) {
      waiting.add(name);
      return;
    }
    const held = waiting.delete(name);
    if (newTokens(code)) {
      fs.writeFileSync(path.join(streamCssDir, `${name}.tsx`), code);
      await reloadCss();
    }
    // Its hot update was held too: send it now.
    if (held) await reloadFile(file);
    viteServer?.ws.send({
      type: "custom",
      event: "appkit:stream",
      data: {
        name,
        done: true,
        written,
        seen: Date.now(),
      },
    });
  };

  return {
    name: "appkit-design",
    apply: "serve",

    configResolved(config) {
      root = config.root;
    },

    resolveId: {
      // Before Vite's resolver, which can't find a streamed file not on disk yet.
      order: "pre",
      handler(id) {
        if (
          id.startsWith(ENTRY_PREFIX) ||
          id.startsWith(STREAM_HOST_PREFIX) ||
          id === BINDINGS_ID ||
          id === APP_READY_ID
        ) {
          return `\0${id}`;
        }
        const clean = id.split("?")[0];
        // As the host imports it, or by file (Fast Refresh imports itself).
        const page =
          /^(?:\/src\/design\/pages\/|.*\/src\/design\/pages\/)([A-Za-z0-9_-]+)\.tsx$/.exec(
            clean,
          )?.[1];
        if (
          page &&
          (clean.startsWith("/src/") || clean === finalFile(page)) &&
          streamedCode(page) !== null
        ) {
          return finalFile(page);
        }
      },
    },

    transformIndexHtml(_html, ctx) {
      // App pages only (design pages report themselves); also without a builder.
      if (resolveDesignPage(root, ctx.path.split("?")[0]) !== undefined) return;
      return [
        {
          tag: "script",
          attrs: { type: "module", src: `/@id/__x00__${APP_READY_ID}` },
          injectTo: "body",
        },
      ];
    },

    async load(id) {
      if (id === `\0${BINDINGS_ID}`) {
        return 'export const initialBindings = import.meta.glob("/src/design/bindings/*.tsx");';
      }
      if (id === `\0${APP_READY_ID}`) return appReadyModule(builderOrigins);
      if (
        id.startsWith(`\0${STREAM_HOST_PREFIX}`) &&
        id.endsWith(ENTRY_SUFFIX)
      ) {
        const name = id.slice(
          STREAM_HOST_PREFIX.length + 1,
          -ENTRY_SUFFIX.length,
        );
        return /^[A-Za-z0-9_-]+$/.test(name)
          ? streamHostModule(name, hasReactRouter(root))
          : undefined;
      }
      // A streamed page: its latest renderable version.
      const loaded = id.split("?")[0];
      const streamed =
        streams.has(path.basename(loaded, ".tsx")) &&
        loaded === finalFile(path.basename(loaded, ".tsx"))
          ? streamedCode(path.basename(loaded, ".tsx"))
          : null;
      if (streamed !== null) return streamed;
      if (!id.startsWith(`\0${ENTRY_PREFIX}`)) return;
      if (!id.endsWith(ENTRY_SUFFIX)) return;
      const file = id.slice(ENTRY_PREFIX.length + 1, -ENTRY_SUFFIX.length);
      if (PAGE_FILE.test(file)) {
        const router = hasReactRouter(root);
        return entryModule(file, builderOrigins, router);
      }
    },

    // A deleted draft still in the graph would reload every page.
    async hotUpdate({ type, file, modules, read }) {
      const name = streamName(file);
      if (
        type === "delete" &&
        name &&
        (file === finalFile(name) || file === stagingFile(name))
      ) {
        // Forget it, and its mock import, or a mock update reloads every page.
        for (const mod of modules) {
          this.environment.moduleGraph.invalidateModule(mod);
          for (const dep of mod.importedModules) dep.importers.delete(mod);
        }
        return [];
      }
      // A finished page waiting for mock.ts (streamed or not) would fail to
      // load, and then lose its update: onFinal sends it once mock.ts lands.
      if (
        type !== "delete" &&
        name &&
        name !== "mock" &&
        file === finalFile(name) &&
        (await waitsForMock(
          await Promise.resolve(read()).catch(() => ""),
          file,
        ))
      ) {
        waiting.add(name);
        return [];
      }
      // Nothing imports it yet: no boundary, Vite would reload every page.
      if (name && file === finalFile(name)) {
        const live = modules.filter(
          (mod) => mod.importers.size > 0 || mod.isSelfAccepting,
        );
        if (live.length < modules.length) return live;
      }
    },

    // Tailwind scans files: point it at the streamed versions too.
    transform: {
      order: "pre",
      handler(code, id) {
        const file = id.split("?")[0];
        if (
          !file.endsWith(".css") ||
          !file.startsWith(path.join(root, "src")) ||
          !code.includes("@import")
        ) {
          return;
        }
        streamCssIds.add(id);
        return `${code}\n@source "${streamCssDir}";\n`;
      },
    },

    configureServer(server) {
      viteServer = server;
      fs.mkdirSync(streamCssDir, { recursive: true });
      const onFile = (file: string) => {
        const name = streamName(file);
        if (!name) return;
        // A draft file must never take the dev server down.
        const failed = (error: unknown) =>
          server.config.logger.warn(
            `[appkit-design] ${name}: ${String(error)}`,
          );
        if (file === stagingFile(name)) onStagingChange(name).catch(failed);
        else if (
          file === finalFile(name) &&
          (streams.has(name) || waiting.has(name))
        )
          onFinal(name).catch(failed);
        // mock.ts is out: publish the versions that waited for it.
        if (name === "mock") {
          for (const page of [...waiting]) {
            onFile(
              fs.existsSync(finalFile(page))
                ? finalFile(page)
                : stagingFile(page),
            );
          }
        }
      };
      server.watcher?.on("add", onFile);
      server.watcher?.on("change", onFile);
      // A new draft by the same name starts from nothing.
      server.watcher?.on("unlink", (file) => {
        const name = streamName(file);
        if (name && file === stagingFile(name)) streams.delete(name);
      });
      server.middlewares.use(async (req, res, next) => {
        const pathname = req.url?.split("?")[0] ?? "";

        if (
          pathname === "/design/__fixtures" ||
          pathname.startsWith("/design/__fixtures/")
        ) {
          return serveFixture(server, projectRoot, req, res);
        }

        // A fresh preview can request the glob before Vite observes an add or unlink.
        if (pathname === `/@id/__x00__${BINDINGS_ID}`) {
          const graph = server.environments.client.moduleGraph;
          const bindings = graph.getModuleById(`\0${BINDINGS_ID}`);
          if (bindings) graph.invalidateModule(bindings);
        }

        // Deleted a moment ago: drop Vite's cached transform.
        const deleted = /^\/src\/design\/pages\/([A-Za-z0-9_-]+)\.tsx$/.exec(
          pathname,
        )?.[1];
        if (
          deleted &&
          streamedCode(deleted) === null &&
          !fs.existsSync(finalFile(deleted))
        ) {
          for (const mod of server.moduleGraph.getModulesByFile(
            finalFile(deleted),
          ) ?? []) {
            server.moduleGraph.invalidateModule(mod);
          }
        }

        // The status endpoint is also read by builder pages on other origins.
        const origin = req.headers?.origin;
        if (
          typeof origin === "string" &&
          builderOrigins.includes(origin) &&
          pathname === STATUS_PATH
        ) {
          res.setHeader("Access-Control-Allow-Origin", origin);
          res.setHeader("Vary", "Origin");
          if (req.method === "OPTIONS") {
            res.setHeader("Access-Control-Allow-Methods", "GET, POST");
            res.setHeader("Access-Control-Allow-Headers", "Content-Type");
            res.statusCode = 204;
            res.end();
            return;
          }
        }

        const streamPage = STREAM_ROUTE.exec(pathname)?.[1];
        if (streamPage && !isReservedName(streamPage)) {
          // With a version out, a failed import is an error, not still pending.
          const published =
            streamedCode(streamPage) !== null || (await finalReady(streamPage));
          const html = await server.transformIndexHtml(
            req.url ?? pathname,
            pageHtml(
              `Streaming: ${streamPage}`,
              `/@id/__x00__${STREAM_HOST_PREFIX}${streamPage}${ENTRY_SUFFIX}`,
              published ? " data-published" : "",
            ),
          );
          res.setHeader("Content-Type", "text/html");
          res.end(html);
          return;
        }

        if (pathname === STATUS_PATH) {
          if (req.method === "POST") {
            // express.json() may have parsed it already (AppKit's server).
            let body = (req as { body?: { page?: unknown } }).body;
            if (body === undefined) {
              let raw = "";
              for await (const chunk of req) raw += chunk;
              try {
                body = JSON.parse(raw);
              } catch {}
            }
            const r = body as {
              page?: unknown;
              app?: unknown;
              reset?: unknown;
              ok?: unknown;
              template?: unknown;
              error?: unknown;
            };
            if (typeof r?.page === "string") {
              const version = pageVersion(server.config.root, r.page);
              let entry = pageReports.get(r.page);
              if (r.reset === true || !entry || entry.version !== version) {
                entry = { version, rendered: false, errors: [] };
                pageReports.set(r.page, entry);
              }
              if (typeof r.ok === "boolean") entry.rendered = r.ok;
              if (typeof r.error === "string")
                entry.errors.push({ error: r.error });
            }
            if (typeof r?.app === "string") {
              let entry = appReports.get(r.app);
              if (r.reset === true || !entry) {
                entry = { rendered: false, template: false, errors: [] };
                appReports.set(r.app, entry);
              }
              appPath = r.app;
              if (typeof r.ok === "boolean") {
                entry.rendered = r.ok;
                entry.template = r.template === true;
              }
              if (typeof r.error === "string") {
                entry.errors.push({ error: r.error });
              }
            }
            res.statusCode = 204;
            res.end();
            return;
          }
          res.setHeader("Content-Type", "application/json");
          res.setHeader("Cache-Control", "no-store");
          const indexReport = pageReports.get("index");
          const status = designStatus(
            server.config.root,
            indexReport?.rendered ? indexReport.version : undefined,
          );
          // Per page, for the version on disk (null until a browser reported).
          const pages = await Promise.all(
            status.pages.map(async (page) => {
              const report = pageReports.get(page.name);
              const known =
                !!report &&
                report.version === pageVersion(server.config.root, page.name);
              const file = resolveDesignPage(server.config.root, page.path);
              const binding = `/src/design/bindings/${page.name}.tsx`;
              let pageCompileError = file
                ? await compileGraph(
                    server,
                    `/${path.relative(server.config.root, file).split(path.sep).join("/")}`,
                  )
                : "missing";
              if (
                !pageCompileError &&
                fs.existsSync(path.join(root, binding))
              ) {
                pageCompileError = await compileGraph(server, binding);
              }
              const info = {
                ...page,
                compiled: pageCompileError === undefined,
                ...(pageCompileError ? { compileError: pageCompileError } : {}),
                rendered: !pageCompileError && known && report.rendered,
                errors: known ? report.errors : null,
              };
              return { ...info, state: pageState(info) };
            }),
          );
          // The app: compiled from index.html's entry, plus its reports.
          const entry = appEntry(server.config.root);
          const appCompileError = entry
            ? await compileGraph(server, entry)
            : undefined;
          const appReport =
            appPath === undefined ? undefined : appReports.get(appPath);
          const app = {
            entry: entry ?? null,
            compiled: !!entry && appCompileError === undefined,
            ...(appCompileError ? { compileError: appCompileError } : {}),
            path: appPath ?? null,
            rendered: appReport?.rendered ?? false,
            template: appReport?.template ?? false,
            errors: appReport ? appReport.errors : null,
          };
          // `compiled`: the index page's server-side build, no browser needed.
          const index = resolveDesignPage(server.config.root, "/design");
          const indexPage =
            index && !status.placeholder
              ? pages.find((page) => page.name === "index")
              : undefined;
          const compiled = indexPage?.compiled ?? false;
          const compileError = indexPage?.compileError;
          const waitingFor = !index
            ? "index"
            : status.placeholder
              ? "placeholder"
              : !compiled
                ? "compile"
                : !status.ready
                  ? "paint"
                  : null;
          res.end(
            JSON.stringify({
              ...status,
              ready: compiled && status.ready,
              pages,
              compiled,
              ...(compileError ? { compileError } : {}),
              waitingFor,
              app,
            }),
          );
          return;
        }

        const file = resolveDesignPage(server.config.root, pathname);
        if (file === undefined) return next();
        if (file === null) {
          res.statusCode = 404;
          res.setHeader("Content-Type", "text/plain");
          res.end(
            `No design page for ${pathname}. Add client/src/design/index.tsx (for /design) or client/src/design/pages/<name>.tsx (for /design/<name>) with a default export. "index" and names starting with "__" are reserved for page files.`,
          );
          return;
        }
        try {
          const name = path.basename(file, path.extname(file));
          const title = name === "index" ? "Design" : `Design: ${name}`;
          const rel = path
            .relative(path.join(server.config.root, "src/design"), file)
            .split(path.sep)
            .join("/");
          const html = await server.transformIndexHtml(
            req.url ?? pathname,
            pageHtml(title, `/@id/__x00__${ENTRY_PREFIX}${rel}${ENTRY_SUFFIX}`),
          );
          res.setHeader("Content-Type", "text/html");
          res.end(html);
        } catch (error) {
          next(error);
        }
      });
    },
  };
}
