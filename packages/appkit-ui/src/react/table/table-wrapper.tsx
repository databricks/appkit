import {
  type Column,
  type ColumnDef,
  type ColumnFiltersState,
  getCoreRowModel,
  getFilteredRowModel,
  getPaginationRowModel,
  getSortedRowModel,
  type Row,
  type RowSelectionState,
  type SortingState,
  type Table,
  useReactTable,
  type VisibilityState,
} from "@tanstack/react-table";
import type { Table as ArrowTable } from "apache-arrow";
import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { arrowRowsToObjects } from "@/js";

import { useAnalyticsQuery } from "..";
import type { ChartData, ChartDataInput } from "../charts/types";
import { isArrowTable } from "../charts/types";
import { formatFieldLabel, SAFE_KEY_REGEX } from "../lib/format";
import { cn } from "../lib/utils";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { formatCell, inferColumnKind } from "./cell-format";
import { EmptyState } from "./empty";
import { ErrorState } from "./error";
import { LoadingSkeleton } from "./loading";
import type { DataTableColumn, TableWrapperProps } from "./types";

const CHECKBOX_COLUMN_WIDTH = 40;
const ALIGN_CLASS = {
  left: "text-left",
  center: "text-center",
  right: "text-right",
} as const;
const HEADER_JUSTIFY = {
  left: "justify-start",
  center: "justify-center",
  right: "justify-end",
} as const;
const EMPTY_DATA: never[] = [];

/**
 * Wrapper component for tables with automatic data fetching and state management
 * This component handles:
 * - Data fetching via useAnalyticsQuery
 * - Loading, error, and empty states with proper UI components
 * - Data transformation (optional)
 * - Dynamic column generation from data structure
 * - TanStack Table instance creation with all features (sorting, filtering, pagination, etc.)
 *
 * @template TRaw - The raw data type returned by the analytics query
 * @template TProcessed - The processed data type after transformation
 *
 * @param props - Props for the TableWrapper component
 * @param props.queryKey - The query key to fetch the data
 * @param props.parameters - The parameters to pass to the query
 * @param props.transformer - Optional function to transform raw data before creating table
 * @param props.children - Render function that receives the TanStack Table instance
 * @param props.className - Optional CSS class name for the wrapper
 * @param props.ariaLabel - Optional accessibility label
 * @param props.testId - Optional test ID for testing
 *
 * @returns The rendered table with state management
 */
export function TableWrapper<TRaw = any, TProcessed = any>(
  props: TableWrapperProps<TRaw, TProcessed>,
) {
  if (props.queryKey !== undefined) {
    return <QueryTable<TRaw, TProcessed> {...props} />;
  }
  return <RowsTable<TRaw, TProcessed> {...props} data={props.data} />;
}

function RowsTable<TRaw, TProcessed>(
  props: Extract<TableWrapperProps<TRaw, TProcessed>, { data: ChartDataInput }>,
) {
  const { data, loading, error, ...rest } = props;
  // A fresh array per render would reset the table and loop; convert once per input.
  const rows = useMemo(() => toRows<TRaw>(data), [data]);
  return (
    <TableCore<TRaw, TProcessed>
      {...rest}
      data={rows}
      loading={loading ?? false}
      error={error ?? null}
    />
  );
}

/** Orders number cells by numeric value. Undefined cells are handled by TanStack. */
function compareNumericCells<T>(
  rowA: Row<T>,
  rowB: Row<T>,
  columnId: string,
): number {
  return Number(rowA.getValue(columnId)) - Number(rowB.getValue(columnId));
}

function toRows<T>(data: ChartDataInput): T[] {
  return isArrowTable(data as ChartData)
    ? (arrowRowsToObjects(data as ArrowTable) as T[])
    : (data as T[]);
}

type QueryTableProps<TRaw, TProcessed> = TableWrapperProps<TRaw, TProcessed> & {
  queryKey: string;
};

function QueryTable<TRaw, TProcessed>(
  props: QueryTableProps<TRaw, TProcessed>,
) {
  const { queryKey, parameters, ...rest } = props;
  const { data, loading, error } = useAnalyticsQuery<TRaw[]>(
    queryKey,
    parameters,
  );
  return (
    <TableCore<TRaw, TProcessed>
      {...rest}
      data={data ?? null}
      loading={loading}
      error={error}
    />
  );
}

type TableCoreProps<TRaw, TProcessed> = Omit<
  TableWrapperProps<TRaw, TProcessed>,
  "data" | "loading" | "error" | "queryKey" | "parameters"
> & {
  data: TRaw[] | null;
  loading: boolean;
  error: string | Error | null | undefined;
};

