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

export interface Zone {
  zip: string;
  trips: number;
  /** null when every fare in the zone is NULL. */
  avgFare: number | null;
}

export interface PickupZonesPanelProps {
  zones: Zone[];
  /** Number of zones shown, for the chart title. */
  limit: number;
  /** Top 5/10/25 buttons; they render only when set. */
  onLimitChange?: (limit: number) => void;
  pending?: boolean;
  error?: string;
}

const LIMITS = [5, 10, 25] as const;

/**
 * Trips per NYC taxi pickup zone, chart plus table. Plain props, no MCP:
 * both the `top_pickup_zones` MCP view (client/mcp/views/pickup-zones.tsx)
 * and the /pickup-zones page render it.
 */
export function PickupZonesPanel({
  zones,
  limit,
  onLimitChange,
  pending = false,
  error,
}: PickupZonesPanelProps) {
  if (error && zones.length === 0) {
    return <p role="alert">{error}</p>;
  }
  if (zones.length === 0) {
    return <p role="status">No pickup zones found.</p>;
  }

  return (
    <div className="flex flex-col gap-3 p-2">
      {onLimitChange && (
        <div className="flex gap-2" role="group" aria-label="Number of zones">
          {LIMITS.map((value) => (
            <button
              key={value}
              type="button"
              disabled={pending}
              aria-pressed={limit === value}
              className="rounded border border-border px-3 py-1 text-sm hover:bg-muted disabled:opacity-50"
              onClick={() => onLimitChange(value)}
            >
              Top {value}
            </button>
          ))}
        </div>
      )}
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
                    {row.original.avgFare === null
                      ? "—"
                      : `$${row.original.avgFare.toFixed(2)}`}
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
