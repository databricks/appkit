import { expect, test, vi } from "vitest";

import { renderGoTemplate } from "./go-template";

test("reports when Go is not installed", () => {
  vi.stubEnv("PATH", "");
  try {
    expect(() => renderGoTemplate("template.ts", {})).toThrow(
      "Go is required to render template.ts",
    );
  } finally {
    vi.unstubAllEnvs();
  }
});
