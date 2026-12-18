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
    const reads = {
      searchRepositories: async (input) =>
        (await currentViewer(null)).github.searchRepositories(input),
      getContents: async (input) =>
        (await currentViewer(null)).github.getContents(input),
      listBranches: async (input) =>
        (await currentViewer(null)).github.listBranches(input),
      listCommits: async (input) =>
        (await currentViewer(null)).github.listCommits(input),
      listPullRequests: async (input) =>
        (await currentViewer(null)).github.listPullRequests(input),
    } satisfies Omit<Viewer["github"], "check">;
    return { ...super.exports(), ...reads };
  }
}

/** GitHub managed connector. Browser reads require explicit configuration. */
export const github = toPlugin(GithubPlugin);
