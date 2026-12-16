import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ResolvedConfig, ViteDevServer } from "vite";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  appKitMcpViewsPlugin,
  listViews,
  removeStaleViews,
  viewEntryHtml,
  viewEntryModule,
  warnIfOversized,
} from "../vite-plugin";

const mocks = vi.hoisted(() => ({
  build: vi.fn(),
  loadConfigFromFile: vi.fn().mockResolvedValue(null),
}));
vi.mock("vite", async (importOriginal) => ({
  ...(await importOriginal<typeof import("vite")>()),
  build: mocks.build,
  loadConfigFromFile: mocks.loadConfigFromFile,
}));
vi.mock("vite-plugin-singlefile", () => ({ viteSingleFile: () => ({}) }));

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

const makeTempDir = (label: string) => {
  const dir = mkdtempSync(join(tmpdir(), `appkit-mcp-views-${label}-`));
  tempDirs.push(dir);
  return dir;
};

describe("listViews", () => {
  it("finds view names from mcp/views, sorted", () => {
    const root = makeTempDir("find");
    mkdirSync(join(root, "mcp/views"), { recursive: true });
    writeFileSync(join(root, "mcp/views/pickup-zones.tsx"), "");
    writeFileSync(join(root, "mcp/views/chart.tsx"), "");
    expect(listViews(root)).toEqual(["chart", "pickup-zones"]);
  });

  it("ignores non-tsx files and names with separators or dots", () => {
    const root = makeTempDir("filter");
    mkdirSync(join(root, "mcp/views"), { recursive: true });
    writeFileSync(join(root, "mcp/views/good.tsx"), "");
    writeFileSync(join(root, "mcp/views/styles.css"), "");
    mkdirSync(join(root, "mcp/views/no"), { recursive: true });
    writeFileSync(join(root, "mcp/views/no/hooks.tsx"), "");
    writeFileSync(join(root, "mcp/views/../escape.tsx"), "");
    writeFileSync(join(root, "mcp/views/with.dots.tsx"), "");
    expect(listViews(root)).toEqual(["good"]);
  });

  it("returns nothing without a views folder", () => {
    expect(listViews(makeTempDir("empty"))).toEqual([]);
  });
});

describe("viewEntryHtml", () => {
  it("is a page with a root div and the entry module script", () => {
    const html = viewEntryHtml("pickup-zones");
    expect(html).toContain('<div id="root"></div>');
    expect(html).toContain('src="./pickup-zones.tsx"');
    expect(html).toContain("pickup-zones");
  });
});

describe("viewEntryModule", () => {
  it("mounts the view inside McpViewProvider with appkit-ui styles", () => {
    const root = makeTempDir("module");
    const cacheDir = join(root, "node_modules/.cache/appkit-mcp-views");
    const module = viewEntryModule(
      cacheDir,
      join(root, "mcp/views/pickup-zones.tsx"),
    );
    expect(module).toContain('import "@databricks/appkit-ui/styles.css";');
    expect(module).toContain(
      'import { McpViewProvider } from "@databricks/appkit-ui/react/beta/mcp";',
    );
    // relative import that survives Vite's resolution from the cache dir
    expect(module).toContain(
      'import View from "../../../mcp/views/pickup-zones.tsx";',
    );
    expect(module).toContain("<McpViewProvider>");
    expect(module).toContain("<View />");
    expect(module).toContain('document.getElementById("root")');
    // no non-null assertion on the root element
    expect(module).toContain("if (root)");
  });
});

describe("warnIfOversized", () => {
  const makeLogger = () => {
    const warnings: string[] = [];
    return { warnings, logger: { warn: (msg: string) => warnings.push(msg) } };
  };

  it("stays quiet under 1,000,000 bytes and for a missing file", () => {
    const { warnings, logger } = makeLogger();
    warnIfOversized(logger, join(makeTempDir("quiet"), "missing.html"));
    const root = makeTempDir("quiet");
    writeFileSync(join(root, "small.html"), "x");
    warnIfOversized(logger, join(root, "small.html"));
    expect(warnings).toEqual([]);
  });

  it("warns through the logger over 1,000,000 bytes", () => {
    const { warnings, logger } = makeLogger();
    const root = makeTempDir("big");
    // one byte over the plugin's warning threshold
    writeFileSync(join(root, "big.html"), Buffer.alloc(1_000_001));
    warnIfOversized(logger, join(root, "big.html"));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("big.html");
    expect(warnings[0]).toContain("1001 kB");
  });
});

describe("removeStaleViews", () => {
  it("deletes built views without a source and keeps the rest", () => {
    const app = makeTempDir("stale");
    mkdirSync(join(app, "dist/mcp/views"), { recursive: true });
    writeFileSync(join(app, "dist/mcp/views/kept.html"), "");
    writeFileSync(join(app, "dist/mcp/views/gone.html"), "");
    writeFileSync(join(app, "dist/mcp/views/notes.txt"), "");
    removeStaleViews(app, ["kept"]);
    expect(existsSync(join(app, "dist/mcp/views/kept.html"))).toBe(true);
    expect(existsSync(join(app, "dist/mcp/views/gone.html"))).toBe(false);
    expect(existsSync(join(app, "dist/mcp/views/notes.txt"))).toBe(true);
  });

  it("does nothing when nothing was built yet", () => {
    expect(() => removeStaleViews(makeTempDir("none"), [])).not.toThrow();
  });
});

