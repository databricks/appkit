import { once } from "node:events";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";

import express from "express";
import { createServer } from "vite";
import { afterEach, describe, expect, test, vi } from "vitest";

import { createTestApp, type TestApp } from "../../../testing";
import { server } from "../../server";
import { design } from "../index";
import {
  appReadyModule,
  designStatus,
  designVitePlugin,
  entryModule,
  listDesignPages,
  resolveDesignPage,
  pageState,
} from "../vite-plugin";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "appkit-design-"));

const PAGE = "export default function Page() { return null; }";

function clientWith(files: string[] | Record<string, string>) {
  const root = tmp();
  const entries = Array.isArray(files)
    ? files.map((f) => [f, PAGE] as const)
    : Object.entries(files);
  for (const [file, text] of entries) {
    const full = path.join(root, file);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, text);
  }
  return root;
}

describe("resolveDesignPage", () => {
  const root = clientWith([
    "src/design/index.tsx",
    "src/design/pages/orders.tsx",
    "src/design/pages/legacy.jsx",
    "src/design/bindings/orders.tsx",
  ]);

  test("/design is the index page", () => {
    expect(resolveDesignPage(root, "/design")).toBe(
      path.join(root, "src/design/index.tsx"),
    );
    expect(resolveDesignPage(root, "/design/")).toBe(
      path.join(root, "src/design/index.tsx"),
    );
  });

  test("/design/<name> is pages/<name>", () => {
    expect(resolveDesignPage(root, "/design/orders")).toBe(
      path.join(root, "src/design/pages/orders.tsx"),
    );
    expect(resolveDesignPage(root, "/design/legacy")).toBe(
      path.join(root, "src/design/pages/legacy.jsx"),
    );
  });

  test("anything under /design that isn't a page is null (served as 404)", () => {
    expect(resolveDesignPage(clientWith([]), "/design")).toBeNull();
    for (const p of [
      "/design/missing",
      "/design/a/b",
      "/design/bindings/orders",
      "/design/../secret",
      "/design/orders.tsx",
    ]) {
      expect(resolveDesignPage(root, p)).toBeNull();
    }
  });

  test('"index" and "__*" are reserved, not page names', () => {
    const r = clientWith([
      "src/design/index.tsx",
      "src/design/pages/index.tsx",
      "src/design/pages/__status.tsx",
    ]);
    expect(resolveDesignPage(r, "/design/index")).toBeNull();
    expect(resolveDesignPage(r, "/design/__status")).toBeNull();
    expect(listDesignPages(r)).toEqual([{ name: "index", path: "/design" }]);
  });

  test("paths outside /design are left alone", () => {
    for (const p of ["/", "/designer", "/api/design", "/orders"]) {
      expect(resolveDesignPage(root, p)).toBeUndefined();
    }
  });
});

describe("listDesignPages", () => {
  test("index first, then pages by name", () => {
    const root = clientWith([
      "src/design/index.tsx",
      "src/design/pages/settings.tsx",
      "src/design/pages/orders.jsx",
      "src/design/pages/notes.md",
    ]);
    expect(listDesignPages(root)).toEqual([
      { name: "index", path: "/design" },
      { name: "orders", path: "/design/orders" },
      { name: "settings", path: "/design/settings" },
    ]);
  });

  test("no design folder, no pages", () => {
    expect(listDesignPages(clientWith([]))).toEqual([]);
  });
});

describe("designStatus", () => {
  const mtime = (root: string) =>
    fs.statSync(path.join(root, "src/design/index.tsx")).mtimeMs;

  test("ready only for a real index page painted since its last change", () => {
    const root = clientWith({
      "src/design/index.tsx": PAGE,
      "src/design/pages/orders.tsx": PAGE,
    });
    expect(designStatus(root, undefined)).toEqual({
      ready: false,
      placeholder: false,
      pages: [
        { name: "index", path: "/design" },
        { name: "orders", path: "/design/orders" },
      ],
    });
    expect(designStatus(root, mtime(root)).ready).toBe(true);
    // A paint of an older version of the file doesn't count.
    expect(designStatus(root, mtime(root) - 1000).ready).toBe(false);
  });

  test("never ready while index is the template placeholder", () => {
    const root = clientWith({
      "src/design/index.tsx": `export const designPlaceholder = true;\n${PAGE}`,
    });
    expect(designStatus(root, mtime(root))).toMatchObject({
      ready: false,
      placeholder: true,
    });
  });

  test("never ready without an index page", () => {
    const root = clientWith(["src/design/pages/orders.tsx"]);
    expect(designStatus(root, 1)).toEqual({
      ready: false,
      placeholder: false,
      pages: [{ name: "orders", path: "/design/orders" }],
    });
  });
});

