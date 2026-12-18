import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

import {
  collectDependencyClosure,
  findInstalledPackage,
  planBundledPatches,
  readPatchedDependencies,
} from "./bundle-patched-deps";

const __dirname = path.dirname(new URL(import.meta.url).pathname);
const { values } = parseArgs({
  options: {
    prerelease: { type: "string" },
  },
});
const prerelease = values.prerelease;

// Read CLI dependencies from shared package
const sharedPkgPath = path.join(__dirname, "../packages/shared/package.json");
const sharedPkg = JSON.parse(fs.readFileSync(sharedPkgPath, "utf-8"));
const CLI_DEPENDENCIES = sharedPkg.dependencies;

fs.mkdirSync("tmp", { recursive: true });

const pkg = JSON.parse(fs.readFileSync("package.json", "utf-8"));

// Packages that are workspace-local but published separately — replace workspace:* with real version.
// "shared" is intentionally excluded: it is bundled directly into appkit/appkit-ui via noExternal.
const WORKSPACE_PACKAGE_REPLACEMENTS = ["@databricks/lakebase"];

// Snapshot the package's own dependency names before they are rewritten below:
// they (plus the CLI dependencies from shared) are where the search for
// pnpm-patched packages to bundle starts. Workspace packages are published as
// their own tarballs, so their dependency trees are not walked here.
const ownDependencyNames = Object.keys(pkg.dependencies ?? {}).filter(
  (name) => name !== "shared" && !WORKSPACE_PACKAGE_REPLACEMENTS.includes(name),
);

if (prerelease) {
  pkg.version = `${pkg.version}-pr.${prerelease}`;
}

delete pkg.dependencies.shared;

for (const depName of WORKSPACE_PACKAGE_REPLACEMENTS) {
  if (pkg.dependencies?.[depName] === "workspace:*") {
    const pkgDirName = depName.split("/").pop() ?? depName;
    const depPkgPath = path.join(
      __dirname,
      `../packages/${pkgDirName}/package.json`,
    );
    const depPkg = JSON.parse(fs.readFileSync(depPkgPath, "utf-8"));
    pkg.dependencies[depName] = `${depPkg.version}`;
  }
}

pkg.exports = pkg.publishConfig.exports;
delete pkg.publishConfig.exports;

const sharedBin = path.join(__dirname, "../packages/shared/bin/appkit.js");
const sharedPostinstall = path.join(
  __dirname,
  "../packages/shared/scripts/postinstall.js",
);

// Add appkit bin and postinstall
if (fs.existsSync(sharedBin)) {
  pkg.bin = pkg.bin || {};
  pkg.bin.appkit = "./bin/appkit.js";
}
if (fs.existsSync(sharedPostinstall)) {
  pkg.scripts = pkg.scripts || {};
  pkg.scripts.postinstall = "node scripts/postinstall.js";
}

// Add CLI dependencies from shared package (required for bin commands to work)
pkg.dependencies = pkg.dependencies || {};
Object.assign(pkg.dependencies, CLI_DEPENDENCIES);

