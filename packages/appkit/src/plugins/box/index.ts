import { ConnectorPlugin } from "../../connectors/mcp/connector-plugin";
import { toPlugin } from "../../plugin";
import { defineManifest } from "../../registry";
import manifest from "./manifest.json";

class BoxPlugin extends ConnectorPlugin<"box"> {
  static manifest = defineManifest<"box">(manifest);
  protected readonly provider = BoxPlugin.manifest.name;
}

/** Box managed connector. Browser reads require explicit configuration. */
export const box = toPlugin(BoxPlugin);
