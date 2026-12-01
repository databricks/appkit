import { PieChart } from "@databricks/appkit-ui/react";

// Two to five parts of one whole, as `config/queries/tickets_by_priority.sql`
// returns them. More parts, or parts of similar size, read better as a bar chart.
//   SELECT priority, COUNT(*) AS tickets FROM tickets GROUP BY priority ORDER BY tickets DESC
const rows = [
  { priority: "Low", tickets: 412 },
  { priority: "Medium", tickets: 268 },
  { priority: "High", tickets: 121 },
  { priority: "Urgent", tickets: 37 },
];

export default function PieChartExample() {
  return <PieChart data={rows} xKey="priority" yKey="tickets" height={300} />;
}
