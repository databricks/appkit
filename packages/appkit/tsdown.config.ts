import { defineConfig } from "tsdown";

import { preserveBetaDeprecations } from "../../tools/preserve-beta-deprecations.ts";

export default defineConfig([
  {
    publint: true,
    attw: {
      profile: "esm-only",
      level: "error",
    },
    name: "@databricks/appkit",
    onSuccess: ({ outDir }) =>
      preserveBetaDeprecations(import.meta.url, outDir, "beta"),
    entry: [
      "src/index.ts",
      "src/beta.ts",
      "src/testing/index.ts",
      "src/tsdown/index.ts",
      "src/type-generator/index.ts",
      "src/database/tooling/index.ts",
    ],
    outDir: "dist",
    hash: false,
    format: "esm",
    platform: "node",
    minify: false,
    dts: {
      resolver: "oxc",
    },
    sourcemap: false,
    clean: false,
    unbundle: true,
    outExtensions: () => ({
      js: ".js",
    }),
    noExternal: ["shared"],
    external: (id) => {
      // Bundle "shared" workspace package and @/ path aliases
      if (id === "shared" || id.startsWith("shared/")) return false;
      if (id.startsWith("@/")) return false;
      return /^[^./]/.test(id) || id.includes("/node_modules/");
    },
    tsconfig: "./tsconfig.json",
    copy: [
      {
        from: "src/plugins/server/remote-tunnel/*.html",
        to: "dist/plugins/server/remote-tunnel",
        flatten: true,
      },
    ],
  },
]);
