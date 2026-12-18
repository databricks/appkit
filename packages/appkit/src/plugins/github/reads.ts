import {
  connectorWire,
  type ConnectorInput,
  type ConnectorOutput,
} from "shared";
import { z } from "zod";

import {
  type ViewerContext,
  decodeText,
  limit,
  ConnectorError,
  managedService,
  readTools,
  result,
  sanitized,
} from "../../connectors/mcp/managed";

const { repository, inputs, directory, pathInput, sha } = connectorWire;

// A literal path can be displayed even if the tool would interpret it as a glob.
const directoryRows = z.array(
  directory.element.omit({ canOpen: true }).transform((entry) => ({
    ...entry,
    canOpen:
      (entry.type === "file" || entry.type === "dir") &&
      pathInput.safeParse(entry.path).success,
  })),
);
const repositories = z.object({
  items: z.array(
    z.object({
      full_name: z.string(),
      private: z.boolean(),
      stargazers_count: z.int().nonnegative(),
      description: z
        .string()
        .nullish()
        .transform((value) => value ?? null),
      language: z
        .string()
        .nullish()
        .transform((value) => value ?? null),
    }),
  ),
});
const embeddedFile = z.object({
  isError: z.literal(false).default(false),
  content: z.tuple([
    z.object({ type: z.literal("text") }),
    z.object({
      type: z.literal("resource"),
      resource: z.object({ text: z.string().max(256 * 1024) }),
    }),
  ]),
});
const pulls = z.array(
  z.object({ number: z.int().positive(), title: z.string() }),
);

// GitHub's list tools return JSON text. Keep the upstream shape private to
// the adapter and expose only the first line of each commit message.
const commits = z.array(
  z.object({
    sha,
    commit: z.object({ message: z.string() }),
  }),
);

export function githubReads(context: ViewerContext) {
  function tool(key: Extract<keyof typeof readTools, `github.${string}`>) {
    return managedService(context, "github", readTools[key]);
  }
  const git = tool("github.listPullRequests");
  return {
    check: git.check,
    searchRepositories: (query: ConnectorInput["github.searchRepositories"]) =>
      sanitized(async () => {
        const parsed = inputs["github.searchRepositories"].safeParse(query);
        if (!parsed.success) throw new ConnectorError("invalid_input");
        const reply = await tool("github.searchRepositories").invoke({
          ...(typeof parsed.data === "string"
            ? { query: parsed.data }
            : parsed.data),
          perPage: limit,
          minimal_output: true,
        });
        const { items } = repositories.parse(decodeText(reply));
        return items.slice(0, limit).map((row) => {
          const [owner, repo, ...extra] = row.full_name.split("/");
          if (extra.length) throw new ConnectorError("unavailable");
          const identity = repository.parse({ owner, repo });
          return {
            ...identity,
            description: row.description,
            language: row.language,
            stars: row.stargazers_count,
            isPrivate: row.private,
            link: "https://github.com/" + identity.owner + "/" + identity.repo,
          };
        });
      }),
    getContents: (input: ConnectorInput["github.getContents"]) =>
      sanitized(async (): Promise<ConnectorOutput["github.getContents"]> => {
        const parsed = inputs["github.getContents"].safeParse(input);
        if (!parsed.success) throw new ConnectorError("invalid_input");
        const reply = await tool("github.getContents").invoke(parsed.data);
        const file = embeddedFile.safeParse(reply);
        if (file.success)
          return { kind: "file", text: file.data.content[1].resource.text };
        // The managed GitHub service flattens a text resource into one block.
        // Consume the exact success header before interpreting JSON file contents.
        const block = result.parse(reply).content[0].text;
        const header =
          /^successfully downloaded text file \(SHA: [a-f0-9]{40}\)\n/.exec(
            block,
          );
        if (header)
          return {
            kind: "file",
            text: z
              .string()
              .max(256 * 1024)
              .parse(block.slice(header[0].length)),
          };
        return {
          kind: "directory",
          entries: directoryRows.parse(JSON.parse(block)),
        };
      }),
    listBranches: (input: ConnectorInput["github.listBranches"]) =>
      sanitized(async () => {
        const parsed = inputs["github.listBranches"].safeParse(input);
        if (!parsed.success) throw new ConnectorError("invalid_input");
        const reply = await tool("github.listBranches").invoke({
          ...parsed.data,
          perPage: limit,
        });
        return connectorWire.replies["github.listBranches"]
          .parse(decodeText(reply))
          .slice(0, limit);
      }),
    listCommits: (input: ConnectorInput["github.listCommits"]) =>
      sanitized(async () => {
        const parsed = inputs["github.listCommits"].safeParse(input);
        if (!parsed.success) throw new ConnectorError("invalid_input");
        const { owner, repo, page, sha } = parsed.data;
        const reply = await tool("github.listCommits").invoke({
          owner,
          repo,
          page,
          perPage: limit,
          ...(sha === null ? {} : { sha }),
        });
        return commits
          .parse(decodeText(reply))
          .slice(0, limit)
          .map((row) => ({
            sha: row.sha,
            subject: row.commit.message.split(/\r?\n/, 1)[0],
            link:
              "https://github.com/" + owner + "/" + repo + "/commit/" + row.sha,
          }));
      }),
    listPullRequests: (input: ConnectorInput["github.listPullRequests"]) =>
      sanitized(async () => {
        const parsed = inputs["github.listPullRequests"].safeParse(input);
        if (!parsed.success) throw new ConnectorError("invalid_input");
        const { owner, repo } = parsed.data;
        const rows = pulls.parse(
          decodeText(
            await git.invoke({
              ...parsed.data,
              state: "open",
              perPage: limit,
            }),
          ),
        );
        return rows.slice(0, limit).map((row) => ({
          ...row,
          link:
            "https://github.com/" + owner + "/" + repo + "/pull/" + row.number,
        }));
      }),
  };
}
