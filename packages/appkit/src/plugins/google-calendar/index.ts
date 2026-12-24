import {
  ConnectorPlugin,
  type Viewer,
} from "../../connectors/mcp/connector-plugin";
import { currentViewer } from "../../connectors/mcp/managed-viewer";
import { toPlugin } from "../../plugin";
import { defineManifest } from "../../registry";
import manifest from "./manifest.json";

class GoogleCalendarPlugin extends ConnectorPlugin<"googleCalendar"> {
  static manifest = defineManifest<"googleCalendar">(manifest);
  protected readonly provider = GoogleCalendarPlugin.manifest.name;
  exports() {
    return {
      ...super.exports(),
      listEvents: async (
        input: Parameters<Viewer["googleCalendar"]["listEvents"]>[0],
      ) => (await currentViewer(null)).googleCalendar.listEvents(input),
    };
  }
}

/** Google Calendar managed connector. Browser reads require explicit configuration. */
export const googleCalendar = toPlugin(GoogleCalendarPlugin);
