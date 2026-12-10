import { RadarChart } from "@databricks/appkit-ui/react";

// One row per entity, on one 0-100 scale, as a SQL query returns it.
// `metrics` names the spokes; `max` fixes the rim at 100.
//   SELECT region, availability, latency_score, error_score, cost_score
//   FROM region_scores
const rows = [
  {
    region: "us-east",
    availability: 98,
    latency_score: 82,
    error_score: 91,
    cost_score: 64,
  },
  {
    region: "eu-west",
    availability: 95,
    latency_score: 88,
    error_score: 79,
    cost_score: 72,
  },
];

export default function RadarChartExample() {
  return (
    <RadarChart
      data={rows}
      xKey="region"
      metrics={["availability", "latency_score", "error_score", "cost_score"]}
      max={100}
      height={300}
    />
  );
}
