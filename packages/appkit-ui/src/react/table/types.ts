import type { RowSelectionState, Table } from "@tanstack/react-table";

import type { ChartDataInput } from "../charts/types";

/** Where a table's rows come from: an analytics query, or rows you already have. */
export type TableDataSource =
  | {
      /** The query key to fetch the data */
      queryKey: string;
      /** The parameters to pass to the query */
      parameters: Record<string, any>;
      data?: never;
      loading?: never;
      error?: never;
    }
  | {
      /**
       * Rows to show, or an Arrow Table: the same contract as a chart's `data`. Use it for stub rows while building
       * the UI, Lakebase rows, or a result already fetched with `useAnalyticsQuery` for a chart on the same screen.
       */
      data: ChartDataInput;
      /** Show the loading state (data mode). */
      loading?: boolean;
      /** Show an error state (data mode). */
      error?: string | Error | null;
      queryKey?: never;
      parameters?: never;
    };

/**
 * Props for the TableWrapper component
 * @template TRaw - The raw data type returned by the analytics query
 * @template TProcessed - The processed data type after transformation
 */
export type TableWrapperProps<TRaw = any, TProcessed = any> = TableDataSource &
  TableWrapperOptions<TRaw, TProcessed>;

interface TableWrapperOptions<TRaw, TProcessed> {
  /**
   * Optional function to transform raw data before creating table.
   * A new function reference re-runs it and resets the table to the first page,
   * so keep it stable: define it outside the component, or rely on the React Compiler
   * (enabled in the AppKit template); without the compiler, wrap it in `useCallback`.
   */
  transformer?: (data: TRaw[]) => TProcessed[];
  /** Render function that receives the TanStack Table instance */
  children: (data: Table<TProcessed>) => React.ReactNode;
  /** Optional CSS class name for the wrapper */
  className?: string;
  /** Optional accessibility label for the wrapper */
  ariaLabel?: string;
  /** Optional test ID for the wrapper */
  testId?: string;
  /** Enable row selection with checkboxes */
  enableRowSelection?: boolean;
  /** Callback function to handle row selection changes */
  onRowSelectionChange?: (rowSelection: RowSelectionState) => void;
  /** Number of rows to display per page */
  pageSize?: number;
}

/** Props for the DataTable component: a data source (`queryKey` or `data`) plus options. */
export type DataTableProps = TableDataSource & DataTableOptions;

interface DataTableOptions {
  /** The column to filter by */
  filterColumn?: string;
  /** Optional placeholder for the filter input */
  filterPlaceholder?: string;
  /**
   * Optional function to transform data before creating table.
   * A new function reference re-runs it and resets the table to the first page,
   * so keep it stable: define it outside the component, or rely on the React Compiler
   * (enabled in the AppKit template); without the compiler, wrap it in `useCallback`.
   */
  transform?: (data: any[]) => any[];
  /** Optional labels for the DataTable component */
  labels?: DataTableLabels;
  /** Optional accessibility label for the DataTable component */
  ariaLabel?: string;
  /** Optional test ID for the DataTable component */
  testId?: string;
  /** Optional CSS class name for the DataTable component */
  className?: string;
  /** Enable row selection with checkboxes */
  enableRowSelection?: boolean;
  /** Callback function to handle row selection changes */
  onRowSelectionChange?: (rowSelection: RowSelectionState) => void;
  /** Optional children for full control mode */
  children?: (table: Table<any>) => React.ReactNode;
  /** Number of rows to display per page */
  pageSize?: number;
  /** Options for the page size selector */
  pageSizeOptions?: number[];
}

/** Labels for the DataTable component */
export interface DataTableLabels {
  /** The button text for the columns menu */
  columnsButton?: string;
  /** The text for the no results message */
  noResults?: string;
  /** The text for the rows found message */
  rowsFound?: string;
  /** The text for the previous button */
  previousButton?: string;
  /** The text for the next button */
  nextButton?: string;
  /** The text for the rows per page label */
  rowsPerPage?: string;
  /** The text for showing rows (e.g., "Showing ${from} to ${to} of ${total}") */
  showing?: string;
}
