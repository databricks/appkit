import { tool } from "@databricks/appkit/beta";
import { z } from "zod";

export const failOutput = z.object({
  mode: z.enum(["throw", "bad_output", "string"]),
});

// Deliberately exercises every error shape mcp() can return, so the error
// path is reviewable in the playground. Never call it from an agent.
export default tool({
  description:
    "Always fails, in the mode you pick: throw (execute() throws), " +
    "bad_output (the result does not match the output schema) or string " +
    "(a tool with an output schema returns a string).",
  schema: z.object({
    mode: z.enum(["throw", "bad_output", "string"]).describe("Which failure."),
  }),
  output: failOutput,
  // Reuses the counter view so its isError branch is visible.
  view: "counter",
  text: (result) => `Unexpectedly succeeded in mode ${result.mode}.`,
  annotations: { effect: "read" },
  execute: ({ mode }) => {
    if (mode === "throw") {
      // The details go to the log; the client gets a fixed "Tool "fail" failed."
      throw new Error("fail tool: the thrown message.");
    }
    if (mode === "string") {
      // A string from a tool with an output schema is sent as an isError text.
      return "fail tool: a string returned from a tool with an output schema.";
    }
    // bad_output: the value is not one of the declared modes, so the
    // output-schema check rejects it. The cast is the deliberate lie.
    return { mode: "mismatch" } as z.infer<typeof failOutput>;
  },
});
