import { tool } from "@databricks/appkit";
import { z } from "zod";

// Served by mcp() as "whoami" (the file name). It runs as the caller, so
// ctx.client is the caller's WorkspaceClient. runAs: "user" is mcp()'s default;
// declaring it also keeps the tool from running as the App if an agent reuses it.
export default tool({
  description: "Returns the Databricks user the MCP caller is signed in as.",
  schema: z.object({}),
  runAs: "user",
  annotations: { effect: "read" },
  scopes: ["iam.current-user:read"],
  execute: (_args, ctx) => ctx.client.currentUser.me({}),
});
