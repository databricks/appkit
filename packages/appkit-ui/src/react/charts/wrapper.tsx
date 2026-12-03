import type { ReactNode } from "react";

import type { WarehouseStatus } from "../hooks/types";
import { useChartData } from "../hooks/use-chart-data";
import { ChartErrorBoundary } from "./chart-error-boundary";
import { chartSizeStyle } from "./constants";
import { EmptyState } from "./empty";
import { ErrorState } from "./error";
import { LoadingSkeleton, ResourceWaitingPlaceholder } from "./loading";
import type {
  ChartData,
  ChartDefaults,
  ChartTransformer,
  DataFormat,
} from "./types";
import { isArrowTable } from "./types";

const WAREHOUSE_ERROR_STATES = new Set(["DELETED", "DELETING"]);

function isWarehouseWaiting(
  loading: boolean,
  data: ChartData | null,
  warehouseStatus: WarehouseStatus | null,
): boolean {
  if (!loading || data || !warehouseStatus) return false;
  if (
    warehouseStatus.state === "RUNNING" ||
    WAREHOUSE_ERROR_STATES.has(warehouseStatus.state)
  ) {
    return false;
  }
  return true;
}

/**
 * Holds a loading, empty or error state in the chart's own box, so the card
 * doesn't collapse (a 300 px chart used to shrink to 86 px when empty).
 */
function StateBox({
  className,
  style,
  testId,
  children,
}: {
  className?: string;
  style: ReturnType<typeof chartSizeStyle>;
  testId?: string;
  children: ReactNode;
}) {
  return (
    <div
      className={["flex items-center justify-center", className]
        .filter(Boolean)
        .join(" ")}
      style={style}
      data-testid={testId}
    >
      {children}
    </div>
  );
}

function errorMessage(error: string | Error): string {
  return typeof error === "string" ? error : error.message;
}

// ============================================================================
// Props Types
// ============================================================================

interface ChartWrapperQueryProps {
  /** Analytics query key */
  queryKey: string;
  /** Query parameters */
  parameters?: Record<string, unknown>;
  /** Data format preference */
  format?: DataFormat;
  /**
   * Transform the raw Arrow Table or rows after fetching.
   * @deprecated Use `transformRows`. When both are provided, `transformRows` takes precedence.
   */
  transformer?: <T>(data: T) => T;
  /** Reshape fetched rows, including Arrow results. Takes precedence over `transformer`. */
  transformRows?: ChartTransformer;
  /** Direct data - not used in query mode */
  data?: never;
  loading?: never;
  error?: never;
}

interface ChartWrapperDataProps {
  /** Direct data (Arrow Table or JSON array) */
  data: ChartData;
  /** Show the loading state instead of the chart (data mode). */
  loading?: boolean;
  /** Show this error instead of the chart (data mode). */
  error?: string | Error | null;
  /** Not used in data mode */
  queryKey?: never;
  parameters?: never;
  format?: never;
  transformer?: never;
}

interface CommonProps {
  /** Chart height in pixels. By default the chart fills its parent's height (at least 160px). */
  height?: number;
  /** Additional CSS classes */
  className?: string;
  /** Accessibility label */
  ariaLabel?: string;
  /** Test ID for automated testing */
  testId?: string;
  /** Opt into the v3 defaults (300 px minimum height). */
  defaults?: ChartDefaults;
  /** Render function receiving the chart data */
  children: (data: ChartData) => ReactNode;
}

export type ChartWrapperProps = CommonProps &
  (ChartWrapperQueryProps | ChartWrapperDataProps);

// ============================================================================
// Query Mode Content
// ============================================================================

