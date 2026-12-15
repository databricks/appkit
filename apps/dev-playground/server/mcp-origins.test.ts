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
});
