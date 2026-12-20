import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// The declaration bundler flattens exports and drops JSDoc on specifiers.
export function preserveBetaDeprecations(
  configUrl: string,
  outDir: string,
  entry: string,
) {
  const source = readFileSync(new URL(`./src/${entry}.ts`, configUrl), "utf8");
  const comments = new Map<string, string>();
  for (const [, comment, name] of source.matchAll(
    /(\/\*\* @deprecated Import from "[^"]+" instead\. \*\/)\s*(?:type )?(\w+),/g,
  )) {
    comments.set(name, comment);
  }

  const path = join(outDir, `${entry}.d.ts`);
  const declaration = readFileSync(path, "utf8");
  const exports = declaration.match(/export \{ ([^{}]*) \};\s*$/);
  if (!exports || !comments.size)
    throw new Error(`Cannot preserve beta deprecations in ${path}`);
  const specifiers = exports[1].split(", ").map((specifier) => {
    // A renamed export ends with `as PublicName`.
    const name = specifier.slice(specifier.lastIndexOf(" ") + 1);
    const comment = comments.get(name);
    if (!comment) return `  ${specifier},`;
    comments.delete(name);
    return `  ${comment}\n  ${specifier},`;
  });
  if (comments.size)
    throw new Error(
      `Missing beta exports in ${path}: ${[...comments.keys()].join(", ")}`,
    );
  writeFileSync(
    path,
    declaration.replace(exports[0], `export {\n${specifiers.join("\n")}\n};\n`),
  );
}
