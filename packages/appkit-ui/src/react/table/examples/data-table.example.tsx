import { DataTable } from "@databricks/appkit-ui/react";

// Detail rows with typed columns. In an app, pass the query instead of rows:
//   <DataTable queryKey="recent_orders" columns={columns} defaultSort={{ key: "amount", desc: true }} />
const rows = [
  { order_id: "00412", customer: "Acme", amount: 1840.5, shipped: true },
  { order_id: "00413", customer: "Globex", amount: 215.0, shipped: false },
  { order_id: "00414", customer: "Initech", amount: 9310.25, shipped: true },
  { order_id: "00415", customer: "Hooli", amount: null, shipped: false },
];

const usd = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
});

export default function DataTableExample() {
  return (
    <DataTable
      data={rows}
      columns={[
        { key: "order_id", label: "Order" },
        { key: "customer" },
        {
          key: "amount",
          format: (value) => (value == null ? "—" : usd.format(Number(value))),
          align: "right",
        },
        { key: "shipped" },
      ]}
      defaultSort={{ key: "amount", desc: true }}
      pageSize={10}
    />
  );
}
