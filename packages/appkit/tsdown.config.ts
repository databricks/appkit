import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { defineConfig } from "tsdown";

// `outDir` is tsdown's resolved (absolute) output dir, so `--out-dir` is honoured.
function preserveBetaDeprecations({ outDir }: { outDir: string }) {
  const source = readFileSync(
    new URL("./src/beta.ts", import.meta.url),
    "utf8",
  );
  const names = [
    ...source.matchAll(
      /\/\*\* @deprecated Import from "@databricks\/appkit" instead\. \*\/\s*(?:type )?(\w+),/g,
    ),
  ].map((match) => match[1]);
  const path = join(outDir, "beta.d.ts");
  const declaration = readFileSync(path, "utf8");
  const exports = declaration.match(/export \{ ([^{}]*) \};\s*$/);
  if (!exports || names.length === 0)
    throw new Error("Cannot preserve beta deprecations");
  const remaining = new Set(names);
  const specifiers = exports[1].split(", ").map((specifier) => {
    const name = specifier.replace(/^type /, "");
    if (!remaining.delete(name)) return `  ${specifier},`;
    return `  /** @deprecated Import from "@databricks/appkit" instead. */\n  ${specifier},`;
  });
  if (remaining.size)
    throw new Error(`Missing beta exports: ${[...remaining].join(", ")}`);
  // The declaration bundler flattens exports and drops JSDoc on specifiers.
  writeFileSync(
    path,
    declaration.replace(exports[0], `export {\n${specifiers.join("\n")}\n};\n`),
  );
}

export default defineConfig([
  {
    publint: true,
    attw: {
      profile: "esm-only",
      level: "error",
    },
    name: "@databricks/appkit",
    onSuccess: preserveBetaDeprecations,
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
