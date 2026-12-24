import { ConnectorPlugin } from "../../connectors/mcp/connector-plugin";
import { toPlugin } from "../../plugin";
import { defineManifest } from "../../registry";
import manifest from "./manifest.json";

class AsanaPlugin extends ConnectorPlugin<"asana"> {
  static manifest = defineManifest<"asana">(manifest);
  protected readonly provider = AsanaPlugin.manifest.name;
}

/** Asana managed connector. Browser reads require explicit configuration. */
export const asana = toPlugin(AsanaPlugin);
