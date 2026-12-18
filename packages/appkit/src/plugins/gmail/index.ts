import {
  ConnectorPlugin,
  type Viewer,
} from "../../connectors/mcp/connector-plugin";
import { currentViewer } from "../../connectors/mcp/managed-viewer";
import { toPlugin } from "../../plugin";
import { defineManifest } from "../../registry";
import manifest from "./manifest.json";

class GmailPlugin extends ConnectorPlugin<"gmail"> {
  static manifest = defineManifest<"gmail">(manifest);
  protected readonly provider = GmailPlugin.manifest.name;
  exports() {
    return {
      ...super.exports(),
      search: async (input: Parameters<Viewer["gmail"]["search"]>[0]) =>
        (await currentViewer(null)).gmail.search(input),
    };
  }
}

/** Gmail managed connector. Browser reads require explicit configuration. */
export const gmail = toPlugin(GmailPlugin);
