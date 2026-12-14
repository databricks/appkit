import { tool } from "@databricks/appkit/beta";
import { z } from "zod";

export const greetOutput = z.object({
  message: z.string().describe("The greeting."),
});

// Served by mcp() as "greet" (the file name). The offline example: no
// Databricks call, so schema/output/text/view are reviewable without a
// workspace.
export default tool({
  description:
    "Greets a person by name. Use it whenever the user asks to say hello.",
  schema: z.object({
    // Required and described.
    name: z.string().describe("Who to greet."),
    // Optional and described: hosts may call this with { name } only.
    excited: z
      .boolean()
      .optional()
      .describe("Add an exclamation mark. Defaults to false."),
  }),
  output: greetOutput,
  // A host without MCP Apps answers from this text alone.
  text: (result) => result.message,
  view: "greeting",
  annotations: { effect: "read" },
  execute: ({ name, excited }) => ({
    message: excited ? `Hello, ${name}!` : `Hello, ${name}.`,
  }),
});
