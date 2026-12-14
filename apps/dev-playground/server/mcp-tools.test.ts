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
  test("greets, optionally excited", async () => {
    expect(await greet.execute({ name: "Ada" })).toEqual({
      message: "Hello, Ada.",
    });
    expect(await greet.execute({ name: "Ada", excited: true })).toEqual({
      message: "Hello, Ada!",
    });
  });

  test("text is the message alone", async () => {
    expect(greet.text?.(await greet.execute({ name: "Ada" }))).toBe(
      "Hello, Ada.",
    );
  });

  test("declares the output shape, view and read effect", () => {
    expect(greetOutput.parse({ message: "Hello, Ada." })).toEqual({
      message: "Hello, Ada.",
    });
    expect(greet.view).toBe("greeting");
    expect(greet.annotations).toEqual({ effect: "read" });
    expect(greet.outputSchema).toBeDefined();
  });
});

describe("counter", () => {
  test("reads, increments and resets the shared value", async () => {
    setCounter(0);
    expect(await counter.execute({})).toEqual({ value: 0 });
    expect(await counterIncrement.execute({})).toEqual({ value: 1 });
    expect(await counterIncrement.execute({})).toEqual({ value: 2 });
    // A reset is idempotent: a second call lands in the same place.
    expect(await counterReset.execute({})).toEqual({ value: 0 });
    expect(await counterReset.execute({})).toEqual({ value: 0 });
    expect(peekCounter()).toBe(0);
  });

  test("text is readable", async () => {
    setCounter(3);
    expect(counterIncrement.text?.(await counterIncrement.execute({}))).toBe(
      "The counter is now 4.",
    );
  });

  test("the write tools are app-only, behind the counter view", () => {
    for (const entry of [counter, counterIncrement, counterReset]) {
      expect(entry.view).toBe("counter");
      expect(entry.outputSchema).toBeDefined();
      expect(counterOutput.parse({ value: 1 })).toEqual({ value: 1 });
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
  });

  test("string: a string from a tool with an output schema", async () => {
    // mcp() sends this string as an isError text (tools.ts: a string from a
    // tool with an output schema is an error message).
    expect(await fail.execute({ mode: "string" })).toBe(
      "fail tool: a string returned from a tool with an output schema.",
    );
  });

  test("invalid arguments come back as tool()'s error string", async () => {
    // Not a valid mode: tool()'s schema check returns a formatted string,
    // which mcp() sends as an isError text.
    const result = await fail.execute({ mode: "bogus" } as never);
    // The label is the generic "tool": a file-served tool() has no name set
    // (the file name only becomes the served tool name).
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
