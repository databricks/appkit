import {
  ConnectorPlugin,
  type Viewer,
} from "../../connectors/mcp/connector-plugin";
import { currentViewer } from "../../connectors/mcp/managed-viewer";
import { toPlugin } from "../../plugin";
import { defineManifest } from "../../registry";
import manifest from "./manifest.json";

class GithubPlugin extends ConnectorPlugin<"github"> {
  static manifest = defineManifest<"github">(manifest);
  protected readonly provider = GithubPlugin.manifest.name;
  exports() {
    return {
      ...super.exports(),
      searchRepositories: async (
        input: Parameters<Viewer["github"]["searchRepositories"]>[0],
      ) => (await currentViewer(null)).github.searchRepositories(input),
      getContents: async (
        input: Parameters<Viewer["github"]["getContents"]>[0],
      ) => (await currentViewer(null)).github.getContents(input),
      listPullRequests: async (
        input: Parameters<Viewer["github"]["listPullRequests"]>[0],
      ) => (await currentViewer(null)).github.listPullRequests(input),
    };
  }
}

/** GitHub managed connector. Browser reads require explicit configuration. */
export const github = toPlugin(GithubPlugin);
