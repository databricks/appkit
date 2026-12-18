import { ConnectorPlugin } from "../../connectors/mcp/connector-plugin";
import { currentViewer } from "../../connectors/mcp/managed-viewer";
import { toPlugin } from "../../plugin";
import { defineManifest } from "../../registry";
import manifest from "./manifest.json";

class GoogleDrivePlugin extends ConnectorPlugin<"googleDrive"> {
  static manifest = defineManifest<"googleDrive">(manifest);
  protected readonly provider = GoogleDrivePlugin.manifest.name;
  exports() {
    return {
      ...super.exports(),
      listRecent: async () =>
        (await currentViewer(null)).googleDrive.listRecent(),
    };
  }
}

/** Google Drive managed connector. Browser reads require explicit configuration. */
export const googleDrive = toPlugin(GoogleDrivePlugin);