describe("entryModule", () => {
  test("router mode: basename /design, other pages lazy", () => {
    const code = entryModule("pages/orders.tsx", [], true);
    expect(code).toContain(
      'import * as initial from "/src/design/pages/orders.tsx"',
    );
    expect(code).toContain(
      'createBrowserRouter([{ ErrorBoundary: RouteErrorPage, children: routes }], { basename: "/design" })',
    );
    expect(code).toContain("lazy: async () =>");
    expect(code).not.toContain("eager: true }),");
  });

  test("router mode: AppKit's error page for route errors", () => {
    const code = entryModule("index.tsx", [], true);
    expect(code).toContain(
      'import { ErrorPage } from "@databricks/appkit-ui/react"',
    );
    expect(code).toContain(
      'createElement(ErrorPage, { error: useRouteError(), homeLink: createElement(Link, { to: "/" }, "Back to home") })',
    );
    expect(code).toContain("ErrorBoundary: RouteErrorPage");
  });

  test("routes and lists only non-reserved page files", () => {
    const code = entryModule("index.tsx", [], true);
    expect(code).toContain('"!/src/design/pages/index.{tsx,jsx}"');
    expect(code).toContain('"!/src/design/pages/__*"');
  });

  test("waits for real content before reporting ready", () => {
    const code = entryModule("index.tsx", [], false);
    expect(code).toContain("await document.fonts?.ready");
    expect(code).toContain("new MutationObserver(");
    expect(code).toContain("pendingFetches === 0 && quiet");
    expect(code).toContain("host.blockers === 0");
    // A Suspense fallback holds readiness while it's on screen.
    expect(code).toContain("pendingFallback: createElement(Pending)");
    // The useDesignReady() contract with appkit-ui.
    expect(code).toContain("window.__appkitDesign ??= { blockers: 0 }");
  });

  test("without react-router it renders just the page", () => {
    const code = entryModule("index.tsx", [], false);
    expect(code).not.toContain("react-router");
    expect(code).toContain('import * as initial from "/src/design/index.tsx"');
  });

  test("posts appkit:design-ready only to the configured origins", () => {
    const code = entryModule(
      "index.tsx",
      ["https://builder.example.com"],
      false,
    );
    expect(code).toContain('const ORIGINS = ["https://builder.example.com"]');
    expect(code).toContain('type: "appkit:design-ready", version: 1');
    expect(code).toContain("target.postMessage(");
    expect(code).not.toContain('"*"');
    expect(code).toContain(
      "const placeholder = mod.designPlaceholder === true",
    );
    expect(code).toContain("current = { name, ok: !placeholder };");
    // Every page renders through appkit-ui's DesignPage (theme, last good
    // frame), and a render error anywhere in the page's tree un-readies the
    // server, with its message.
    expect(code).toContain(
      'import { DesignPage } from "@databricks/appkit-ui/react/beta";',
    );
    expect(code).toContain("createElement(\n        DesignPage,");
    expect(code).toContain(
      "postStatus(name, false, error?.message ?? String(error))",
    );
    // A hot update (e.g. a fix in an imported component) drops the page's
    // earlier errors before it reports again.
    expect(code).toContain(
      "sendStatus({ page: current?.name ?? initialPage, reset: true });",
    );
    // ...and retries a boundary still showing the old error, so a fix in an
    // imported component renders the page again.
    expect(code).toContain("if (boundary.failed) boundary.retry();");
  });
});

