import type { UseAnalyticsQueryResult } from "@databricks/appkit-ui/react";

export type Delivery = { destination: string };

export default function Deliveries({
  query,
}: {
  query: UseAnalyticsQueryResult<Delivery[]>;
}) {
  if (query.error !== null) return <main>{query.error}</main>;
  if (query.data === null) return <main>Loading</main>;
  if (!query.data.length) return <main>No deliveries</main>;
  return <main>{query.data.map((row) => row.destination).join(", ")}</main>;
}
