import { tool } from "@databricks/appkit/beta";
import { z } from "zod";

// Served by mcp() as "whoami" (the file name). It runs as the caller, so
// ctx.client is the caller's WorkspaceClient.
export default tool({
  description: "Returns the Databricks user the MCP caller is signed in as.",
  schema: z.object({}),
  annotations: { effect: "read" },
  scopes: ["iam.current-user:read"],
  execute: (_args, ctx) => ctx.client.currentUser.me({}),
});
