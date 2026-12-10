import { BarChart, DataTable } from "@databricks/appkit-ui/react";
import { useToolResult } from "@databricks/appkit-ui/react/beta";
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
  const { structuredContent, callTool } = useToolResult<ZonesResult>();
  const [fetched, setFetched] = useState<ZonesResult>();
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);
  const [limit, setLimit] = useState<number>(10);

  // An app-initiated callTool() does not come back through the host's
  // tool-result event, so its result is kept in state.
  const zones = (fetched ?? structuredContent)?.zones ?? [];

  async function refetch(next: number) {
    setPending(true);
    setError(undefined);
    try {
      const result = await callTool("top_pickup_zones", { limit: next });
      setLimit(next);
      setFetched(
        (result.structuredContent as ZonesResult | undefined) ?? { zones: [] },
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setPending(false);
    }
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
      <DataTable data={zones} ariaLabel="Top pickup zones" />
    </div>
  );
}
