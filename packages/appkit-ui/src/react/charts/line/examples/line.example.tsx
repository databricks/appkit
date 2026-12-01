import { LineChart } from "@databricks/appkit-ui/react";

// Rows as `config/queries/daily_orders.sql` returns them: a DATE column and a
// count, one row per day. A day with no data is null and shows as a gap with
// `defaults="v3"`.
//   SELECT order_date, COUNT(*) AS orders FROM orders
//   WHERE order_date >= :start_date GROUP BY order_date ORDER BY order_date
// In an app: <LineChart queryKey="daily_orders" parameters={{ start_date }} xKey="order_date" yKey="orders" />
const rows = [
  { order_date: "2026-03-01", orders: 182 },
  { order_date: "2026-03-02", orders: 205 },
  { order_date: "2026-03-03", orders: 198 },
  { order_date: "2026-03-04", orders: null },
  { order_date: "2026-03-05", orders: 231 },
  { order_date: "2026-03-06", orders: 264 },
  { order_date: "2026-03-07", orders: 249 },
];

export default function LineChartExample() {
  return (
    <LineChart
      data={rows}
      xKey="order_date"
      yKey="orders"
      defaults="v3"
      height={300}
    />
  );
}
