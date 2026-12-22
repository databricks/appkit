import { TrendingDown, TrendingUp } from "lucide-react";
import type * as React from "react";

import { cn } from "../lib/utils";
import { Badge } from "./badge";
import {
  Card,
  CardAction,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "./card";

type KpiTrend = "up" | "down";

interface KpiCardProps
  extends Omit<React.ComponentProps<typeof Card>, "title" | "children"> {
  /** Metric name shown at the top left (e.g. "Total Revenue") */
  label: React.ReactNode;
  /** Headline metric value (e.g. "$1,250.00") */
  value: React.ReactNode;
  /** Change shown as a badge at the top right (e.g. "+12.5%") */
  change?: React.ReactNode;
  /** Direction of the change: shows an up or down icon by the change and summary. No icon when unset */
  trend?: KpiTrend;
  /** Short summary line under the value (e.g. "Trending up this month") */
  summary?: React.ReactNode;
  /** Muted supporting text under the summary */
  description?: React.ReactNode;
  /**
   * Render as a flat tile that follows the app theme. On (default): no built-in
   * shadow, and the change badge uses the theme radius, so a flat theme with
   * `--radius: 0` gets square, shadowless tiles with no app CSS. Set `false` for the
   * raised Card look (`shadow-sm`, pill badge). The card corners always scale with `--radius`.
   * @default true
   */
  followTheme?: boolean;
}

/** Whether React renders the node as visible content (0 counts; null, false and "" do not) */
function hasContent(node: React.ReactNode): boolean {
  return node != null && node !== false && node !== "";
}

function TrendIcon({ trend }: { trend: KpiTrend }) {
  const Icon = trend === "up" ? TrendingUp : TrendingDown;
  return <Icon aria-hidden="true" className="size-4" />;
}

/** Card showing one key metric with an optional trend badge, summary and description */
function KpiCard({
  label,
  value,
  change,
  trend,
  summary,
  description,
  followTheme = true,
  className,
  ...props
}: KpiCardProps) {
  return (
    <Card
      data-slot="kpi-card"
      className={cn(
        followTheme && "shadow-none",
        className,
      )}
      {...props}
    >
      <CardHeader>
        <CardDescription>{label}</CardDescription>
        <CardTitle className="text-3xl font-semibold tabular-nums">
          {value}
        </CardTitle>
        {hasContent(change) && (
          <CardAction>
            <Badge
              variant="outline"
              data-trend={trend}
              followTheme={followTheme}
            >
              {trend && (
                <>
                  <TrendIcon trend={trend} />
                  <span className="sr-only">
                    {trend === "up" ? "Trending up" : "Trending down"}
                  </span>
                </>
              )}
              {change}
            </Badge>
          </CardAction>
        )}
      </CardHeader>
      {(hasContent(summary) || hasContent(description)) && (
        <CardFooter className="flex-col items-start gap-1.5 text-sm">
          {hasContent(summary) && (
            <div className="flex gap-2 font-medium">
              {summary}
              {trend && <TrendIcon trend={trend} />}
            </div>
          )}
          {hasContent(description) && (
            <div className="text-muted-foreground">{description}</div>
          )}
        </CardFooter>
      )}
    </Card>
  );
}

export { KpiCard };
export type { KpiCardProps, KpiTrend };
