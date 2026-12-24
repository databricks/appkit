import { defineConfig } from "tsdown";

import { preserveBetaDeprecations } from "../../tools/preserve-beta-deprecations.ts";

export default defineConfig([
  {
    publint: true,
    attw: {
      profile: "esm-only",
      level: "error",
      excludeEntrypoints: ["./styles.css"],
    },
    name: "@databricks/appkit-ui",
    onSuccess: ({ outDir }) => {
      preserveBetaDeprecations(import.meta.url, outDir, "js/beta");
      preserveBetaDeprecations(import.meta.url, outDir, "react/beta");
    },
    entry: [
      "src/js/index.ts",
      "src/js/beta.ts",
      "src/react/index.ts",
      "src/react/beta.ts",
      "src/react/beta/mcp.ts",
    ],
    outDir: "dist",
    platform: "browser",
    minify: false,
    dts: {
      resolver: "oxc",
    },
    copy: [
      {
        from: "src/react/styles/globals.css",
        to: "dist",
        rename: "styles.css",
      },
    ],
    clean: false,
    hash: false,
    unbundle: true,
    format: "esm",
    noExternal: ["shared"],
    external: (id) => {
      // Bundle "shared" workspace package and @/ path aliases
      if (id === "shared" || id.startsWith("shared/")) return false;
      if (id.startsWith("@/")) return false;
      return /^[^./]/.test(id) || id.includes("/node_modules/");
    },
    tsconfig: "./tsconfig.json",
    exports: {
      devExports: "development",
      customExports(pkg, context) {
        const dist = "./dist/styles.css";
        const development = "./src/react/styles/globals.css";

        pkg["./styles.css"] = context.isPublish
          ? dist
          : {
              development,
              default: dist,
            };

        return pkg;
      },
    },
  },
]);
