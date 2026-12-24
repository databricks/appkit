import { describe, expect, it } from "vitest";

import { workspaceMcp } from "..";

describe("workspaceMcp", () => {
  it("rejects service IDs that could change the Gateway request path", () => {
    const { plugin, config } = workspaceMcp({
      services: { github: "system.ai.github?other=service" },
    });

    expect(() => new plugin(config).exports()).toThrow(
      "Invalid Unity Catalog MCP service ID",
    );
  });

  it("requires a caller scope for discovery and execution", async () => {
    const { plugin, config } = workspaceMcp({
      services: { github: "system.ai.github" },
    });
    const github = new plugin(config).exports().service("github");

    await expect(github.listTools()).rejects.toThrow("signed-in viewer");
    await expect(github.callTool("list_releases", {})).rejects.toThrow(
      "signed-in viewer",
    );
  });
});
