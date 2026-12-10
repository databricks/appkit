import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  listViews,
  removeStaleViews,
  viewEntryHtml,
  viewEntryModule,
  warnIfOversized,
} from "../vite-plugin";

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
      'import { McpViewProvider } from "@databricks/appkit-ui/react/beta";',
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