// Ship every pnpm-patched dependency this package uses inside the tarball via
// `bundledDependencies` (see tools/bundle-patched-deps.ts for why and how).
const sharedDir = path.dirname(sharedPkgPath);
const plan = planBundledPatches({
  patches: readPatchedDependencies(path.join(__dirname, "..")),
  closure: collectDependencyClosure([
    { fromDir: process.cwd(), names: ownDependencyNames },
    { fromDir: sharedDir, names: Object.keys(CLI_DEPENDENCIES ?? {}) },
  ]),
  declared: pkg.dependencies,
  resolveDeclaredVersion: (name) =>
    findInstalledPackage(process.cwd(), name)?.version ??
    findInstalledPackage(sharedDir, name)?.version,
});
Object.assign(pkg.dependencies, plan.addDependencies);
for (const patched of plan.bundle) {
  // `dereference` copies the real files, not pnpm's store symlink.
  const dest = path.join("tmp/node_modules", patched.name);
  fs.rmSync(dest, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.cpSync(patched.dir, dest, { recursive: true, dereference: true });
}
if (plan.bundle.length > 0) {
  pkg.bundledDependencies = plan.bundle.map((p) => p.name);
}

fs.writeFileSync("tmp/package.json", JSON.stringify(pkg, null, 2));

fs.cpSync("dist", "tmp/dist", { recursive: true });

if (fs.existsSync("bin")) {
  fs.cpSync("bin", "tmp/bin", { recursive: true });
}

// Copy shipped skills (slash commands for AI assistants)
if (fs.existsSync("skills")) {
  fs.cpSync("skills", "tmp/skills", { recursive: true });
}

// Copy bin and scripts from shared package
if (fs.existsSync(sharedBin)) {
  fs.mkdirSync("tmp/bin", { recursive: true });
  fs.copyFileSync(sharedBin, "tmp/bin/appkit.js");

  // Copy CLI code from shared/dist/cli to tmp/dist/cli
  const sharedCliDist = path.join(__dirname, "../packages/shared/dist/cli");
  if (fs.existsSync(sharedCliDist)) {
    const tmpCliDist = "tmp/dist/cli";
    fs.mkdirSync(tmpCliDist, { recursive: true });
    fs.cpSync(sharedCliDist, tmpCliDist, { recursive: true });
  }

  // The CLI imports leaf modules that live outside dist/cli (e.g.
  // `naming.ts`, referenced by the `plugin promote` command). Copy them to
  // tmp/dist so the CLI's relative imports resolve in the published tarball.
  const sharedNaming = path.join(
    __dirname,
    "../packages/shared/dist/naming.js",
  );
  if (fs.existsSync(sharedNaming)) {
    fs.copyFileSync(sharedNaming, "tmp/dist/naming.js");
  }

  // The doctor command reaches the SDK through the shared workspace-client
  // facade, whose modules live outside dist/cli. Copy them so the CLI's
  // relative imports (../../../workspace-client/*) resolve in the published
  // tarball — appkit's own dist/workspace-client is only a re-export shim.
  const sharedWorkspaceClient = path.join(
    __dirname,
    "../packages/shared/dist/workspace-client",
  );
  if (fs.existsSync(sharedWorkspaceClient)) {
    fs.cpSync(sharedWorkspaceClient, "tmp/dist/workspace-client", {
      recursive: true,
    });
  }

  // Shared CLI modules import migration history outside dist/cli. Both SDK
  // tarballs need that implementation rather than appkit's re-export shim.
  const sharedMigrationHistory = path.join(
    __dirname,
    "../packages/shared/dist/database/migration-history.js",
  );
  fs.mkdirSync("tmp/dist/database", { recursive: true });
  fs.copyFileSync(
    sharedMigrationHistory,
    "tmp/dist/database/migration-history.js",
  );

  // Copy JSON schemas so CLI (e.g. plugin validate/sync) can load them at runtime.
  // Place in both dist/schemas and dist/cli/schemas so resolution works whether
  // the running module's __dirname is under dist/ or dist/cli/ (e.g. after bundling).
  const sharedDistSchemas = path.join(
    __dirname,
    "../packages/shared/dist/schemas",
  );
  const sharedSrcSchemas = path.join(
    __dirname,
    "../packages/shared/src/schemas",
  );
  const sharedSchemas = fs.existsSync(sharedDistSchemas)
    ? sharedDistSchemas
    : sharedSrcSchemas;
  if (fs.existsSync(sharedSchemas)) {
    const dest = "tmp/dist/schemas";
    fs.mkdirSync(dest, { recursive: true });
    fs.cpSync(sharedSchemas, dest, { recursive: true });
  }
}
if (fs.existsSync(sharedPostinstall)) {
  fs.mkdirSync("tmp/scripts", { recursive: true });
  fs.copyFileSync(sharedPostinstall, "tmp/scripts/postinstall.js");
}

// Copy documentation from docs/build into tmp/docs/
const docsBuildPath = path.join(__dirname, "../docs/build");

function copyMdFilesRecursive(src: string, dest: string) {
  for (const entry of fs.readdirSync(src)) {
    const srcPath = path.join(src, entry);
    const destPath = path.join(dest, entry);
    if (fs.statSync(srcPath).isDirectory()) {
      copyMdFilesRecursive(srcPath, destPath);
    } else if (entry.endsWith(".md")) {
      fs.mkdirSync(dest, { recursive: true });
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

// Flatten docs/build/docs/ .md files into tmp/docs/, plus top-level .md files
fs.mkdirSync("tmp/docs", { recursive: true });

const itemsToCopy = fs.readdirSync(docsBuildPath);
for (const item of itemsToCopy) {
  const sourcePath = path.join(docsBuildPath, item);
  const stat = fs.statSync(sourcePath);

  if (item === "docs" && stat.isDirectory()) {
    copyMdFilesRecursive(sourcePath, "tmp/docs");
  } else if (item.endsWith(".md")) {
    fs.copyFileSync(sourcePath, path.join("tmp", item));
  }
}

// Replace Docusaurus URL paths with local relative paths in markdown links.
function replaceDocPaths(content: string): string {
  // Matches /appkit/docs/ or /appkit/docs.md after "(" (markdown link position),
  // captures the "docs/" or "docs.md" portion and rewrites to "./$1".
  return content.replace(/(?<=\()\/appkit\/(docs(?:\/|\.md))/g, "./$1");
}

function processDocFile(filePath: string) {
  fs.writeFileSync(
    filePath,
    replaceDocPaths(fs.readFileSync(filePath, "utf-8")),
  );
}

function processDocsLinks(dir: string) {
  for (const entry of fs.readdirSync(dir)) {
    const fullPath = path.join(dir, entry);
    if (fs.statSync(fullPath).isDirectory()) {
      processDocsLinks(fullPath);
    } else if (entry.endsWith(".md")) {
      processDocFile(fullPath);
    }
  }
}

// Process links in all copied .md files
processDocsLinks("tmp/docs");
for (const entry of fs.readdirSync("tmp")) {
  if (entry.endsWith(".md")) {
    processDocFile(path.join("tmp", entry));
  }
}

// Process llms.txt
const llmsSourcePath = path.join(docsBuildPath, "llms.txt");
let llmsContent = replaceDocPaths(fs.readFileSync(llmsSourcePath, "utf-8"));

// Prepend AI agent guidance for navigating documentation
const skillLinks = fs.existsSync("skills")
  ? fs
      .readdirSync("skills")
      .sort()
      .filter((name) => fs.existsSync(path.join("skills", name, "SKILL.md")))
      .map((name) => `- [${name}](./skills/${name}/SKILL.md)`)
      .join("\n")
  : null;
const agentGuidance = `## For AI Agents/Assistants
${skillLinks ? "\nBundled coding skills\n\n" + skillLinks + "\n" : ""}

The section names and doc paths below can be passed as the \`<query>\` argument:

\`\`\`bash
npx @databricks/appkit docs <query>
\`\`\`

- View documentation index: \`npx @databricks/appkit docs\`
- Look up components, hooks and functions by name: \`npx @databricks/appkit docs BarChart DataTable Select useAnalyticsQuery sql\`
- View a section: \`npx @databricks/appkit docs "appkit-ui API reference"\`
- Full index (all API entries): \`npx @databricks/appkit docs --full\`
- View specific doc: \`npx @databricks/appkit docs ./docs/plugins/analytics.md\`

---

`;

llmsContent = agentGuidance + llmsContent;
fs.writeFileSync("tmp/llms.txt", llmsContent);
// Copy llms.txt as CLAUDE.md (npm pack doesn't support symlinks)
fs.copyFileSync("tmp/llms.txt", "tmp/CLAUDE.md");

fs.copyFileSync(path.join(__dirname, "../README.md"), "tmp/README.md");
fs.copyFileSync(path.join(__dirname, "../LICENSE"), "tmp/LICENSE");
fs.copyFileSync(path.join(__dirname, "../DCO"), "tmp/DCO");
fs.copyFileSync(path.join(__dirname, "../NOTICE.md"), "tmp/NOTICE.md");