function TableCore<TRaw, TProcessed>(props: TableCoreProps<TRaw, TProcessed>) {
  const {
    data,
    loading,
    error,
    transformer,
    columns,
    defaultSort,
    children,
    className,
    ariaLabel,
    testId,
    enableRowSelection = false,
    onRowSelectionChange,
    onSelectionChange,
    pageSize = 10,
  } = props;

  const [sorting, setSorting] = useState<SortingState>(() =>
    defaultSort
      ? [{ id: defaultSort.key, desc: defaultSort.desc ?? false }]
      : [],
  );
  const [columnFilters, setColumnFilters] = useState<ColumnFiltersState>([]);
  const [globalFilter, setGlobalFilter] = useState("");
  const [columnVisibility, setColumnVisibility] = useState<VisibilityState>({});
  const [rowSelection, setRowSelection] = useState<RowSelectionState>({});

  useEffect(() => {
    if (onRowSelectionChange && enableRowSelection) {
      onRowSelectionChange(rowSelection);
    }
  }, [rowSelection, onRowSelectionChange, enableRowSelection]);

  const hasData = data && data.length > 0;

  // TanStack resets the page index (and re-renders) whenever `data` changes
  // identity, so a fresh array per render loops forever. An inline transformer
  // is a new function each render; keep the previous output when the new one
  // holds the same rows, so the page and the column set survive re-renders.
  const previousRef = useRef<TProcessed[] | null>(null);
  const processedData = useMemo(() => {
    const next = hasData
      ? transformer
        ? transformer(data)
        : (data as unknown as TProcessed[])
      : (EMPTY_DATA as TProcessed[]);
    const previous = previousRef.current;
    return previous && sameRows(previous, next) ? previous : next;
  }, [hasData, data, transformer]);
  previousRef.current = processedData;

  const tableColumns = useMemo(() => {
    // An empty result still has headers when `columns` names them.
    if (!hasData && !columns) return [];

    if (
      hasData &&
      (!processedData[0] || typeof processedData[0] !== "object")
    ) {
      console.warn("Invalid data format for DataTable");
      return [];
    }

    const firstRow = (processedData[0] ?? {}) as Record<string, unknown>;
    const configs: DataTableColumn<TProcessed>[] =
      columns ?? Object.keys(firstRow).map((key) => ({ key }));
    for (const config of configs) {
      if (hasData && !(config.key in firstRow)) {
        console.warn(
          `[DataTable] Column "${config.key}" is not in the rows. Available keys: ${Object.keys(firstRow).join(", ")}`,
        );
      }
    }

    const dataColumns = configs.map<ColumnDef<TProcessed>>((config) => {
      const key = config.key;
      const formattedLabel =
        config.label ??
        (SAFE_KEY_REGEX.test(key) ? formatFieldLabel(key) : key);
      const format = config.format;
      const kind =
        typeof format === "string"
          ? format
          : inferColumnKind(
              processedData.map((row) => (row as Record<string, unknown>)[key]),
            );
      const align = config.align ?? (kind === "number" ? "right" : "left");
      const rawValue = (row: TProcessed): unknown =>
        Reflect.get(Object(row), key);
      return {
        id: key,
        // accessorFn, not accessorKey: a key with dots or brackets is read as written.
        accessorFn: (row: TProcessed) => {
          const value = rawValue(row);
          return kind === "number" && (value === null || value === "")
            ? undefined
            : value;
        },
        meta: { label: formattedLabel, align, width: config.width },
        // Numbers sort by value even as text (DECIMAL arrives as "12.50").
        ...(kind === "number"
          ? { sortingFn: compareNumericCells, sortUndefined: "last" }
          : {}),
        ...(config.width !== undefined ? { size: config.width } : {}),
        header: ({ column }: { column: Column<TProcessed> }) => {
          return (
            <div className={cn("flex", HEADER_JUSTIFY[align])}>
              <Button
                variant="ghost"
                onClick={() =>
                  column.toggleSorting(column.getIsSorted() === "asc")
                }
                className={cn("h-8 px-2", align === "right" && "-mr-2")}
              >
                {formattedLabel}
                <SortIcon direction={column.getIsSorted()} />
              </Button>
            </div>
          );
        },
        cell: ({ row }: { row: Row<TProcessed> }) => {
          const value = rawValue(row.original);
          const content = config.cell
            ? config.cell(value, row.original)
            : typeof format === "function"
              ? format(value, row.original)
              : formatCell(value, kind);
          const truncate = config.truncate;
          return (
            <div
              className={cn(
                ALIGN_CLASS[align],
                kind === "number" && !config.cell && "font-mono",
                truncate && "truncate",
              )}
              style={
                truncate
                  ? { maxWidth: typeof truncate === "number" ? truncate : 240 }
                  : undefined
              }
              title={
                truncate && typeof content === "string" ? content : undefined
              }
            >
              {content}
            </div>
          );
        },
      };
    });

    if (enableRowSelection) {
      return [
        {
          id: "select",
          meta: { width: CHECKBOX_COLUMN_WIDTH },
          maxSize: CHECKBOX_COLUMN_WIDTH,
          minSize: CHECKBOX_COLUMN_WIDTH,
          header: ({ table }: { table: Table<TProcessed> }) => (
            <div className="flex items-center justify-center">
              <Checkbox
                checked={
                  table.getIsAllPageRowsSelected() ||
                  (table.getIsSomePageRowsSelected() && "indeterminate")
                }
                onCheckedChange={(value) =>
                  table.toggleAllPageRowsSelected(!!value)
                }
                aria-label="Select all"
              />
            </div>
          ),
          cell: ({ row }: { row: Row<TProcessed> }) => (
            <div className="flex items-center justify-center">
              <Checkbox
                checked={row.getIsSelected()}
                onCheckedChange={(value) => row.toggleSelected(!!value)}
                aria-label="Select row"
              />
            </div>
          ),
          enableSorting: false,
          enableHiding: false,
        },
        ...dataColumns,
      ];
    }

    return dataColumns;
  }, [hasData, processedData, enableRowSelection, columns]);

  const table = useReactTable({
    data: processedData,
    columns: tableColumns,
    onSortingChange: setSorting,
    onColumnFiltersChange: setColumnFilters,
    onGlobalFilterChange: setGlobalFilter,
    globalFilterFn: matchesAnyText,
    // Search every data column, numbers and dates included (TanStack's default skips non-strings).
    getColumnCanGlobalFilter: (column) => column.id !== "select",
    getCoreRowModel: getCoreRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    onColumnVisibilityChange: setColumnVisibility,
    onRowSelectionChange: setRowSelection,
    state: {
      sorting,
      columnFilters,
      globalFilter,
      columnVisibility,
      rowSelection,
    },
    initialState: {
      pagination: {
        pageSize: pageSize,
      },
    },
  });

  // Rows are selected by position, so the positions of a new data set name
  // other rows: replacing the data clears the selection.
  const selectedDataRef = useRef(processedData);
  useEffect(() => {
    if (selectedDataRef.current === processedData) return;
    selectedDataRef.current = processedData;
    setRowSelection((previous) =>
      Object.keys(previous).length ? {} : previous,
    );
  }, [processedData]);

  // Report the selected rows themselves, not only TanStack's index map.
  const onSelectionChangeRef = useRef(onSelectionChange);
  onSelectionChangeRef.current = onSelectionChange;
  useEffect(() => {
    if (onSelectionChangeRef.current && enableRowSelection) {
      onSelectionChangeRef.current(
        table.getSelectedRowModel().rows.map((row) => row.original),
      );
    }
    // `table` is stable; the selection state drives this effect.
  }, [rowSelection, enableRowSelection]);

  if (loading) return <LoadingSkeleton />;
  if (error)
    return (
      <ErrorState
        error={
          typeof error === "string"
            ? error
            : error instanceof Error
              ? error.message
              : "Unknown error"
        }
      />
    );

  // Keep the wrapper (className, testId) for an empty result. With known
  // columns the table renders its headers and an empty row.
  if (!hasData && tableColumns.length === 0)
    return (
      <section
        className={className}
        aria-label={ariaLabel}
        data-testid={testId}
      >
        <EmptyState />
      </section>
    );

  return (
    <section className={className} aria-label={ariaLabel} data-testid={testId}>
      {children(table)}
    </section>
  );
}

