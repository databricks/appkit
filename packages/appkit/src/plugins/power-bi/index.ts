import { ConnectorPlugin } from "../../connectors/mcp/connector-plugin";
import { toPlugin } from "../../plugin";
import { defineManifest } from "../../registry";
import manifest from "./manifest.json";

class PowerBiPlugin extends ConnectorPlugin<"powerBi"> {
  static manifest = defineManifest<"powerBi">(manifest);
  protected readonly provider = PowerBiPlugin.manifest.name;
}

/** Power BI managed connector. Browser reads require explicit configuration. */
export const powerBi = toPlugin(PowerBiPlugin);
