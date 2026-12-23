import { describe, expect, test } from "vitest";
import { z } from "zod";

import { endpoint } from "../tools/endpoint";
import { tool } from "../tools/tool";

describe("endpoint()", () => {
  const definition = {
    description: "Weather for a city",
    schema: z.object({ city: z.string() }),
    runAs: "app" as const,
    annotations: { effect: "read" as const },
    view: "weather",
    execute: ({ city }: { city: string }) => ({ city, temp: 21 }),
  };

  test("is a tool() with the path added", () => {
    const served = endpoint({ ...definition, path: "/api/weather" });
    const plain = tool(definition);
    expect(served.path).toBe("/api/weather");
    expect(served).toMatchObject({
      type: plain.type,
      description: plain.description,
      parameters: plain.parameters,
      annotations: plain.annotations,
      runAs: plain.runAs,
      view: plain.view,
    });
    expect(served.runAs).toBe("app");
    expect(served.annotations).toEqual({ effect: "read" });
    expect(served.view).toBe("weather");
    expect(served.parameters).toMatchObject({
      type: "object",
      properties: { city: { type: "string" } },
    });
  });

  test("tool() has no path", () => {
    expect(tool(definition).path).toBeUndefined();
  });
});
