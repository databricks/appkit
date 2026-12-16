import { tool } from "@databricks/appkit/beta";
import { z } from "zod";

export const counterOutput = z.object({
  value: z.number().int().describe("The current counter value."),
});

// shortcut: module state, per-process and lost on restart; back it with
// Lakebase when the counter must survive a restart or scale out.
let value = 0;

export function peekCounter(): number {
  return value;
}

export function setCounter(next: number): number {
  value = next;
  return value;
}

// The model's entry point: read the counter. The write tools
// (counter_increment, counter_reset) are visibility: "app", so hosts offer
// them to the counter view, not the model; all three share this view.
// visibility is not access control: any MCP client can still call them.
export default tool({
  description: "Reads the playground's shared counter.",
  schema: z.object({}),
  output: counterOutput,
  text: (result) => `The counter is at ${result.value}.`,
  view: "counter",
  annotations: { effect: "read" },
  execute: () => ({ value }),
});