function SortIcon({ direction }: { direction: false | "asc" | "desc" }) {
  const className = "ml-2 h-4 w-4";
  if (direction === "asc") return <ArrowUp className={className} aria-hidden />;
  if (direction === "desc")
    return <ArrowDown className={className} aria-hidden />;
  return <ArrowUpDown className={cn(className, "opacity-50")} aria-hidden />;
}

function matchesAnyText<TData>(
  row: Row<TData>,
  columnId: string,
  filter: unknown,
): boolean {
  const needle = String(filter ?? "")
    .trim()
    .toLowerCase();
  if (!needle) return true;
  const value = row.getValue(columnId);
  if (value === null || value === undefined) return false;
  const text =
    typeof value === "object" ? JSON.stringify(value) : String(value);
  return text.toLowerCase().includes(needle);
}

/** Same length and every row has the same keys and values (shallow). */
function sameRows<T>(a: readonly T[], b: readonly T[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i] as Record<string, unknown>;
    const y = b[i] as Record<string, unknown>;
    if (x === y) continue;
    if (!x || !y || typeof x !== "object" || typeof y !== "object")
      return false;
    const keys = Object.keys(x);
    if (keys.length !== Object.keys(y).length) return false;
    for (const key of keys) if (!Object.is(x[key], y[key])) return false;
  }
  return true;
}
