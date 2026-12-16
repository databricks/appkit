import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, test } from "vitest";

import counter, {
  counterOutput,
  peekCounter,
  setCounter,
} from "./mcp/tools/counter";
import counterIncrement from "./mcp/tools/counter_increment";
import counterReset from "./mcp/tools/counter_reset";
import fail, { failOutput } from "./mcp/tools/fail";
import greet, { greetOutput } from "./mcp/tools/greet";

describe("greet", () => {
  test.each([
    [{ name: "Ada" }, "Hello, Ada."],
    [{ name: "Ada", excited: true }, "Hello, Ada!"],
  ])(
    "%o: the result parses as output and reads as text",
    async (args, message) => {
      const result = await greet.execute(args);
      expect(greetOutput.parse(result)).toEqual({ message });
      expect(greet.text?.(greetOutput.parse(result))).toBe(message);
    },
  );

  test("declares the output shape, view and read effect", () => {
    expect(greet.view).toBe("greeting");
    expect(greet.annotations).toEqual({ effect: "read" });
    expect(greet.outputSchema).toBeDefined();
  });
});

describe("counter", () => {
  test("reads, increments and resets the shared value", async () => {
    setCounter(0);
    // Each step: [tool, the value it returns, its text].
    const steps = [
      [counter, 0, "The counter is at 0."],
      [counterIncrement, 1, "The counter is now 1."],
      [counterIncrement, 2, "The counter is now 2."],
      // A reset is idempotent: a second call lands in the same place.
      [counterReset, 0, "The counter is now 0."],
      [counterReset, 0, "The counter is now 0."],
    ] as const;
    for (const [entry, value, text] of steps) {
      const result = counterOutput.parse(await entry.execute({}));
      expect(result).toEqual({ value });
      expect(entry.text?.(result)).toBe(text);
    }
    expect(peekCounter()).toBe(0);
  });

  test("the write tools are app-only, behind the counter view", () => {
    for (const entry of [counter, counterIncrement, counterReset]) {
      expect(entry.view).toBe("counter");
      expect(entry.outputSchema).toBeDefined();
    }
    expect(counter.visibility).toBeUndefined();
    expect(counterIncrement.visibility).toBe("app");
    expect(counterReset.visibility).toBe("app");
    expect(counterIncrement.annotations).toEqual({
      effect: "write",
      idempotent: false,
    });
    expect(counterReset.annotations).toEqual({
      effect: "destructive",
      idempotent: true,
    });
  });
});

describe("fail", () => {
  test("throw: execute() throws; mcp() logs it and sends a fixed error", async () => {
    await expect(fail.execute({ mode: "throw" })).rejects.toThrow(
      /the thrown message/,
    );
  });

  test("bad_output: the result fails the declared output schema", async () => {
    const result = await fail.execute({ mode: "bad_output" });
    // mcp() checks this against failOutput and answers isError.
    expect(failOutput.safeParse(result).success).toBe(false);
    // text only runs on a valid result, which fail never returns.
    expect(fail.text?.({ mode: "throw" })).toBe(
      "Unexpectedly succeeded in mode throw.",
    );
  });

  test("string: a string from a tool with an output schema", async () => {
    // mcp() sends this string as an isError text (tools.ts: a string from a
    // tool with an output schema is an error message).
    expect(await fail.execute({ mode: "string" })).toBe(
      "fail tool: a string returned from a tool with an output schema.",
    );
  });

  test("invalid arguments: execute() returns tool()'s error string", async () => {
    // Over MCP the server rejects these against the input schema before
    // execute() runs ("Input validation error: ..."); tool() checks again
    // for callers of execute() itself, labelled "tool" (it has no name).
    const result = await fail.execute({ mode: "bogus" } as never);
    expect(result).toContain("Invalid arguments for tool");
    expect(result).toContain("mode");
  });
});

describe("views", () => {
  test.each([
    ["greet", "greeting"],
    ["counter", "counter"],
    ["counter_increment", "counter"],
    ["counter_reset", "counter"],
    ["fail", "counter"],
  ])("%s's declared view exists", (tool, view) => {
    const file = fileURLToPath(
      new URL(`../client/mcp/views/${view}.tsx`, import.meta.url),
    );
    expect(existsSync(file), `${tool} declares view "${view}"`).toBe(true);
  });
});
