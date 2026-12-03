import type { RowSelectionState, Table } from "@tanstack/react-table";

import type { ChartDataInput } from "../charts/types";

/** How a column's cells are formatted when no `cell` renderer is given. */
export type DataTableColumnFormat =
  | "number"
  | "text"
  | "boolean"
  | "date"
  | "timestamp"
  | "json";

/** One column of a DataTable. Columns are shown in the order given. */
export interface DataTableColumn<TRow = any> {
  /** Row key to read. Any key works, including ones like `count(1)`. */
  key: string;
  /** Header text. Defaults to the key in Title Case (or the key as written when it is not an identifier). */
  label?: string;
  /** Cell format, or a function returning the cell text. Defaults to the type inferred from the values. */
  format?: DataTableColumnFormat | ((value: unknown, row: TRow) => string);
  /** Text alignment. Defaults to right for numbers, left otherwise. */
  align?: "left" | "center" | "right";
  /** Column width in pixels. Without it the column sizes to its content. */
  width?: number;
  /**
   * Cut long text to one line with an ellipsis; the full text is in the tooltip. `true` caps the cell at 240 px,
   * a number at that many pixels.
   */
  truncate?: boolean | number;
  /** Custom cell content (links, badges, actions). Overrides `format`. */
  cell?: (value: unknown, row: TRow) => React.ReactNode;
}

/**
 * Where a table's rows come from: an analytics query, or rows you already have.
 * If both are provided, `queryKey` takes precedence; query mode ignores `loading` and `error`.
 */
export type TableDataSource =
  | {
      /** The query key to fetch the data */
      queryKey: string;
      /** The parameters to pass to the query. Optional, as on charts. */
      parameters?: Record<string, any>;
      /** Show the loading state in data mode; ignored in query mode. */
      loading?: boolean;
      /** Show an error in data mode; ignored in query mode. */
      error?: string | Error | null;
      data?: never;
    }
  | {
      /**
       * Rows to show, or an Arrow Table: the same contract as a chart's `data`. Use it for stub rows while building
       * the UI, Lakebase rows, or a result already fetched with `useAnalyticsQuery` for a chart on the same screen.
       */
      data: ChartDataInput;
      /** Show the loading state in data mode; ignored in query mode. */
      loading?: boolean;
      /** Show an error in data mode; ignored in query mode. */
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

/** Initial sort of a table. */
export interface DataTableSort {
  /** Column key to sort by. */
  key: string;
  /** Sort descending. @default false */
  desc?: boolean;
}

interface TableWrapperOptions<TRaw, TProcessed> {
  /** Initial sort. */
  defaultSort?: DataTableSort;
  /** Columns to show, in order. Defaults to every key of the first row. */
  columns?: DataTableColumn<TProcessed>[];
  /**
   * Optional function to transform raw data before creating table (rows in, rows out).
   * An inline function is fine: when it returns the same rows the table keeps its page and columns.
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
  /** Called with the selected rows whenever the selection changes */
  onSelectionChange?: (rows: TProcessed[]) => void;
  /** Number of rows to display per page */
  pageSize?: number;
}

/**
 * Legacy query-mode DataTable props.
 * @deprecated Use `DataTableInputProps` to describe either data or query mode.
 */
export interface DataTableProps extends DataTableOptions {
  /** The query key to fetch the data. */
  queryKey: string;
  /** The parameters to pass to the query. */
  parameters: Record<string, any>;
}

/**
 * DataTable props for query mode or data mode. `React.ComponentProps<typeof DataTable>`
 * retains the legacy query-only shape for compatibility.
 */
export type DataTableInputProps = TableDataSource & DataTableOptions;

interface DataTableOptions {
  /** Initial sort, e.g. `{ key: "revenue", desc: true }`. Headers show the direction and set `aria-sort`. */
  defaultSort?: DataTableSort;
  /**
   * Columns to show, in order, with label, format, alignment, width and custom cell content.
   * Defaults to every key of the first row with the format inferred from the values.
   */
  columns?: DataTableColumn[];
  /**
   * The toolbar above the table: a search box and a Columns menu. `false` hides it; an object hides either part.
   * @default true
   */
  toolbar?: boolean | { search?: boolean; columns?: boolean };
  /** Filter only this column. Without it, the search box matches any column. */
  filterColumn?: string;
  /** Optional placeholder for the filter input */
  filterPlaceholder?: string;
  /**
   * Optional function to transform data before creating table (rows in, rows out).
   * An inline function is fine: when it returns the same rows the table keeps its page and columns.
   */
  transform?: (data: any[]) => any[];
  /** Same as `transform`, under the name charts use. */
  transformer?: (data: any[]) => any[];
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
  /** Callback function to handle row selection changes (TanStack index map; prefer `onSelectionChange`) */
  onRowSelectionChange?: (rowSelection: RowSelectionState) => void;
  /**
   * Called with the selected rows themselves whenever the selection changes. Needs `enableRowSelection`.
   * Rows are selected by position, so a new `data` array clears the selection. Memoize `data` to keep it across renders.
   */
  onSelectionChange?: (rows: any[]) => void;
  /** Called with the row when a row is clicked, or activated with Enter. Rows become focusable. */
  onRowClick?: (row: any) => void;
  /** Optional children for full control mode */
  children?: (table: Table<any>) => React.ReactNode;
  /** Number of rows to display per page */
  pageSize?: number;
  /**
   * Height at which the table body scrolls (pixels or a CSS length), with the header kept in view.
   * @default 600
   */
  maxHeight?: number | string;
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
