import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createServer, mergeConfig, type Plugin, transformWithOxc } from "vite";
import { describe, expect, it } from "vitest";

import { mergeConfigDedup } from "../../../utils/vite-config-merge";
import { reactSourceLocPlugin } from "../react-source-loc-vite-plugin";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const clientRoot = path.join(testDir, "client");
const projectRoot = testDir;
const moduleId = path.join(clientRoot, "src", "Example.tsx");

interface TestableHooks {
  transform?: {
    handler: (
      code: string,
      id: string,
    ) =>
      | { code: string }
      | string
      | null
      | undefined
      | Promise<{ code: string } | string | null | undefined>;
  };
}

async function transformSource(
  code: string,
  root: string = clientRoot,
  id: string = moduleId,
  rootForPaths: string = projectRoot,
): Promise<string> {
  const { transform } = reactSourceLocPlugin({
    projectRoot: rootForPaths,
  }) as unknown as TestableHooks;

  const result = await transform?.handler(code, id);
  if (!result) return code;
  return typeof result === "string" ? result : result.code;
}

describe("reactSourceLocPlugin", () => {
  it("injects data-source on native opening and self-closing tags", async () => {
    const code = `export function App() {
  return (
    <motion.div>
      <div className="a">
        <span />
      </div>
    </motion.div>
  );
}
`;
    const output = await transformSource(code);
    expect(output).toContain('data-source="client/src/Example.tsx:');
    expect(output).toMatch(/<motion\.div>/);
    expect(output).toMatch(/<div data-source="[^"]+" className="a">/);
    expect(output).toMatch(/<span data-source="[^"]+" \/>/);
    expect(output).not.toContain("motion.div data-source");
  });

  it("skips components, fragments, namespaced tags, and existing data-source", async () => {
    const code = `export function App() {
  return (
  <>
    <Foo />
    <Foo.Bar />
    <svg:circle />
    <motion.div data-source="manual" />
  </>
  );
}
`;
    const output = await transformSource(code);
    expect(output).not.toMatch(/<Foo data-source=/);
    expect(output).not.toMatch(/<Foo\.Bar data-source=/);
    expect(output).not.toMatch(/<svg:circle data-source=/);
    expect(output).toContain('<motion.div data-source="manual"');
    expect(output).not.toMatch(/data-source="[^"]+" data-source=/);
  });

  it("resolves paths from app root when vite root is the app root", async () => {
    const appRoot = path.join(testDir, "flat-app");
    const flatModuleId = path.join(appRoot, "src", "Page.tsx");
    const code = `export const Page = () => <div className="x" />;`;

    const output = await transformSource(code, appRoot, flatModuleId, appRoot);

    expect(output).toMatch(/<div data-source="src\/Page\.tsx:/);
    expect(output).not.toMatch(/data-source="[^"]*\.\./);
  });

  it("tags served elements when an app plugin in the pre group compiles JSX first", async () => {
    const appRoot = await fs.realpath(
      await fs.mkdtemp(path.join(os.tmpdir(), "appkit-source-loc-")),
    );
    const appClientRoot = path.join(appRoot, "client");
    await fs.mkdir(path.join(appClientRoot, "src"), { recursive: true });
    await fs.writeFile(
      path.join(appClientRoot, "src", "App.tsx"),
      `export function App() {
  return (
    <main>
      <h1>Hello</h1>
    </main>
  );
}
`,
    );

    const reactCompilerStandIn: Plugin = {
      name: "jsx-compiling-pre-plugin",
      enforce: "pre",
      async transform(code, id) {
        if (!id.endsWith(".tsx")) return;
        const result = await transformWithOxc(code, id, {
          jsx: { runtime: "classic", pragma: "h" },
        });
        return { code: result.code };
      },
    };
    const appViteConfig = { plugins: [reactCompilerStandIn] };
    const coreConfig = {
      configFile: false,
      root: appClientRoot,
      server: { middlewareMode: true, hmr: false },
      plugins: [reactSourceLocPlugin({ projectRoot: appRoot })],
      appType: "custom",
    };
    const server = await createServer(
      mergeConfigDedup(appViteConfig, coreConfig, mergeConfig),
    );

    try {
      const result = await server.transformRequest("/src/App.tsx");
      expect(result?.code).not.toContain("<main");
      expect(result?.code).toContain('"data-source": "client/src/App.tsx:3:4"');
      expect(result?.code).toContain('"data-source": "client/src/App.tsx:4:6"');
    } finally {
      await server.close();
      await fs.rm(appRoot, { recursive: true, force: true });
    }
  });
});
