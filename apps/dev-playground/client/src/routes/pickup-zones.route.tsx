import { sql } from "@databricks/appkit-ui/js";
import { useAnalyticsQuery } from "@databricks/appkit-ui/react";
import { createFileRoute } from "@tanstack/react-router";
import { useMemo } from "react";

import {
  PickupZonesPanel,
  type Zone,
} from "@/components/pickup-zones/pickup-zones-panel";

export const Route = createFileRoute("/pickup-zones")({
  component: PickupZonesRoute,
});

interface TopZoneRow {
  pickup_zip: string | null;
  trip_count: number;
  avg_fare: number | null;
}

/** Renders the same component as the top_pickup_zones MCP view, fed from
    the dashboard_top_zones query instead of useToolResult(). */
function PickupZonesRoute() {
  // Unfiltered, the way the smart dashboard passes its "all" values.
  const params = useMemo(
    () => ({
      dateFrom: sql.string("all"),
      dateTo: sql.string("all"),
      pickupZip: sql.string("all"),
      fareMin: sql.string("all"),
      fareMax: sql.string("all"),
    }),
    [],
  );
  const { data, loading, error } = useAnalyticsQuery(
    "dashboard_top_zones",
    params,
  ) as {
    data: TopZoneRow[] | null;
    loading: boolean;
    error: string | null;
  };

  const zones: Zone[] = (data ?? []).flatMap((row) =>
    // top_pickup_zones skips NULL zips too, so both rank the same zones.
    row.pickup_zip === null
      ? []
      : [{ zip: row.pickup_zip, trips: row.trip_count, avgFare: row.avg_fare }],
  );

  return (
    <div className="flex flex-col gap-4 p-6">
      <div>
        <h1 className="text-2xl font-semibold">Pickup zones</h1>
        <p className="text-sm text-muted-foreground">
          Renders the same component as the <code>top_pickup_zones</code> MCP
          view.
        </p>
      </div>
      {loading ? (
        <p role="status">Loading…</p>
      ) : (
        <PickupZonesPanel zones={zones} limit={10} error={error ?? undefined} />
      )}
    </div>
  );
}
