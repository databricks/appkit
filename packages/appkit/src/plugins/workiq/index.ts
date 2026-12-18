import { ConnectorPlugin } from "../../connectors/mcp/connector-plugin";
import { toPlugin } from "../../plugin";
import { defineManifest } from "../../registry";
import manifest from "./manifest.json";

class WorkiqPlugin extends ConnectorPlugin<"workiq"> {
  static manifest = defineManifest<"workiq">(manifest);
  protected readonly provider = WorkiqPlugin.manifest.name;
}

/** Work IQ managed connector. Browser reads require explicit configuration. */
export const workiq = toPlugin(WorkiqPlugin);
