import { connectorWire } from "shared";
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

const { repository, searchInput, browse, directory } = connectorWire;
// A literal path can be displayed even if the tool would interpret it as a glob.
const directoryRows = z.array(
  directory.element.omit({ canOpen: true }).transform((entry) => ({
    ...entry,
    canOpen:
      (entry.type === "file" || entry.type === "dir") &&
      browse.shape.path.safeParse(entry.path).success,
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
type RepositoryContent =
  | { kind: "directory"; entries: z.output<typeof directory> }
  | { kind: "file"; text: string };

const pulls = z.array(
  z.object({ number: z.int().positive(), title: z.string() }),
);

export function githubReads(context: ViewerContext) {
  const git = managedService(
    context,
    "github",
    readTools["github.listPullRequests"],
  );
  const find = managedService(
    context,
    "github",
    readTools["github.searchRepositories"],
  );
  const read = managedService(
    context,
    "github",
    readTools["github.getContents"],
  );
  return {
    check: git.check,
    searchRepositories: (query: string) =>
      sanitized(async () => {
        const parsed = searchInput.safeParse(query);
        if (!parsed.success) throw new ConnectorError("invalid_input");
        const reply = await find.invoke({
          query: parsed.data,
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
    getContents: (input: z.input<typeof browse>) =>
      sanitized(async (): Promise<RepositoryContent> => {
        const parsed = browse.safeParse(input);
        if (!parsed.success) throw new ConnectorError("invalid_input");
        const reply = await read.invoke(parsed.data);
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
    listPullRequests: (input: z.input<typeof repository>) =>
      sanitized(async () => {
        const parsed = repository.safeParse(input);
        if (!parsed.success) throw new ConnectorError("invalid_input");
        const { owner, repo } = parsed.data;
        const rows = pulls.parse(
          decodeText(
            await git.invoke({
              owner,
              repo,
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
