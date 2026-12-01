import { HeatmapChart } from "@databricks/appkit-ui/react";

// One row per cell, as `config/queries/orders_by_hour.sql` returns them.
// Weekdays are put in calendar order whatever the row order.
//   SELECT DATE_FORMAT(created_at, 'E') AS weekday, HOUR(created_at) AS hour,
//          COUNT(*) AS orders
//   FROM orders GROUP BY 1, 2
const weekdays = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const hours = [8, 10, 12, 14, 16, 18];
const rows = weekdays.flatMap((weekday, d) =>
  hours.map((hour, h) => ({
    weekday,
    hour,
    // Busy at lunch and on weekdays: a fixed pattern, not random data.
    orders: (d < 5 ? 60 : 25) + (h === 2 ? 40 : 0) + ((d * 7 + h * 3) % 11),
  })),
);

export default function HeatmapChartExample() {
  return (
    <HeatmapChart
      data={rows}
      columnKey="weekday"
      rowKey="hour"
      valueKey="orders"
      height={300}
    />
  );
}
