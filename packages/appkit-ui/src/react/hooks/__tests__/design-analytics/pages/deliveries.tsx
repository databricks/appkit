import type { UseAnalyticsQueryResult } from "@databricks/appkit-ui/react";

export type Delivery = { destination: string };

export default function Deliveries({
  query,
}: {
  query: UseAnalyticsQueryResult<Delivery[]>;
}) {
  return (
    <main>
      {query.error ??
        (query.data === null
          ? "Loading"
          : query.data.length === 0
            ? "No deliveries"
            : query.data.map((row) => row.destination).join(", "))}
    </main>
  );
}
