import { Command } from "commander";

import { dbIntrospectCommand } from "./introspect";
import { dbMigrateCommand } from "./migrate";

export const dbCommand = new Command("db")
  .description("Lakebase database lifecycle")
  .addCommand(dbMigrateCommand)
  .addCommand(dbIntrospectCommand);
