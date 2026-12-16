import fs from "node:fs";
import path from "node:path";

import type { Logger, Plugin, UserConfig } from "vite";

const VIEWS_DIR = "mcp/views";
const CACHE_DIR = "node_modules/.cache/appkit-mcp-views";
const OUT_DIR = "dist/mcp/views";
/** MCP Apps hosts download the whole view file, so big builds are worth calling out. */
const SIZE_WARN_BYTES = 1_000_000;
/**
 * Marker plugin in the nested builds: our own `configResolved` sees it and the
 * nested build's `closeBundle`/`configureServer` skip instead of recursing.
 */
const NESTED_PLUGIN = "appkit-mcp-views-nested";

/** View names from `<vite root>/mcp/views/*.tsx`, sorted. @internal */
export function listViews(viteRoot: string): string[] {
  const dir = path.join(viteRoot, VIEWS_DIR);
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .map((file) => /^([A-Za-z0-9_-]+)\.tsx$/.exec(file)?.[1])
    .filter((name): name is string => !!name)
    .sort();
}

/** The one-page HTML the nested build starts from. @internal */
export function viewEntryHtml(name: string): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="color-scheme" content="light dark" />
    <title>AppKit MCP view: ${name}</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="./${name}.tsx"></script>
  </body>
</html>
`;
}

/**
 * The entry that renders one view: it imports the view, appkit-ui's styles and
 * the MCP Apps provider, and mounts the view inside the provider. The provider
 * comes from `@databricks/appkit-ui/react/beta/mcp` (beta, like `mcp()` itself).
 * @internal
 */
export function viewEntryModule(cacheDir: string, viewFile: string): string {
  const rel = path.relative(cacheDir, viewFile).split(path.sep).join("/");
  const viewImport = rel.startsWith(".") ? rel : `./${rel}`;
  return `import { createRoot } from "react-dom/client";
