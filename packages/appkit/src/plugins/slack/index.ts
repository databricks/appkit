import { ConnectorPlugin } from "../../connectors/mcp/connector-plugin";
import { toPlugin } from "../../plugin";
import { defineManifest } from "../../registry";
import manifest from "./manifest.json";

class SlackPlugin extends ConnectorPlugin<"slack"> {
  static manifest = defineManifest<"slack">(manifest);
  protected readonly provider = SlackPlugin.manifest.name;
}

/** Slack managed connector. Browser reads require explicit configuration. */
export const slack = toPlugin(SlackPlugin);
