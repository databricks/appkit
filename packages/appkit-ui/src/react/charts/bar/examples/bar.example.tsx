import { BarChart } from "@databricks/appkit-ui/react";

// Rows as `config/queries/revenue_by_segment.sql` returns them:
//   SELECT segment, CAST(SUM(amount) AS DOUBLE) AS revenue
//   FROM orders GROUP BY segment ORDER BY revenue DESC LIMIT 10
// In an app, pass the query instead of the rows:
//   <BarChart queryKey="revenue_by_segment" xKey="segment" yKey="revenue" />
const rows = [
  { segment: "Enterprise", revenue: 1840500 },
  { segment: "Mid-market", revenue: 1215300 },
  { segment: "SMB", revenue: 864200 },
  { segment: "Public sector", revenue: 512900 },
  { segment: "Education", revenue: 301750 },
];

const usd = (value: string | number) =>
  new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    notation: "compact",
  }).format(Number(value));

export default function BarChartExample() {
  return (
    <BarChart
      data={rows}
      xKey="segment"
      yKey="revenue"
      valueFormatter={usd}
      height={300}
    />
  );
}
