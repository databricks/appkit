import type { Table } from "apache-arrow";
import type { ComponentProps } from "react";
import { describe, expectTypeOf, test } from "vitest";

import { ArrowClient } from "@/js";

import type { UseChartDataOptions } from "../../hooks/use-chart-data";
import { DataTable } from "../../table";
import type { DataTableInputProps } from "../../table";
import {
  createTimeSeriesData,
  sortTimeSeriesAscending,
  toChartArray,
} from "../index";
import type {
  ChartTransformer,
  HeatmapContext,
  NormalizedHeatmapData,
  OptionBuilderContext,
} from "../index";
import type {
  AreaChartSpecificProps,
  BarChartProps,
  ChartDataInput,
  ChartRow,
  LineChartSpecificProps,
  NormalizedChartData,
  QueryProps,
} from "../types";
import type { ChartWrapperProps } from "../wrapper";

// A pure data module, typed with an interface (no index signature) and kept
// readonly: it must be usable as chart data without refactoring.
interface Trip {
  day: string;
  trips: number;
}
const trips: readonly Trip[] = [
  { day: "Mon", trips: 12 },
  { day: "Tue", trips: 19 },
] as const;

describe("chart data input types", () => {
  test("interface-typed and readonly rows are valid chart data", () => {
    expectTypeOf(trips).toMatchTypeOf<ChartDataInput>();
    expectTypeOf<{ data: readonly Trip[] }>().toMatchTypeOf<
      Pick<Extract<BarChartProps, { data: unknown }>, "data">
    >();
  });

  test("ChartRow has an index signature for annotating data modules", () => {
    const rows: ChartRow[] = [{ day: "Mon", trips: 12 }];
    expectTypeOf(rows[0]).toEqualTypeOf<Record<string, unknown>>();
  });

  test("normalized chart and heatmap preserve the legacy types", () => {
    expectTypeOf<NormalizedChartData["yDataMap"]>().toEqualTypeOf<
      Record<string, (string | number)[]>
    >();
    expectTypeOf<NormalizedChartData["yDataMapWithNulls"]>().toEqualTypeOf<
      Record<string, (string | number | null)[]> | undefined
    >();
    type LegacyHeatmap = {
      xData: (string | number)[];
      xField: string;
      yFields: string[];
      chartType: "timeseries" | "categorical";
      yAxisData: (string | number)[];
      heatmapData: [number, number, number][];
      min: number;
      max: number;
    };
    expectTypeOf<LegacyHeatmap>().toMatchTypeOf<NormalizedHeatmapData>();
    type LegacyQuery = { queryKey: string; loading: boolean; error: string };
    expectTypeOf<LegacyQuery>().toMatchTypeOf<QueryProps>();
    type WrapperQuery = Extract<ChartWrapperProps, { queryKey: string }>;
    expectTypeOf<WrapperQuery & LegacyQuery>().toMatchTypeOf<WrapperQuery>();
    expectTypeOf<LegacyQuery>().toMatchTypeOf<Omit<WrapperQuery, "children">>();
  });

  test("public utilities retain legacy reflection and support nullable inputs", () => {
    type LegacyMap = Record<string, (string | number)[]>;
    type LegacyPairs = [string | number, string | number][];
    expectTypeOf<
      ReturnType<typeof createTimeSeriesData>
    >().toEqualTypeOf<LegacyPairs>();
    expectTypeOf<
      ReturnType<typeof sortTimeSeriesAscending>["yDataMap"]
    >().toEqualTypeOf<LegacyMap>();
    expectTypeOf(createTimeSeriesData([1], [2])).toEqualTypeOf<LegacyPairs>();
    expectTypeOf(
      sortTimeSeriesAscending([], {}, []).yDataMap,
    ).toEqualTypeOf<LegacyMap>();
    expectTypeOf(createTimeSeriesData([1], [null, 2])).toMatchTypeOf<
      [string | number, number | null][]
    >();
    expectTypeOf(
      sortTimeSeriesAscending([1], { y: [null, 2] }, ["y"]).yDataMap,
    ).toMatchTypeOf<Record<string, (number | null)[]>>();
    expectTypeOf<Parameters<typeof toChartArray>>().toEqualTypeOf<
      [data: unknown[]]
    >();
    expectTypeOf<ReturnType<typeof toChartArray>>().toEqualTypeOf<
      (string | number)[]
    >();
    expectTypeOf(toChartArray([null], true)).toEqualTypeOf<
      (string | number | null)[]
    >();
    expectTypeOf<
      Parameters<typeof ArrowClient.extractChartData>
    >().toEqualTypeOf<[table: Table, xKey: string, yKeys: string[]]>();
    expectTypeOf<
      ReturnType<typeof ArrowClient.extractChartData>["yDataMap"]
    >().toEqualTypeOf<LegacyMap>();
    expectTypeOf<OptionBuilderContext["yDataMap"]>().toEqualTypeOf<LegacyMap>();
    expectTypeOf<OptionBuilderContext["yDataMapWithNulls"]>().toEqualTypeOf<
      Record<string, (string | number | null)[]> | undefined
    >();
    expectTypeOf<HeatmapContext["showLabels"]>().toEqualTypeOf<boolean>();
  });

  test("DataTable retains query-mode component props and also accepts direct rows", () => {
    type LegacyProps = ComponentProps<typeof DataTable>;
    expectTypeOf<LegacyProps["queryKey"]>().toEqualTypeOf<string>();
    expectTypeOf<LegacyProps["parameters"]>().toEqualTypeOf<
      Record<string, any>
    >();
    type OldQueryWithExtras = {
      queryKey: string;
      parameters: Record<string, any>;
      loading: boolean;
      error: string;
      data: string;
    };
    expectTypeOf<OldQueryWithExtras>().toMatchTypeOf<LegacyProps>();
    expectTypeOf<{
      queryKey: string;
      loading: boolean;
      error: string;
    }>().toMatchTypeOf<DataTableInputProps>();
    expectTypeOf<{
      data: { value: number }[];
    }>().toMatchTypeOf<DataTableInputProps>();
    expectTypeOf<{ queryKey: string }>().toMatchTypeOf<DataTableInputProps>();
  });

  test("old and new query transformers and line/area orientation remain available", () => {
    type LegacyTransformer = <T>(data: T) => T;
    expectTypeOf<QueryProps["transformer"]>().toEqualTypeOf<
      LegacyTransformer | undefined
    >();
    expectTypeOf<QueryProps["transformRows"]>().toEqualTypeOf<
      ChartTransformer | undefined
    >();
    expectTypeOf<UseChartDataOptions["transformer"]>().toEqualTypeOf<
      LegacyTransformer | undefined
    >();
    expectTypeOf<UseChartDataOptions["transformRows"]>().toEqualTypeOf<
      ChartTransformer | undefined
    >();
    type WrapperQuery = Extract<ChartWrapperProps, { queryKey: string }>;
    expectTypeOf<WrapperQuery["transformer"]>().toEqualTypeOf<
      LegacyTransformer | undefined
    >();
    expectTypeOf<WrapperQuery["transformRows"]>().toEqualTypeOf<
      ChartTransformer | undefined
    >();
    expectTypeOf<LineChartSpecificProps["orientation"]>().toEqualTypeOf<
      "horizontal" | "vertical" | undefined
    >();
    expectTypeOf<AreaChartSpecificProps["orientation"]>().toEqualTypeOf<
      "horizontal" | "vertical" | undefined
    >();
  });
});
