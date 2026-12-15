import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { mcpAllowedOrigins } from "./mcp-origins";

describe("playground MCP allowed origins", () => {
  it("defaults to no extra origins", () => {
    expect(mcpAllowedOrigins("development", undefined)).toBeUndefined();
    expect(mcpAllowedOrigins("development", " ,  , ")).toBeUndefined();
  });

  it("trims and filters the development origin list", () => {
    expect(
      mcpAllowedOrigins(
        "development",
        " http://localhost:8080, , https://example.com ",
      ),
    ).toEqual(["http://localhost:8080", "https://example.com"]);
  });

  it("does not allow development origins in production", () => {
    expect(
      mcpAllowedOrigins("production", "http://localhost:8080"),
    ).toBeUndefined();
    expect(
      mcpAllowedOrigins(undefined, "http://localhost:8080"),
    ).toBeUndefined();
  });

  it("reaches the playground through the root pnpm dev (Turbo's strict env mode)", () => {
    const turbo = JSON.parse(
      readFileSync(new URL("../../../turbo.json", import.meta.url), "utf8"),
    );
    expect(turbo.tasks.dev.passThroughEnv).toContain("MCP_ALLOWED_ORIGINS");
  });
});
