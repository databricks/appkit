import {
  ConnectorPlugin,
  type Viewer,
} from "../../connectors/mcp/connector-plugin";
import type { ConnectorToolResult } from "../../connectors/mcp/managed";
import { currentViewer } from "../../connectors/mcp/managed-viewer";
import {
  catalogTools,
  type ToolNames,
} from "../../connectors/mcp/tool-catalog";
import { toPlugin } from "../../plugin";
import { defineManifest } from "../../registry";
import manifest from "./manifest.json";
import {
  githubToolAccess,
  githubToolSchemas,
  type GitHubToolInputs,
} from "./tool-inputs";

export type GitHubReadTool = ToolNames<typeof githubToolAccess, "read">;
export type GitHubWriteTool = ToolNames<typeof githubToolAccess, "write">;

class GithubPlugin extends ConnectorPlugin<"github", GitHubWriteTool> {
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
    // Keep the emitted declaration independent of the size of the Zod catalog.
    const tools: {
      readTool<Name extends GitHubReadTool>(
        name: Name,
        input: GitHubToolInputs[NoInfer<Name>],
      ): Promise<ConnectorToolResult>;
      writeTool<Name extends GitHubWriteTool>(
        name: Name,
        input: GitHubToolInputs[NoInfer<Name>],
      ): Promise<ConnectorToolResult>;
    } = catalogTools(
      this.provider,
      { toolSchemas: githubToolSchemas, toolAccess: githubToolAccess },
      this.config.serverWrites ?? [],
    );
    return { ...super.exports(), ...reads, ...tools };
  }
}

/** GitHub managed connector. Browser reads require explicit configuration. */
export const github = toPlugin(GithubPlugin);
