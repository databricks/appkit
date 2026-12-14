import { KpiCard } from "@databricks/appkit-ui/react"

export default function KpiCardExample() {
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
      <KpiCard
        label="Total Revenue"
        value="$1,250.00"
        change="+12.5%"
        trend="up"
        summary="Trending up this month"
        description="Revenue for the last 6 months"
      />
      <KpiCard
        label="New Customers"
        value="1,234"
        change="-20%"
        trend="down"
        summary="Down 20% this period"
        description="Acquisition needs attention"
      />
      <KpiCard
        label="Active Accounts"
        value="45,678"
        change="+12.5%"
        trend="up"
        summary="Strong user retention"
        description="Engagement exceeds targets"
      />
      <KpiCard
        label="Growth Rate"
        value="4.5%"
        change="+4.5%"
        trend="up"
        summary="Steady performance increase"
        description="Meets growth projections"
      />
    </div>
  )
}
