import { getWarehouseId } from "@databricks/appkit";
import { tool } from "@databricks/appkit/beta";
import { z } from "zod";

// Exported for the tool's tests: mcp() checks each result against it.
export const zonesOutput = z.object({
  zones: z.array(
    z.object({
      zip: z.string().describe("Pickup zip code."),
      trips: z.number().describe("Number of trips starting in the zone."),
      avgFare: z.number().describe("Average fare in USD, rounded to cents."),
    }),
  ),
});

const POLL_INTERVAL_MS = 1000;
const POLL_LIMIT_MS = 120_000;

// Served by mcp() as "top_pickup_zones" (the file name). It runs as the App,
// so it reads the public samples.nyctaxi.trips table on the app's warehouse.
export default tool({
  description:
    "Ranks the busiest NYC taxi pickup zones by trip count, with the average fare per zone. " +
    "Returns up to 25 zones. Rendered as a chart-and-table view in hosts that support MCP Apps.",
  schema: z.object({
    // Optional, not .default(): zod's JSON schema output would publish a
    // defaulted field as required, and then a host calling with {} fails.
    limit: z
      .number()
      .int()
      .min(1)
      .max(25)
      .optional()
      .describe("How many zones to return (1-25). Defaults to 10."),
  }),
  output: zonesOutput,
  // A host without MCP Apps must be able to answer from this text alone.
  text: (result) =>
    result.zones.length === 0
      ? "No pickup zones found."
      : result.zones
          .map(
            (zone) =>
              `${zone.zip}: ${zone.trips} trips, $${zone.avgFare.toFixed(2)} avg fare`,
          )
          .join("\n"),
  view: "pickup-zones",
  runAs: "app",
  annotations: { effect: "read" },
  execute: async ({ limit }, { client }) => {
    const count = limit ?? 10;
    const warehouseId = await getWarehouseId();
    // The statement API returns every value as a string, so the result
    // coerces them back to the numbers the output schema declares. z.object
    // emits additionalProperties: false — return exactly the declared keys.
    let response = await client.statementExecution.executeStatement({
      warehouseId,
      statement: `
        SELECT
          pickup_zip AS zip,
          COUNT(*) AS trips,
          ROUND(AVG(fare_amount), 2) AS avgFare
        FROM samples.nyctaxi.trips
        WHERE pickup_zip IS NOT NULL
        GROUP BY pickup_zip
        ORDER BY trips DESC
        LIMIT :limit`,
      parameters: [{ name: "limit", value: String(count), type: "INT" }],
      waitTimeout: "30s",
      disposition: "INLINE",
      format: "JSON_ARRAY",
      // The SDK types row_limit as bigint.
      rowLimit: BigInt(count),
    });
    // A statement still running after waitTimeout keeps going: poll it, then cancel it.
    const deadline = Date.now() + POLL_LIMIT_MS;
    const statementId = response.statementId;
    while (
      statementId &&
      (response.status?.state === "PENDING" ||
        response.status?.state === "RUNNING")
    ) {
      if (Date.now() > deadline) {
        await client.statementExecution.cancelStatement({ statementId });
        throw new Error("The warehouse query did not finish in time.");
      }
      await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
      response = await client.statementExecution.getStatementResult({
        statementId,
      });
    }
    if (response.status?.state !== "SUCCEEDED") {
      throw new Error(
        `The warehouse query ended in state ${response.status?.state ?? "unknown"}.`,
      );
    }
    const columns = response.manifest?.schema?.columns ?? [];
    // The first response carries only chunk 0; follow next_chunk_index for the rest.
    // Bounded by the manifest's chunk count so a cyclic index cannot loop forever.
    const rows = [...(response.result?.dataArray ?? [])];
    const maxFetches = response.manifest?.totalChunkCount ?? 1000;
    let next = response.result?.nextChunkIndex;
    for (
      let fetches = 0;
      statementId && next != null && fetches < maxFetches;
      fetches++
    ) {
      const chunk = await client.statementExecution.getResultData({
        statementId,
        chunkIndex: next,
      });
      rows.push(...(chunk.dataArray ?? []));
      next = chunk.nextChunkIndex;
    }
    return {
      zones: rows.map((row) => {
        const cells = Object.fromEntries(
          columns.map((column, index) => [
            column.name ?? `col_${index}`,
            row[index],
          ]),
        );
        return {
          zip: String(cells.zip ?? ""),
          trips: Number(cells.trips),
          avgFare: Number(cells.avgFare),
        };
      }),
    };
  },
});
