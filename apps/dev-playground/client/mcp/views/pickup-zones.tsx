import { useToolResult } from "@databricks/appkit-ui/react/beta/mcp";
import { useState } from "react";

import {
  PickupZonesPanel,
  type Zone,
} from "@/components/pickup-zones/pickup-zones-panel";

interface ZonesResult {
  zones: Zone[];
}

/** MCP App view for the `top_pickup_zones` tool: a thin wrapper that maps
    useToolResult() onto the plain PickupZonesPanel component. */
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
  // No host tool result yet and nothing fetched: the first result is pending
  // (the panel would otherwise show its empty state). An error still wins.
  if (!error && structuredContent === undefined && fetched === undefined) {
    return <p role="status">Loading pickup zones…</p>;
  }
  return (
    <PickupZonesPanel
      zones={zones}
      limit={limit}
      onLimitChange={refetch}
      pending={pending}
      error={error}
    />
  );
}
