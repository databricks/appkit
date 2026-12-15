import {
  BarChart,
  DataTable,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@databricks/appkit-ui/react";
import { useToolResult } from "@databricks/appkit-ui/react/beta/mcp";
import { useState } from "react";

interface Zone {
  zip: string;
  trips: number;
  avgFare: number;
}

interface ZonesResult {
  zones: Zone[];
}

const LIMITS = [5, 10, 25] as const;

/** MCP App view for the `top_pickup_zones` tool: trips per zone, chart plus table. */
export default function PickupZones() {
  const {
    structuredContent,
    args,
    isError: hostError,
    callTool,
  } = useToolResult<ZonesResult>();
  const [fetched, setFetched] = useState<ZonesResult>();
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);
  const [selectedLimit, setSelectedLimit] = useState<number>();
  const limit =
    selectedLimit ?? (typeof args?.limit === "number" ? args.limit : 10);

  // An app-initiated callTool() does not come back through the host's
  // tool-result event, so its result is kept in state.
  const zones = (fetched ?? structuredContent)?.zones ?? [];

  async function refetch(next: number) {
    setPending(true);
    setError(undefined);
    try {
      const result = await callTool("top_pickup_zones", { limit: next });
      if (result.isError) {
        setError(
          "The top_pickup_zones call failed; see the result in your host.",
        );
        return;
      }
      setSelectedLimit(next);
      setFetched(
        (result.structuredContent as ZonesResult | undefined) ?? { zones: [] },
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setPending(false);
    }
  }

  if (hostError) {
    return (
      <p role="alert">
        The top_pickup_zones tool call failed. Ask the host to retry it.
      </p>
    );
  }
  if (error && zones.length === 0) {
    return <p role="alert">{error}</p>;
  }
  // No host tool result yet and nothing fetched: the first result is pending.
  if (structuredContent === undefined && fetched === undefined) {
    return <p role="status">Loading pickup zones…</p>;
  }
  if (zones.length === 0) {
    return <p role="status">No pickup zones found.</p>;
  }

  return (
    <div className="flex flex-col gap-3 p-2">
      <div className="flex gap-2" role="group" aria-label="Number of zones">
        {LIMITS.map((value) => (
          <button
            key={value}
            type="button"
            disabled={pending}
            aria-pressed={limit === value}
            className="rounded border border-border px-3 py-1 text-sm hover:bg-muted disabled:opacity-50"
            onClick={() => void refetch(value)}
          >
            Top {value}
          </button>
        ))}
      </div>
      {pending && <p role="status">Loading…</p>}
      {error && <p role="alert">{error}</p>}
      <BarChart
        title={`Top ${limit} pickup zones by trips`}
        data={zones}
        xKey="zip"
        yKey="trips"
        height={260}
      />
      {/* Full-control mode: the opinionated columns abbreviate numeric
          strings, which mangles zips (10001 → 10K). */}
      <DataTable data={zones} pageSize={25} ariaLabel="Top pickup zones">
        {(table) => (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Zip</TableHead>
                <TableHead className="text-right">Trips</TableHead>
                <TableHead className="text-right">Avg fare</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {table.getRowModel().rows.map((row) => (
                <TableRow key={row.id}>
                  <TableCell>{row.original.zip}</TableCell>
                  <TableCell className="text-right font-mono">
                    {row.original.trips}
                  </TableCell>
                  <TableCell className="text-right font-mono">
                    ${row.original.avgFare.toFixed(2)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </DataTable>
    </div>
  );
}