describe("view builds", () => {
  it("disables watch from the app config for nested builds", async () => {
    const root = makeTempDir("watch");
    mkdirSync(join(root, "mcp/views"), { recursive: true });
    writeFileSync(join(root, "mcp/views/a.tsx"), "");
    mocks.loadConfigFromFile.mockResolvedValueOnce({
      config: { build: { watch: {} } },
    });
    mocks.build.mockReset().mockResolvedValue(undefined);
    const plugin = appKitMcpViewsPlugin();
    (plugin.configResolved as (config: ResolvedConfig) => void)({
      root,
      command: "build",
      plugins: [],
    } as unknown as ResolvedConfig);
    await (plugin.closeBundle as () => Promise<void>)();
    expect(mocks.build).toHaveBeenCalledOnce();
    expect(mocks.build.mock.calls[0][0].build.watch).toBeNull();
  });
});

describe("development rebuilds", () => {
  const makeServer = () => {
    const handlers: Record<string, (file: string) => void> = {};
    return {
      handlers,
      server: {
        watcher: {
          on: (event: string, handler: (file: string) => void) => {
            handlers[event] = handler;
          },
          add: vi.fn(),
        },
        config: { logger: { warn: vi.fn() } },
      } as unknown as ViteDevServer,
    };
  };

  it("rebuilds an edit made during the initial build", async () => {
    const root = makeTempDir("initial-edit");
    mkdirSync(join(root, "mcp/views"), { recursive: true });
    const view = join(root, "mcp/views/a.tsx");
    writeFileSync(view, "");
    let release: () => void = () => {};
    const firstBuild = new Promise<void>((resolve) => {
      release = resolve;
    });
    mocks.build
      .mockReset()
      .mockReturnValueOnce(firstBuild)
      .mockResolvedValue(undefined);
    const plugin = appKitMcpViewsPlugin();
    (plugin.configResolved as (config: ResolvedConfig) => void)({
      root,
      command: "serve",
      plugins: [],
    } as unknown as ResolvedConfig);
    const { handlers, server } = makeServer();
    (plugin.configureServer as (server: ViteDevServer) => void)(server);
    await vi.waitFor(() => expect(mocks.build).toHaveBeenCalledTimes(1));
    handlers.change(view);
    release();
    await vi.waitFor(() => expect(mocks.build).toHaveBeenCalledTimes(2));
  });

  it("builds views again when the same plugin instance serves a new dev server", async () => {
    const root = makeTempDir("reuse");
    mkdirSync(join(root, "mcp/views"), { recursive: true });
    writeFileSync(join(root, "mcp/views/a.tsx"), "");
    mocks.build.mockReset().mockResolvedValue(undefined);
    const plugin = appKitMcpViewsPlugin();
    const configResolved = plugin.configResolved as (
      config: ResolvedConfig,
    ) => void;
    const configureServer = plugin.configureServer as (
      server: ViteDevServer,
    ) => void;
    const closeBundle = plugin.closeBundle as () => void;
    const serve = () =>
      configResolved({
        root,
        command: "serve",
        plugins: [],
      } as unknown as ResolvedConfig);

    serve();
    configureServer(makeServer().server);
    await vi.waitFor(() => expect(mocks.build).toHaveBeenCalledTimes(1));
    closeBundle();

    serve();
    configureServer(makeServer().server);
    await vi.waitFor(() => expect(mocks.build).toHaveBeenCalledTimes(2));
  });

  it("continues after a view fails and retries it when its source changes", async () => {
    const root = makeTempDir("rebuild");
    mkdirSync(join(root, "mcp/views"), { recursive: true });
    for (const name of ["a", "b"])
      writeFileSync(join(root, `mcp/views/${name}.tsx`), "");
    mocks.build
      .mockReset()
      .mockRejectedValueOnce(new Error("broken view"))
      .mockResolvedValue(undefined);
    const warn = vi.fn();
    const plugin = appKitMcpViewsPlugin();
    const configResolved = plugin.configResolved as (
      config: ResolvedConfig,
    ) => void;
    const configureServer = plugin.configureServer as (
      server: ViteDevServer,
    ) => void;
    configResolved({
      root,
      command: "serve",
      plugins: [],
    } as unknown as ResolvedConfig);
    const { handlers, server } = makeServer();
    server.config.logger.warn = warn;
    configureServer(server);

    await vi.waitFor(() => expect(mocks.build).toHaveBeenCalledTimes(2));
    const names = () =>
      mocks.build.mock.calls.map(
        ([config]) => Object.keys(config.build.rollupOptions.input)[0],
      );
    expect(names()).toEqual(["a", "b"]);
    expect(warn).toHaveBeenCalledWith("[appkit-mcp-views] broken view");
    handlers.change(join(root, "mcp/views/a.tsx"));
    await vi.waitFor(() => expect(names()).toEqual(["a", "b", "a"]));
  });

  it("rebuilds after a failed initial build when an imported file changes", async () => {
    const root = makeTempDir("failed-import");
    mkdirSync(join(root, "mcp/views"), { recursive: true });
    const view = join(root, "mcp/views/a.tsx");
    const helper = join(root, "helper.ts");
    writeFileSync(view, "");
    writeFileSync(helper, "");
    mocks.build
      .mockReset()
      .mockImplementationOnce(async (config) => {
        const tracker = config.plugins.find(
          (plugin: { name?: string }) =>
            plugin.name === "appkit-mcp-views-nested",
        );
        tracker.load?.(helper);
        throw new Error("invalid helper");
      })
      .mockResolvedValue(undefined);
    const plugin = appKitMcpViewsPlugin();
    (plugin.configResolved as (config: ResolvedConfig) => void)({
      root,
      command: "serve",
      plugins: [],
    } as unknown as ResolvedConfig);
    const { handlers, server } = makeServer();
    (plugin.configureServer as (server: ViteDevServer) => void)(server);
    await vi.waitFor(() =>
      expect(server.config.logger.warn).toHaveBeenCalled(),
    );
    handlers.change(helper);
    await vi.waitFor(() => expect(mocks.build).toHaveBeenCalledTimes(2));
  });

  it("watches an outside import touched by a failed rebuild", async () => {
    const app = makeTempDir("outside-import");
    const root = join(app, "client");
    mkdirSync(join(root, "mcp/views"), { recursive: true });
    const view = join(root, "mcp/views/a.tsx");
    const helper = join(app, "helper.ts");
    writeFileSync(view, "");
    writeFileSync(helper, "");
    mocks.build
      .mockReset()
      .mockImplementationOnce(async (config) => {
        const publisher = config.plugins.find(
          (plugin: { name?: string }) =>
            plugin.name === "appkit-mcp-views-publish",
        );
        publisher.buildEnd.call({ getModuleIds: () => [view] });
      })
      .mockImplementationOnce(async (config) => {
        const tracker = config.plugins.find(
          (plugin: { name?: string }) =>
            plugin.name === "appkit-mcp-views-nested",
        );
        tracker.load?.(helper);
        throw new Error("invalid outside helper");
      })
      .mockResolvedValue(undefined);
    const plugin = appKitMcpViewsPlugin();
    (plugin.configResolved as (config: ResolvedConfig) => void)({
      root,
      command: "serve",
      plugins: [],
    } as unknown as ResolvedConfig);
    const { handlers, server } = makeServer();
    (plugin.configureServer as (server: ViteDevServer) => void)(server);
    await vi.waitFor(() => expect(mocks.build).toHaveBeenCalledTimes(1));
    handlers.change(view);
    await vi.waitFor(() =>
      expect(server.config.logger.warn).toHaveBeenCalled(),
    );
    expect(server.watcher.add).toHaveBeenCalledWith(
      expect.arrayContaining([helper]),
    );
    handlers.change(helper);
    await vi.waitFor(() => expect(mocks.build).toHaveBeenCalledTimes(3));
  });

  it("rebuilds a failed view when a file is added, and not a successful one", async () => {
    const root = makeTempDir("add");
    mkdirSync(join(root, "mcp/views"), { recursive: true });
    for (const name of ["a", "b"])
      writeFileSync(join(root, `mcp/views/${name}.tsx`), "");
    // "a" is built first and fails (e.g. a missing import); "b" succeeds, and
    // "a"'s later retry succeeds.
    mocks.build
      .mockReset()
      .mockRejectedValueOnce(new Error("missing import"))
      .mockResolvedValue(undefined);
    const warn = vi.fn();
    const plugin = appKitMcpViewsPlugin();
    const configResolved = plugin.configResolved as (
      config: ResolvedConfig,
    ) => void;
    const configureServer = plugin.configureServer as (
      server: ViteDevServer,
    ) => void;
    configResolved({
      root,
      command: "serve",
      plugins: [],
    } as unknown as ResolvedConfig);
    const { handlers, server } = makeServer();
    server.config.logger.warn = warn;
    configureServer(server);

    await vi.waitFor(() => expect(mocks.build).toHaveBeenCalledTimes(2));
    const names = () =>
      mocks.build.mock.calls.map(
        ([config]) => Object.keys(config.build.rollupOptions.input)[0],
      );
    expect(names()).toEqual(["a", "b"]);
    // Creating the missing import fires "add", not "change".
    handlers.add(join(root, "mcp/views/missing.tsx"));
    await vi.waitFor(() => expect(names()).toEqual(["a", "b", "a"]));
    // A view that built successfully is not rebuilt on "add".
    mocks.build.mockClear();
    handlers.add(join(root, "mcp/views/other.tsx"));
    expect(mocks.build).not.toHaveBeenCalled();
  });
});
