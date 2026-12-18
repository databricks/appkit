import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

const program = `package main
import (
  "encoding/json"
  "os"
  "path/filepath"
  "text/template"
)
func main() {
  var data map[string]any
  if err := json.NewDecoder(os.Stdin).Decode(&data); err != nil { panic(err) }
  path := os.Args[1]
  tmpl := template.Must(template.New(filepath.Base(path)).ParseFiles(path))
  if err := tmpl.Execute(os.Stdout, data); err != nil { panic(err) }
}
`;

/** Render a file using the same Go template engine as apps init. */
export function renderGoTemplate(
  templatePath: string,
  data: Record<string, unknown>,
): string {
  const dir = mkdtempSync(join(tmpdir(), "appkit-go-template-"));
  try {
    const source = join(dir, "main.go");
    writeFileSync(source, program);
    return execFileSync("go", ["run", source, templatePath], {
      input: JSON.stringify(data),
      encoding: "utf8",
    });
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      throw new Error(`Go is required to render ${basename(templatePath)}`, {
        cause: error,
      });
    }
    throw error;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
