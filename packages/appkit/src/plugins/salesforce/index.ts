import { ConnectorPlugin } from "../../connectors/mcp/connector-plugin";
import { toPlugin } from "../../plugin";
import { defineManifest } from "../../registry";
import manifest from "./manifest.json";

class SalesforcePlugin extends ConnectorPlugin<"salesforce"> {
  static manifest = defineManifest<"salesforce">(manifest);
  protected readonly provider = SalesforcePlugin.manifest.name;
}

/** Salesforce managed connector. Browser reads require explicit configuration. */
export const salesforce = toPlugin(SalesforcePlugin);
