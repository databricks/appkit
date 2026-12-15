import path from "node:path";

import react from "@vitejs/plugin-react";
import tsconfigPaths from "vite-tsconfig-paths";
import { defineConfig } from "vitest/config";

// Some suites import large module graphs inside tests and hooks (lazy
// `await import`), so under CPU load with coverage the 5s/10s defaults time
// out on module transforms rather than on the code under test.
const slowImportTimeouts = { testTimeout: 30_000, hookTimeout: 30_000 };

// vitest 4 `restoreAllMocks` no longer clears `vi.fn()` call history; clear it
// before every test. Inline projects do not inherit root `test` options.
const clearMocks = { clearMocks: true };

export default defineConfig({
  test: {
    globals: true,
    coverage: {
      provider: "istanbul",
      reporter: ["text", "json", "html"],
      exclude: [
        "**/node_modules/**",
        "**/dist/**",
        "**/apps/**",
        "**/*.config.*",
        "**/*.test.*",
        "**/tests/**",
        "**/template/**",
        "**/docs/**",
      ],
    },
    projects: [
      {
        plugins: [tsconfigPaths()],
        test: {
          ...clearMocks,
          name: "playground",
          root: "./apps/dev-playground",
          environment: "node",
          ...slowImportTimeouts,
          // Playwright owns tests/*.spec.ts; these are isolated server unit tests.
          include: ["server/**/*.test.ts"],
        },
      },
      {
        test: {
          ...clearMocks,
          name: "tools",
          root: "./tools",
          environment: "node",
          include: ["*.test.ts"],
        },
      },
      {
        plugins: [react()],
        resolve: {
          alias: {
            "@": path.resolve(__dirname, "./packages/appkit-ui/src"),
          },
        },
        test: {
          ...clearMocks,
          name: "appkit-ui",
          root: "./packages/appkit-ui",
          environment: "jsdom",
        },
      },
      {
        plugins: [tsconfigPaths()],
        // The "@/" alias also covers agent-discovery fixture files copied
        // into tmpdirs: tsconfigPaths only maps files inside the tsconfig
        // include, but vitest 4's module runner no longer resolves symlinked
        // fixtures to their real path.
        resolve: {
          alias: {
            "@": path.resolve(__dirname, "./packages/appkit/src"),
          },
        },
        test: {
          ...clearMocks,
          name: "appkit",
          root: "./packages/appkit",
          environment: "node",
          ...slowImportTimeouts,
        },
      },
      {
        plugins: [tsconfigPaths()],
        test: {
          ...clearMocks,
          name: "lakebase",
          root: "./packages/lakebase",
          environment: "node",
        },
      },
      {
        plugins: [tsconfigPaths()],
        test: {
          ...clearMocks,
          name: "shared",
          root: "./packages/shared",
          environment: "node",
        },
      },
      {
        plugins: [
          // Each file's `@/` comes from its own tsconfig: the playground
          // client's for client components, appkit-ui's for its sources.
          tsconfigPaths({
            root: __dirname,
            projects: [
              "apps/dev-playground/tsconfig.json",
              "apps/dev-playground/client/tsconfig.app.json",
              "packages/appkit-ui/tsconfig.json",
            ],
          }),
        ],
        test: {
          ...clearMocks,
          name: "dev-playground",
          root: "./apps/dev-playground",
          environment: "node",
          ...slowImportTimeouts,
          // tests/ holds Playwright specs. Vitest's default `**/*.spec.ts`
          // glob would collect them and they fail on import with "Playwright
          // Test did not expect test.describe() to be called here". They run
          // via `pnpm test:integration`.
          exclude: ["**/node_modules/**", "**/dist/**", "tests/**"],
        },
        // The client's own node_modules does not link the workspace UI
        // package, so client component tests import it from source: CI runs
        // unit tests without building packages. React is pinned to the copy
        // appkit-ui resolves: the client ships its own npm react, and two
        // instances break hooks.
        resolve: {
          alias: {
            react: path.resolve(
              __dirname,
              "./packages/appkit-ui/node_modules/react",
            ),
            "react-dom": path.resolve(
              __dirname,
              "./packages/appkit-ui/node_modules/react-dom",
            ),
            "@databricks/appkit-ui": path.resolve(
              __dirname,
              "./packages/appkit-ui/src",
            ),
          },
        },
      },
    ],
  },
});
