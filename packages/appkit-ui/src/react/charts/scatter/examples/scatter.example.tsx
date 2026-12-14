import { ScatterChart } from "@databricks/appkit-ui/react";

// Two measures per entity, as `config/queries/customer_health.sql` returns them.
// Pass both keys: a scatter needs a numeric x and y.
//   SELECT customer, CAST(monthly_spend AS DOUBLE) AS monthly_spend, uptime_pct
//   FROM customer_health
const rows = [
  { customer: "Acme", monthly_spend: 5200, uptime_pct: 99.1 },
  { customer: "Globex", monthly_spend: 5850, uptime_pct: 98.4 },
  { customer: "Initech", monthly_spend: 5400, uptime_pct: 97.2 },
  { customer: "Umbrella", monthly_spend: 6000, uptime_pct: 99.5 },
  { customer: "Hooli", monthly_spend: 5050, uptime_pct: 98.9 },
  { customer: "Stark", monthly_spend: 5600, uptime_pct: 97.8 },
];

export default function ScatterChartExample() {
  return (
    <ScatterChart
      data={rows}
      xKey="monthly_spend"
      yKey="uptime_pct"
      valueFormatter={(value) => `${value}%`}
      height={300}
    />
  );
}