describe("app-ready script", () => {
  test("posts appkit:app-ready v1 to the builder origins, never on the template home", () => {
    const code = appReadyModule(["https://builder.example.com"]);
    expect(code).toContain('const ORIGINS = ["https://builder.example.com"]');
    expect(code).toContain(
      'type: "appkit:app-ready", version: 1, path: location.pathname',
    );
    expect(code).toContain(
      'const template = !!document.querySelector("[data-appkit-template-home]")',
    );
    expect(code).toContain("if (!ok || template) return;");
    expect(code).toContain("await document.fonts?.ready");
    expect(code).not.toContain('"*"');
  });

  test("re-checks after client-side navigation and hot updates", () => {
    const code = appReadyModule(["https://builder.example.com"]);
    expect(code).toContain(
      'for (const method of ["pushState", "replaceState"])',
    );
    expect(code).toContain('addEventListener("popstate", schedule)');
    expect(code).toContain('import.meta.hot?.on("vite:afterUpdate"');
  });

  type HtmlHook = (
    html: string,
    ctx: { path: string },
  ) => { attrs: { src: string } }[] | undefined;
  const inject = (origins: string[], urlPath: string) => {
    const plugin = designVitePlugin({ builderOrigins: origins });
    (plugin.configResolved as (c: { root: string }) => void)({
      root: clientWith(["src/design/index.tsx"]),
    });
    return (plugin.transformIndexHtml as HtmlHook)("<html></html>", {
      path: urlPath,
    });
  };

  test("is added to app pages only (with or without a builder origin)", () => {
    const tags = inject(["https://builder.example.com"], "/orders?x=1");
    expect(tags?.[0].attrs.src).toBe(
      "/@id/__x00__virtual:appkit-app-ready.mjs",
    );
    expect(inject(["https://builder.example.com"], "/design")).toBeUndefined();
    expect(
      inject(["https://builder.example.com"], "/design/x"),
    ).toBeUndefined();
    // Without a builder it still reports to /design/__status.
    expect(inject([], "/")?.[0].attrs.src).toBe(
      "/@id/__x00__virtual:appkit-app-ready.mjs",
    );
  });
});

describe("builderOrigin", () => {
  const construct = (builderOrigin: string | string[]) => {
    const { plugin: DesignPlugin, config } = design({ builderOrigin });
    return new DesignPlugin(config);
  };

  describe("APPKIT_DESIGN_BUILDER_ORIGIN, when builderOrigin isn't passed", () => {
    const ENV = "APPKIT_DESIGN_BUILDER_ORIGIN";
    afterEach(() => {
      delete process.env[ENV];
    });
    // What the plugin posts to and allows CORS for.
    const originsOf = (config: Parameters<typeof design>[0] = {}) => {
      const { plugin: DesignPlugin, config: c } = design(config);
      return (new DesignPlugin(c) as unknown as { builderOrigins: string[] })
        .builderOrigins;
    };

    test("is the builder origin of a bare design(), as scaffolded", () => {
      process.env[ENV] = "https://builder.example.com";
      expect(originsOf()).toEqual(["https://builder.example.com"]);
    });

    test("takes several origins, comma-separated", () => {
      process.env[ENV] = " https://a.example.com , http://localhost:3000,";
      expect(originsOf()).toEqual([
        "https://a.example.com",
        "http://localhost:3000",
      ]);
    });

    test("an explicit builderOrigin wins", () => {
      process.env[ENV] = "https://env.example.com";
      expect(originsOf({ builderOrigin: "https://own.example.com" })).toEqual([
        "https://own.example.com",
      ]);
    });

    test("unset or empty means no builder", () => {
      expect(originsOf()).toEqual([]);
      process.env[ENV] = "";
      expect(originsOf()).toEqual([]);
    });

    test("is checked like the option, and the error names the variable", () => {
      process.env[ENV] = "*";
      expect(() => originsOf()).toThrow(
        /APPKIT_DESIGN_BUILDER_ORIGIN "\*" must be a bare origin/,
      );
    });

    test("turns on the app-ready script, which needs a builder origin", () => {
      process.env[ENV] = "https://builder.example.com";
      const plugin = designVitePlugin({ builderOrigins: originsOf() });
      const tags = (
        plugin.transformIndexHtml as (
          html: string,
          ctx: { path: string },
        ) => { attrs?: { src?: string } }[] | undefined
      )("", { path: "/index.html" });
      expect(JSON.stringify(tags)).toContain("virtual:appkit-app-ready.mjs");
    });
  });

  test("accepts bare origins", () => {
    expect(() =>
      construct(["https://builder.example.com", "http://localhost:3000"]),
    ).not.toThrow();
  });

  test.each([
    "*",
    "https://builder.example.com/path",
    "builder.example.com",
    "null",
  ])("rejects %s", (origin) => {
    expect(() => construct(origin)).toThrow(/bare origin/);
  });
});

