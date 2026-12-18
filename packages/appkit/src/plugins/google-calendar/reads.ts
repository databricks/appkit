import { connectorWire } from "shared";
import { z } from "zod";

import {
  type ViewerContext,
  decodeText,
  limit,
  ConnectorError,
  managedMcp,
  readTools,
  requireReadable,
  result,
  sanitized,
} from "../../connectors/mcp/managed";

const eventTime = z.union([
  z
    .object({ dateTime: z.iso.datetime({ offset: true }) })
    .transform((time): { kind: "timed"; value: string } => ({
      kind: "timed",
      value: time.dateTime,
    })),
  z
    .object({ date: z.iso.date() })
    .transform((time): { kind: "date"; value: string } => ({
      kind: "date",
      value: time.date,
    })),
  z
    .strictObject({})
    .transform((): { kind: "unavailable" } => ({ kind: "unavailable" })),
]);
const calendarPage = z.object({
  items: z.array(
    z.object({
      id: z.string().min(1),
      summary: z.string(),
      start: eventTime,
      end: eventTime,
    }),
  ),
});

export function googleCalendarReads(context: ViewerContext) {
  const calendar = managedMcp(context, "googleCalendar");
  return {
    check: async () =>
      requireReadable(
        await calendar.listTools(),
        readTools["googleCalendar.listEvents"],
      ),
    listEvents: (range: z.input<typeof connectorWire.calendarRange>) =>
      sanitized(async () => {
        const parsed = connectorWire.calendarRange.safeParse(range);
        if (!parsed.success) throw new ConnectorError("invalid_input");
        return calendar.callTool({
          name: readTools["googleCalendar.listEvents"],
          input: z.strictObject({
            time_min: z.iso.datetime({ offset: true }),
            time_max: z.iso.datetime({ offset: true }),
            calendar_id: z.literal("primary"),
            max_results: z.literal(limit),
          }),
          arguments: {
            time_min: parsed.data.from,
            time_max: parsed.data.to,
            calendar_id: "primary",
            max_results: limit,
          },
          output: result.transform((reply) =>
            calendarPage
              .parse(decodeText(reply))
              .items.slice(0, limit)
              .map((row) => ({
                id: row.id,
                title: row.summary,
                start: row.start,
                end: row.end,
              })),
          ),
        });
      }),
  };
}
