import { Command } from "commander";

import { databricksApi, parseFqn, SERVICES_PATH } from "./databricks-cli";

export const mcpUnregisterCommand = new Command("unregister")
  .description("Delete the MCP Service; the App is left running")
  .argument("<fqn>", "MCP Service name: <catalog>.<schema>.<name>")
  .option("--profile <profile>", "Databricks CLI profile")
  .action(async (fqn: string, opts: { profile?: string }) => {
    try {
      parseFqn(fqn);
      await databricksApi("delete", `${SERVICES_PATH}/${fqn}`, opts);
      console.log(`Deleted MCP Service ${fqn}.`);
    } catch (err) {
      console.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    }
  });
