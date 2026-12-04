import { DonutChart } from "@databricks/appkit-ui/react";

// Headcount by department, with the total in the hole.
//   SELECT department, COUNT(*) AS headcount FROM employees
//   GROUP BY department ORDER BY headcount DESC
const rows = [
  { department: "Engineering", headcount: 450 },
  { department: "Sales", headcount: 300 },
  { department: "Marketing", headcount: 250 },
  { department: "Operations", headcount: 200 },
];

export default function DonutChartExample() {
  return (
    <DonutChart
      data={rows}
      xKey="department"
      yKey="headcount"
      centerLabel
      height={300}
    />
  );
}
