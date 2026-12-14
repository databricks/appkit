import { AreaChart } from "@databricks/appkit-ui/react";

// Long rows as `config/queries/revenue_by_channel.sql` returns them, one row
// per month and channel; `seriesKey` turns each channel into a stacked band.
//   SELECT DATE_TRUNC('MONTH', order_date) AS month, channel,
//          CAST(SUM(amount) AS DOUBLE) AS revenue
//   FROM orders GROUP BY 1, 2 ORDER BY 1
const rows = [
  { month: "2026-01-01", channel: "Online", revenue: 412000 },
  { month: "2026-01-01", channel: "Retail", revenue: 268000 },
  { month: "2026-02-01", channel: "Online", revenue: 451000 },
  { month: "2026-02-01", channel: "Retail", revenue: 259000 },
  { month: "2026-03-01", channel: "Online", revenue: 498000 },
  { month: "2026-03-01", channel: "Retail", revenue: 281000 },
  { month: "2026-04-01", channel: "Online", revenue: 530000 },
  { month: "2026-04-01", channel: "Retail", revenue: 274000 },
];

const usd = (value: string | number) =>
  new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    notation: "compact",
  }).format(Number(value));

export default function AreaChartExample() {
  return (
    <AreaChart
      data={rows}
      xKey="month"
      yKey="revenue"
      seriesKey="channel"
      stacked
      valueFormatter={usd}
      height={300}
    />
  );
}
