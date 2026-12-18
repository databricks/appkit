import { ConnectorPlugin } from "../../connectors/mcp/connector-plugin";
import { toPlugin } from "../../plugin";
import { defineManifest } from "../../registry";
import manifest from "./manifest.json";

class TableauPlugin extends ConnectorPlugin<"tableau"> {
  static manifest = defineManifest<"tableau">(manifest);
  protected readonly provider = TableauPlugin.manifest.name;
}

/** Tableau managed connector. Browser reads require explicit configuration. */
export const tableau = toPlugin(TableauPlugin);
