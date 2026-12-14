import { tool } from "@databricks/appkit/beta";
import { z } from "zod";

import { counterOutput, setCounter } from "./counter";

// Served by mcp() as "counter_reset" (the file name). The second app-only
// tool behind the counter view, so two tools share one view.
export default tool({
  description: "Resets the playground's shared counter to zero.",
  schema: z.object({}),
  output: counterOutput,
  text: (result) => `The counter is now ${result.value}.`,
  view: "counter",
  visibility: "app",
  // destructive + idempotent: resetting twice lands in the same place.
  annotations: { effect: "destructive", idempotent: true },
  execute: () => ({ value: setCounter(0) }),
});
