import { ConnectorPlugin } from "../../connectors/mcp/connector-plugin";
import { toPlugin } from "../../plugin";
import { defineManifest } from "../../registry";
import manifest from "./manifest.json";

class Microsoft365Plugin extends ConnectorPlugin<"microsoft365"> {
  static manifest = defineManifest<"microsoft365">(manifest);
  protected readonly provider = Microsoft365Plugin.manifest.name;
}

/** Microsoft 365 managed connector. Browser reads require explicit configuration. */
export const microsoft365 = toPlugin(Microsoft365Plugin);