import "@databricks/appkit-ui/styles.css";
import { McpViewProvider } from "@databricks/appkit-ui/react/beta/mcp";
import View from "${viewImport}";

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <McpViewProvider>
      <View />
    </McpViewProvider>,
  );
}
`;
}

/** Warns through Vite's logger when a built view's HTML is oversized. @internal */
export function warnIfOversized(
  logger: Pick<Logger, "warn">,
  htmlPath: string,
): void {
  let size: number;
  try {
    size = fs.statSync(htmlPath).size;
  } catch {
    return;
  }
  if (size > SIZE_WARN_BYTES) {
    logger.warn(
      `[appkit-mcp-views] ${path.basename(htmlPath)} is ${Math.ceil(size / 1000)} kB. ` +
        "An MCP Apps host downloads the whole view before rendering; consider smaller imports.",
    );
  }
}

/**
 * Copies the built single-file HTML to `<app>/dist/mcp/views/<name>.html`, the
 * path `readView` serves, and warns when it is oversized. Runs after every
 * build. The build lands under the cache dir because
 * rolldown-vite names the HTML after the entry's path relative to the root,
 * not the rollup input key.
 */
function publish(
  name: string,
  cacheOutDir: string,
  entryHtml: string,
  viteRoot: string,
  appRoot: string,
  logger: Pick<Logger, "warn"> | undefined,
): void {
  const builtHtml = path.join(cacheOutDir, path.relative(viteRoot, entryHtml));
  const finalHtml = path.join(appRoot, OUT_DIR, `${name}.html`);
  // A failed copy fails the build: mcp() would otherwise serve an old view.
  fs.mkdirSync(path.dirname(finalHtml), { recursive: true });
  const tempHtml = `${finalHtml}.${process.pid}.tmp`;
  fs.copyFileSync(builtHtml, tempHtml);
  fs.renameSync(tempHtml, finalHtml);
  if (logger) warnIfOversized(logger, finalHtml);
}

/** Deletes built views whose source is gone, so mcp() cannot serve them. @internal */
export function removeStaleViews(appRoot: string, views: string[]): void {
  const dir = path.join(appRoot, OUT_DIR);
  if (!fs.existsSync(dir)) return;
  for (const file of fs.readdirSync(dir)) {
    if (file.endsWith(".html") && !views.includes(file.slice(0, -5)))
      fs.rmSync(path.join(dir, file));
  }
}

/**
 * Builds one view to `<app>/dist/mcp/views/<name>.html` as a single
 * self-contained file. It reuses the app's own Vite config file, so Tailwind,
 * aliases and React work exactly like in the app build. Returns the files the
 * view was built from, so dev knows which changes rebuild it.
 */
async function buildView(
  viteRoot: string,
  name: string,
  files = new Set<string>(),
): Promise<Set<string>> {
  const { build, loadConfigFromFile, mergeConfig } = await import("vite");
  const { viteSingleFile } = await import("vite-plugin-singlefile");

  // The app root is the parent of the Vite root (<app>/client), as in the
  // template and the playground; views land next to dist/mcp/tools there.
  const appRoot = path.dirname(viteRoot);
  const cacheDir = path.join(viteRoot, CACHE_DIR);
  // One out dir per view, which each build empties.
  const cacheOutDir = path.join(cacheDir, "dist", name);
  const entryHtml = path.join(cacheDir, `${name}.html`);
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.writeFileSync(entryHtml, viewEntryHtml(name));
  fs.writeFileSync(
    path.join(cacheDir, `${name}.tsx`),
    viewEntryModule(cacheDir, path.join(viteRoot, VIEWS_DIR, `${name}.tsx`)),
  );

  const loaded = await loadConfigFromFile(
    { command: "build", mode: "production" },
    undefined,
    viteRoot,
  );
  let sizeLogger: Pick<Logger, "warn"> | undefined;
  const recordFile = (id: string) => {
    const file = id.split("?")[0];
    if (path.isAbsolute(file)) files.add(path.resolve(file));
  };
  const config = mergeConfig(loaded?.config ?? {}, {
    root: viteRoot,
    // Its own Vite cache, so a view build never touches the dev server's optimized deps.
    cacheDir: path.join(cacheDir, "vite"),
    plugins: [
      viteSingleFile(),
      {
        name: NESTED_PLUGIN,
        enforce: "pre",
        load(id) {
          recordFile(id);
        },
      },
      {
        name: "appkit-mcp-views-publish",
        configResolved(resolved) {
          sizeLogger = resolved.logger;
        },
        buildEnd() {
          for (const id of this.getModuleIds()) recordFile(id);
        },
        writeBundle() {
          publish(name, cacheOutDir, entryHtml, viteRoot, appRoot, sizeLogger);
        },
      },
    ],
    build: {
      outDir: cacheOutDir,
      emptyOutDir: true,
    },
  } satisfies UserConfig);
  config.build ??= {};
  // The app's inputs are replaced: this view's entry is the only page built.
  config.build.rollupOptions ??= {};
  config.build.rollupOptions.input = { [name]: entryHtml };
  config.build.watch = null;

  await build({ ...config, configFile: false });
  return files;
}

/**
 * Builds every `client/mcp/views/<name>.tsx` into a single-file
 * `dist/mcp/views/<name>.html` at the app root, once per client build, and in
 * dev again whenever a file the view is built from changes. Add it once to the
 * client's `vite.config.ts`; the AppKit dev server loads that same file, so
 * this one line covers both.
 */
export function appKitMcpViewsPlugin(): Plugin {
  let viteRoot = "";
  let command: "build" | "serve" = "build";
  let nested = false;
  let closed = false;

  return {
    name: "appkit-mcp-views",
    configResolved(config) {
      viteRoot = config.root;
      command = config.command;
      nested = config.plugins.some((plugin) => plugin.name === NESTED_PLUGIN);
      // A reused instance serves a new dev server after the last one closed.
      closed = false;
    },

    configureServer(server) {
      if (nested) return;
      // Rebuilds ride on the dev server's own file watcher. A Vite watch build
      // would add a watch for every file a view imports, node_modules
      // included: thousands of them next to the dev server's own.
      const filesByView = new Map<string, Set<string>>();
      const pending = new Set<string>();
      // Views whose last build failed, retried when a file is added: creating a
      // missing import fires "add", which "change" never sees.
      const failed = new Set<string>();
      let running = false;
      const rebuild = async (names: Iterable<string>) => {
        for (const name of names) pending.add(name);
        if (running) return;
        running = true;
        try {
          for (const name of pending) {
            if (closed) return;
            pending.delete(name);
            const files = new Set<string>();
            try {
              await buildView(viteRoot, name, files);
              failed.delete(name);
            } catch (error) {
              failed.add(name);
              for (const file of filesByView.get(name) ?? []) files.add(file);
              server.config.logger.warn(
                `[appkit-mcp-views] ${error instanceof Error ? error.message : String(error)}`,
              );
            } finally {
              files.add(path.join(viteRoot, VIEWS_DIR, `${name}.tsx`));
              filesByView.set(name, files);
              // The dev server does not watch imports outside the client folder.
              server.watcher.add(
                [...files].filter(
                  (file) =>
                    !file.startsWith(viteRoot + path.sep) &&
                    !file.split(path.sep).includes("node_modules"),
                ),
              );
            }
          }
        } finally {
          running = false;
        }
      };

      // shortcut: a view file added while dev runs needs a restart, the view
      // list is read once here.
      const views = listViews(viteRoot);
      removeStaleViews(path.dirname(viteRoot), views);
      for (const name of views)
        filesByView.set(
          name,
          new Set([path.join(viteRoot, VIEWS_DIR, `${name}.tsx`)]),
        );
      void rebuild(views);
      server.watcher.on("change", (file) => {
        const changed = path.resolve(file);
        // Another pre-load plugin may resolve a module before our hook sees it.
        void rebuild(
          new Set([
            ...failed,
            ...[...filesByView]
              .filter(([, files]) => files.has(changed))
              .map(([name]) => name),
          ]),
        );
      });
      server.watcher.on("add", () => {
        if (failed.size > 0) void rebuild([...failed]);
      });
    },

    // In build mode this runs at the end of the app's client build; in dev the
    // dev server calls it on close, which stops further rebuilds.
    closeBundle() {
      if (nested) return;
      if (command === "serve") {
        closed = true;
        return;
      }
      return (async () => {
        const views = listViews(viteRoot);
        removeStaleViews(path.dirname(viteRoot), views);
        for (const name of views) {
          await buildView(viteRoot, name);
        }
      })();
    },
  };
}
