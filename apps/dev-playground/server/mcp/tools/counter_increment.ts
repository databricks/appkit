import { tool } from "@databricks/appkit/beta";
import { z } from "zod";

import { counterOutput, peekCounter, setCounter } from "./counter";

// Served by mcp() as "counter_increment" (the file name). visibility: "app"
// hides it from the model in MCP Apps hosts (it does not stop other MCP
// clients from calling it); the counter view's button calls it.
export default tool({
  description: "Adds one to the playground's shared counter.",
  schema: z.object({}),
  output: counterOutput,
  text: (result) => `The counter is now ${result.value}.`,
  view: "counter",
  visibility: "app",
  // write + idempotent: false — a repeated call adds again.
  annotations: { effect: "write", idempotent: false },
  execute: () => ({ value: setCounter(peekCounter() + 1) }),
});
