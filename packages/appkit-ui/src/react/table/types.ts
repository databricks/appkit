import type { RowSelectionState, Table } from "@tanstack/react-table";

interface TableWrapperBaseProps<TRaw, TProcessed> {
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

/**
 * Props for the TableWrapper component
 * @template TRaw - The raw data type returned by the analytics query
 * @template TProcessed - The processed data type after transformation
 */
export type TableWrapperProps<
  TRaw = any,
  TProcessed = any,
> = TableWrapperBaseProps<TRaw, TProcessed> &
  (
    | {
        /** The query key to fetch the data. Required unless `data` is set. */
        queryKey: string;
        /** The parameters to pass to the query. Used only when `data` is not set. */
        parameters: Record<string, any>;
        data?: never;
      }
    | {
        /** Rows to render directly. When set, no query runs. */
        data: TRaw[];
        queryKey?: never;
        parameters?: never;
      }
  );

interface DataTableBaseProps {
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

/** Props for the DataTable component */
export type DataTableProps = DataTableBaseProps &
  (
    | {
        /** The query key to fetch the data. Required unless `data` is set. */
        queryKey: string;
        /** The parameters to pass to the query. Used only when `data` is not set. */
        parameters: Record<string, any>;
        data?: never;
      }
    | {
        /** Rows to render directly, for example in an MCP view that cannot fetch. When set, no query runs. */
        data: any[];
        queryKey?: never;
        parameters?: never;
      }
  );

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