function QueryModeContent({
  queryKey,
  parameters,
  format,
  transformer,
  transformRows,
  height,
  className,
  ariaLabel,
  testId,
  defaults,
  children,
}: CommonProps & ChartWrapperQueryProps) {
  const sizeStyle = chartSizeStyle(height, { className, defaults });
  const { data, loading, error, isEmpty, warehouseStatus } = useChartData({
    queryKey,
    parameters,
    format,
    transformer,
    transformRows,
  });

  if (isWarehouseWaiting(loading, data, warehouseStatus)) {
    return (
      <div className={className} style={sizeStyle}>
        <ResourceWaitingPlaceholder height="100%" />
      </div>
    );
  }
  if (loading) {
    return (
      <div className={className} style={sizeStyle}>
        <LoadingSkeleton height="100%" />
      </div>
    );
  }
  if (error) {
    return (
      <StateBox className={className} style={sizeStyle} testId={testId}>
        <ErrorState error={error} />
      </StateBox>
    );
  }
  if (isEmpty || !data) {
    return (
      <StateBox className={className} style={sizeStyle} testId={testId}>
        <EmptyState />
      </StateBox>
    );
  }

  return (
    <ChartErrorBoundary
      fallback={
        <StateBox className={className} style={sizeStyle} testId={testId}>
          <ErrorState error="Failed to render chart" />
        </StateBox>
      }
    >
      <div
        className={className}
        style={sizeStyle}
        aria-label={ariaLabel}
        data-testid={testId}
        role="img"
      >
        {children(data)}
      </div>
    </ChartErrorBoundary>
  );
}

// ============================================================================
// Data Mode Content
// ============================================================================

function DataModeContent({
  data,
  loading,
  error,
  height,
  className,
  ariaLabel,
  testId,
  defaults,
  children,
}: CommonProps & ChartWrapperDataProps) {
  const sizeStyle = chartSizeStyle(height, { className, defaults });
  const isEmpty = isArrowTable(data)
    ? data.numRows === 0
    : !Array.isArray(data) || data.length === 0;

  if (loading) {
    return (
      <div className={className} style={sizeStyle} data-testid={testId}>
        <LoadingSkeleton height="100%" />
      </div>
    );
  }
  if (error) {
    return (
      <StateBox className={className} style={sizeStyle} testId={testId}>
        <ErrorState error={errorMessage(error)} />
      </StateBox>
    );
  }
  if (isEmpty) {
    return (
      <StateBox className={className} style={sizeStyle} testId={testId}>
        <EmptyState />
      </StateBox>
    );
  }

  return (
    <ChartErrorBoundary
      fallback={
        <StateBox className={className} style={sizeStyle} testId={testId}>
          <ErrorState error="Failed to render chart" />
        </StateBox>
      }
    >
      <div
        className={className}
        style={sizeStyle}
        aria-label={ariaLabel}
        data-testid={testId}
        role="img"
      >
        {children(data)}
      </div>
    </ChartErrorBoundary>
  );
}

// ============================================================================
// Main Wrapper Component
// ============================================================================

/**
 * Wrapper component for charts.
 * Handles data fetching (query mode) or direct data injection (data mode).
 *
 * @example Query mode - fetches data from analytics endpoint
 * ```tsx
 * <ChartWrapper
 *   queryKey="spend_data"
 *   parameters={{ limit: 100 }}
 *   format="auto"
 * >
 *   {(data) => <MyChart data={data} />}
 * </ChartWrapper>
 * ```
 *
 * @example Data mode - uses provided data directly
 * ```tsx
 * <ChartWrapper data={myArrowTable}>
 *   {(data) => <MyChart data={data} />}
 * </ChartWrapper>
 * ```
 */
export function ChartWrapper(props: ChartWrapperProps) {
  const { height, className, ariaLabel, testId, defaults, children } = props;

  // Data mode: use provided data directly
  if ("data" in props && props.data !== undefined) {
    return (
      <DataModeContent
        data={props.data}
        loading={props.loading}
        error={props.error}
        height={height}
        className={className}
        ariaLabel={ariaLabel}
        testId={testId}
        defaults={defaults}
      >
        {children}
      </DataModeContent>
    );
  }

  // Query mode: fetch data from analytics endpoint
  if ("queryKey" in props && props.queryKey !== undefined) {
    return (
      <QueryModeContent
        queryKey={props.queryKey}
        parameters={props.parameters}
        format={props.format}
        transformer={props.transformer}
        transformRows={props.transformRows}
        height={height}
        className={className}
        ariaLabel={ariaLabel}
        testId={testId}
        defaults={defaults}
      >
        {children}
      </QueryModeContent>
    );
  }

  // Should never reach here due to TypeScript, but safety fallback
  return <ErrorState error="Chart requires either 'queryKey' or 'data' prop" />;
}
