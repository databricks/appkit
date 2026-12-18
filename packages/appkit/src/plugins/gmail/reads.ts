import { connectorWire } from "shared";
import { z } from "zod";

import {
  type ViewerContext,
  decodeText,
  limit,
  managedMcp,
  readTools,
  requireReadable,
  result,
} from "../../connectors/mcp/managed";

const { searchInput } = connectorWire;
const mailPage = z.object({
  items: z.array(
    z.union([
      z
        .object({
          id: z.string().min(1),
          subject: z.string(),
          from: z.string(),
          snippet: z.string(),
          date: z.string(),
        })
        .transform(
          (
            row,
          ): Extract<
            z.output<(typeof connectorWire.replies)["gmail.search"]>[number],
            { kind: "message" }
          > => ({
            kind: "message",
            id: row.id,
            subject: row.subject,
            sender: row.from,
            snippet: row.snippet,
            date: row.date.length ? row.date : null,
          }),
        ),
      z
        .object({
          id: z.string().min(1),
          error: z.literal("Failed to load message details"),
        })
        .transform(
          (
            row,
          ): Extract<
            z.output<(typeof connectorWire.replies)["gmail.search"]>[number],
            { kind: "unavailable" }
          > => ({ kind: "unavailable", id: row.id }),
        ),
    ]),
  ),
});

export function gmailReads(context: ViewerContext) {
  const mail = managedMcp(context, "gmail");
  return {
    check: async () =>
      requireReadable(await mail.listTools(), readTools["gmail.search"]),
    search: (query: string) =>
      mail.callTool({
        name: readTools["gmail.search"],
        input: z.strictObject({
          query: searchInput,
          max_results: z.literal(limit),
        }),
        arguments: { query, max_results: limit },
        output: result.transform((reply) =>
          mailPage.parse(decodeText(reply)).items.slice(0, limit),
        ),
      }),
  };
}
