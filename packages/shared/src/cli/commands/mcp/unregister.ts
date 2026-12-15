import { Command } from "commander";

import { databricksApi, parseFqn, servicePath } from "./databricks-cli";

export const mcpUnregisterCommand = new Command("unregister")
  .description(
    "Delete the MCP Service; the App and its permissions (including CAN_USE from --grant) are left as they are",
  )
  .argument("<fqn>", "MCP Service name: <catalog>.<schema>.<name>")
  .option("--profile <profile>", "Databricks CLI profile")
  .action(async (fqn: string, opts: { profile?: string }) => {
    try {
      parseFqn(fqn);
      await databricksApi("delete", servicePath(fqn), opts);
      console.log(
        `Deleted MCP Service ${fqn}. The app and its permissions, including CAN_USE given by --grant, were not changed.`,
      );
    } catch (err) {
      console.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    }
  });