describe("page entry", () => {
  // root: the app's client folder (default: a fresh one, no react-router).
  const load = (
    file: string,
    root = path.join(tmp(), "client"),
    kind = "page",
  ) => {
    const plugin = designVitePlugin();
    (plugin.configResolved as (c: { root: string }) => void)({ root });
    return (plugin.load as (id: string) => Promise<string | undefined>)(
      `\0virtual:appkit-design-${kind}:${file}.mjs`,
    );
  };

  test("statically imports only the requested page, so other drafts can't break it", async () => {
    for (const file of ["index.tsx", "pages/orders.jsx"]) {
      const code = await load(file);
      expect(code?.match(/^import .* from "\/src\/design\/.*"/gm)).toEqual([
        `import * as initial from "/src/design/${file}"`,
      ]);
    }
  });

  test("refuses anything that isn't a design page file", async () => {
    for (const file of [
      "../main.tsx",
      "pages/a/b.tsx",
      "index.ts",
      "pages/x.css",
    ]) {
      expect(await load(file)).toBeUndefined();
    }
  });

  // An app with react-router at a given version installed; returns its client
  // folder. With a stale pre-bundled copy in node_modules/.vite/deps, as the
  // dev server leaves it.
  const routerAt = (version: string) => {
    const app = tmp();
    const dir = path.join(app, "node_modules/react-router");
    fs.mkdirSync(path.join(dir, "dist"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({ name: "react-router", version, main: "dist/index.js" }),
    );
    fs.writeFileSync(path.join(dir, "dist/index.js"), "");
    const deps = path.join(app, "node_modules/.vite/deps");
    fs.mkdirSync(deps, { recursive: true });
    fs.writeFileSync(path.join(deps, "package.json"), '{"type":"module"}');
    fs.writeFileSync(path.join(deps, "react-router.js"), "");
    return path.join(app, "client");
  };

  test.each([
    ["page", "index.tsx"],
    ["stream", "orders"],
  ])(
    "%s uses the router only when the app has react-router 7+",
    async (kind, file) => {
      expect(await load(file, routerAt("7.18.0"), kind)).toContain(
        'from "react-router"',
      );
      // An older react-router (e.g. hoisted by pnpm) has no createBrowserRouter.
      expect(await load(file, routerAt("5.3.4"), kind)).not.toContain(
        "react-router",
      );
      expect(await load(file, undefined, kind)).not.toContain("react-router");
    },
  );
});

test("a new preview sees binding changes before Vite's watcher fires", async () => {
  const binding = "src/design/bindings/orders.tsx";
  const root = clientWith([binding]);
  const vite = await createServer({
    root,
    configFile: false,
    plugins: [designVitePlugin()],
    server: { host: "127.0.0.1", port: 0, watch: null, ws: false },
    optimizeDeps: { noDiscovery: true },
  });
  try {
    await vite.listen();
    const url = new URL(
      "/@id/__x00__virtual:appkit-design-bindings.mjs",
      vite.resolvedUrls?.local[0],
    );
    const bindings = async () => {
      const response = await fetch(url);
      expect(response.ok).toBe(true);
      return response.text();
    };
    expect(await bindings()).toContain(binding);
    fs.unlinkSync(path.join(root, binding));
    expect(await bindings()).not.toContain(binding);
    fs.writeFileSync(path.join(root, binding), PAGE);
    expect(await bindings()).toContain(binding);
  } finally {
    await vite.close();
  }
});

test("adding or removing a binding does not reload every connected app tab", async () => {
  const root = clientWith({
    "src/design/index.tsx": PAGE,
    "stub.js": "export {};",
  });
  const vite = await createServer({
    root,
    configFile: false,
    plugins: [designVitePlugin()],
    resolve: {
      alias: [
        {
          find: /^(react|react-dom\/client|@databricks\/appkit-ui\/react\/beta)$/,
          replacement: path.join(root, "stub.js"),
        },
      ],
    },
    server: { middlewareMode: true, watch: null, ws: false },
    optimizeDeps: { noDiscovery: true },
  });
  try {
    const client = vite.environments.client;
    const send = vi.spyOn(client.hot, "send");
    const entry = "virtual:appkit-design-page:index.tsx.mjs";
    await client.transformRequest(entry);
    const mod = await client.moduleGraph.getModuleByUrl(entry);
    for (const dep of mod?.importedModules ?? [])
      await client.transformRequest(dep.url);
    const file = path.join(root, "src/design/bindings/other.tsx");
    for (const event of ["add", "unlink"] as const) {
      send.mockClear();
      vite.watcher.emit(event, file);
      await vi.waitFor(() => expect(send).toHaveBeenCalled());
      expect(send).not.toHaveBeenCalledWith(
        expect.objectContaining({ type: "full-reload" }),
      );
      expect(send).toHaveBeenCalledWith(
        expect.objectContaining({ type: "update" }),
      );
    }
  } finally {
    await vite.close();
  }
});

test("status checks imports of the selected binding without failing unrelated pages", async () => {
  const root = clientWith({
    "src/design/index.tsx": PAGE,
    "src/design/pages/orders.tsx": PAGE,
    "src/design/bindings/index.tsx": `import './broken';\n${PAGE}`,
    "src/design/bindings/broken.ts": "export const bad = {;",
  });
  const vite = await createServer({
    root,
    configFile: false,
    logLevel: "silent",
    plugins: [designVitePlugin()],
    server: { host: "127.0.0.1", port: 0, hmr: false, ws: false },
    optimizeDeps: { noDiscovery: true },
  });
  try {
    await vite.listen();
    const response = await fetch(
      new URL("/design/__status", vite.resolvedUrls?.local[0]),
    );
    expect(await response.json()).toMatchObject({
      compiled: false,
      ready: false,
      waitingFor: "compile",
      compileError: expect.stringContaining("broken.ts"),
      pages: [
        { name: "index", state: "compile-error" },
        { name: "orders", compiled: true },
      ],
    });
  } finally {
    await vite.close();
  }
});

test.each([true, false])(
  "explicit fixture POSTs only (parsed JSON: %s)",
  async (parsed) => {
    const app = tmp();
    const cwd = process.cwd();
    process.chdir(app);
    const plugin = designVitePlugin();
    process.chdir(cwd);
    const vite = await createServer({
      appType: "custom",
      root: path.join(app, "client"),
      configFile: false,
      plugins: [plugin],
      server: { middlewareMode: true, hmr: false, ws: false },
      optimizeDeps: { noDiscovery: true },
    });
    const api = express();
    if (parsed) api.use(express.json());
    api.use(vite.middlewares);
    api.use((_req, res) => res.sendStatus(418));
    const server = api.listen(0, "127.0.0.1");
    try {
      await once(server, "listening");
      const { port } = server.address() as AddressInfo;
      const base = `http://127.0.0.1:${port}`;
      const fixtures = `${base}/design/__fixtures/`;
      const url = "v1/orders";
      const post = (target = url, body: unknown = { format: "JSON_ARRAY" }) =>
        fetch(new URL(target, fixtures), {
          method: "POST",
          headers: {
            "content-type": "application/json",
            cookie: "private",
            referer: base + "/design/orders",
          },
          body: JSON.stringify(body),
          redirect: "error",
        });
      expect((await post()).status).toBe(404);
      const file = path.join(app, "server/design/fixtures.ts");
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(
        file,
        `
      let aborted = false;
      let cancelled = false;
      export async function resolveFixture(request) {
        if (request.headers.has("cookie") || request.headers.has("referer")) throw new Error("forwarded credentials");
        if ((await request.json()).format !== "JSON_ARRAY") throw new Error("wrong body");
        const path = new URL(request.url).pathname;
        if (path.endsWith("/redirect")) return Response.redirect("http://localhost/api/analytics/query/orders");
        if (path.endsWith("/pending")) {
          request.signal.addEventListener("abort", () => { aborted = true; });
          return new Response(new ReadableStream({
            start(controller) { controller.enqueue(new TextEncoder().encode(": waiting\\n\\n")); },
            cancel() { cancelled = true; },
          }), { headers: {"content-type":"text/event-stream"} });
        }
        if (path.endsWith("/broken")) throw new Error("failed");
        if (path.endsWith("/wrong")) return new Response(new ReadableStream({
          cancel() { throw new Error("cleanup failed"); },
        }), { headers: { "content-type": "text/plain" } });
        if (path === "/design/__fixtures/v1/orders" || (path.endsWith("/closed") && aborted && cancelled)) {
          return new Response('data: {"type":"result","data":[]}\\n\\n', {
            headers: { "content-type": "text/event-stream; charset=utf-8" },
          });
        }
      }
    `,
      );
      const response = await post();
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("text/event-stream");
      expect(await response.text()).toBe(
        'data: {"type":"result","data":[]}\n\n',
      );
      const pending = await post("v1/pending");
      const reader = pending.body?.getReader();
      expect((await reader?.read())?.done).toBe(false);
      await reader?.cancel();
      await expect.poll(async () => (await post("v1/closed")).status).toBe(200);
      expect((await fetch(fixtures + url)).status).toBe(405);
      expect((await post(url, { format: "ARROW_STREAM" })).status).toBe(400);
      expect(
        (
          await post(url, {
            format: "JSON_ARRAY",
            parameters: { id: 1 },
          })
        ).status,
      ).toBe(400);
      expect((await post(url + "?revision=other")).status).toBe(400);
      expect((await post("v2/orders")).status).toBe(404);
      expect((await post("v1/redirect")).status).toBe(502);
      const errors = vi
        .spyOn(vite.config.logger, "error")
        .mockImplementation(() => {});
      expect((await post("v1/wrong")).status).toBe(502);
      expect((await post("v1/broken")).status).toBe(500);
      expect(errors).toHaveBeenCalledWith(
        expect.stringMatching(/\/v1\/wrong: .*cleanup failed/),
      );
      expect(errors).toHaveBeenCalledWith(
        expect.stringMatching(/\/v1\/broken: .*failed/),
      );
      errors.mockRestore();
      expect((await post("/api/analytics/query/orders")).status).toBe(418);
      fs.writeFileSync(
        file,
        `
        export function resolveFixture() {
          return new Response('data: {"type":"result","data":[{"city":"Paris"}]}\\n\\n',
            {headers:{"content-type":"text/event-stream"}});
        }
      `,
      );
      await expect
        .poll(async () => (await post("v2/orders")).text())
        .toContain("Paris");
    } finally {
      server.close();
      await vite.close();
      fs.rmSync(app, { recursive: true, force: true });
    }
  },
);

describe("design plugin outside development", () => {
  let app: TestApp<never> | undefined;
  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  function staticDir() {
    const dir = tmp();
    fs.writeFileSync(
      path.join(dir, "index.html"),
      "<html><body></body></html>",
    );
    return dir;
  }

  test("/design is 404 and nothing else is mounted", async () => {
    app = (await createTestApp({
      nodeEnv: "production",
      plugins: [server({ staticPath: staticDir(), port: 0 }), design()],
    })) as unknown as TestApp<never>;

    expect((await app.get("/design")).status).toBe(404);
    expect((await app.get("/design/orders")).status).toBe(404);
    // The SPA fallback still serves everything else.
    expect((await app.get("/anything")).status).toBe(200);
  });
});

describe("pageState", () => {
  test("from compile, render and error reports", () => {
    const state = (
      compiled: boolean,
      rendered: boolean,
      errors: { error: string }[] | null,
    ) => pageState({ compiled, rendered, errors });
    expect(state(false, false, null)).toBe("compile-error");
    expect(state(true, false, null)).toBe("rendering");
    expect(state(true, true, [])).toBe("ready");
    expect(state(true, true, [{ error: "boom" }])).toBe("failed");
  });
});
