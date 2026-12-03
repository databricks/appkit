import { flexRender } from "@tanstack/react-table";
import { ChevronDown } from "lucide-react";

import { formatFieldLabel } from "../lib/format";
import { Button } from "../ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu";
import { Input } from "../ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "../ui/table";
import { TableWrapper } from "./table-wrapper";
import type {
  DataTableInputProps,
  DataTableLabels,
  DataTableProps,
  TableDataSource,
} from "./types";

/**
 * Production-ready data table with automatic data fetching and state management
 *
 * **Use when:** readers need the exact records (detail rows, a top N with a link column).
 *
 * **Not when:** one number (a KPI tile) or a trend (a chart). On a dashboard, pick at most 8 columns with `columns`.
 *
 * **Rows:** detail rows with aliased snake_case columns; pass `queryKey` or `data`.
 *
 * **Gotchas:** formats come from the values, so cast in SQL what should read as a number, and use `columns` for
 * labels, money and percent formats, widths and link cells.
 *
 * Features:
 *  - Automatic column generation from data structure
 *  - Integrated with useAnalyticsQuery for data fetching
 *  - Built-in loading, error, and empty states
 *  - Dynamic filtering, sorting and pagination
 *  - Column visibility controls
 *  - Responsive design
 *  - Supports opinionated mode (auto columns) and full-control mode (`children(table)`)
 *
 * In opinionated mode the columns are `columns` when given, otherwise every key of the first row, headed by the key
 * in Title Case (a key such as `count(1)` is shown as written). Cells are formatted by the column's type, inferred from all
 * of its values and never from its name: numbers (and numeric text such as DECIMAL strings) are right-aligned at full
 * precision, with separators above four digits; text with a leading zero ("02134") stays text; booleans show as
 * true/false; timestamps as `YYYY-MM-DD HH:MM:SS`; objects as JSON; null and empty values as a dash.
 *
 * @param props - Props for the DataTable component
 * @param props.queryKey - The query key to fetch the data
 * @param props.parameters - The parameters to pass to the query (optional)
 * @param props.filterColumn - The column to filter by
 * @param props.filterPlaceholder - The placeholder for the filter input
 * @param props.children - Optional children for full control mode
 * @returns - The rendered data table component
 *
 * @example
 * // Opinionated mode
 * <DataTable
 *  queryKey="users-list"
 *  parameters={{ status: "active" }}
 *  filterColumn="email"
 *  filterPlaceholder="Filter by email..."
 * />
 * @example
 * // Data mode: rows you already have (stub rows, Lakebase rows, or a result shared with a chart)
 * <DataTable data={rows} />
 * @example
 * // full control mode
 * <DataTable queryKey="users-list" parameters={{ status: "active" }}>
 *   {(table) => (
 *     <div>
 *       <h2>Custom Table UI</h2>
 *       {table.getRowModel().rows.map(row => (
 *         <div key={row.id}>{row.original.name}</div>
 *       ))}
 *     </div>
 *   )}
 * </DataTable>
 */
export function DataTable(props: DataTableInputProps): React.JSX.Element;
export function DataTable(props: DataTableProps): React.JSX.Element;
export function DataTable(props: DataTableInputProps) {
  const {
    filterColumn,
    filterPlaceholder,
    transform,
    transformer,
    labels,
    ariaLabel,
    testId,
    className,
    enableRowSelection,
    onRowSelectionChange,
    onSelectionChange,
    onRowClick,
    columns,
    defaultSort,
    toolbar = true,
    maxHeight,
    children,
    pageSize = 10,
    pageSizeOptions = [10, 25, 50, 100],
  } = props;

  const defaultLabels: Required<DataTableLabels> = {
    columnsButton: "Columns",
    noResults: "No results found.",
    rowsFound: `\${count} row(s) found`,
    previousButton: "Previous",
    nextButton: "Next",
    rowsPerPage: "Rows per page",
    showing: `Showing \${from} to \${to} of \${total}`,
  };

  const finalLabels = { ...defaultLabels, ...labels };

  return (
    <TableWrapper
      {...dataSource(props)}
      ariaLabel={ariaLabel}
      testId={testId}
      className={className}
      transformer={transform ?? transformer}
      columns={columns}
      defaultSort={defaultSort}
      enableRowSelection={enableRowSelection}
      onRowSelectionChange={onRowSelectionChange}
      onSelectionChange={onSelectionChange}
      pageSize={pageSize}
    >
      {(table) => {
        if (children) {
          return children(table);
        }

        const showSearch =
          toolbar !== false && (toolbar === true || toolbar.search !== false);
        const showColumnsMenu =
          toolbar !== false && (toolbar === true || toolbar.columns !== false);
        // With `filterColumn`, the input filters that column; otherwise it searches every column.
        const filterTarget = filterColumn
          ? table.getColumn(filterColumn)
          : undefined;
        const searchValue = filterTarget
          ? ((filterTarget.getFilterValue() as string) ?? "")
          : ((table.getState().globalFilter as string) ?? "");
        const setSearchValue = (value: string) =>
          filterTarget
            ? filterTarget.setFilterValue(value)
            : table.setGlobalFilter(value);

        const totalRows = table.getFilteredRowModel().rows.length;
        const currentPage = table.getState().pagination.pageIndex + 1;
        const currentPageSize = table.getState().pagination.pageSize;
        const fromRow =
          totalRows === 0 ? 0 : (currentPage - 1) * currentPageSize + 1;
        const toRow = Math.min(currentPage * currentPageSize, totalRows);

        return (
          <div className="w-full">
            {(showSearch || showColumnsMenu) && (
              <div className="flex items-center py-4 gap-2">
                {showSearch && (
                  <Input
                    placeholder={
                      filterPlaceholder ||
                      (filterColumn
                        ? `Filter by ${formatFieldLabel(filterColumn)}...`
                        : "Search...")
                    }
                    aria-label={filterPlaceholder || "Search rows"}
                    value={searchValue}
                    onChange={(event) => setSearchValue(event.target.value)}
                    className="max-w-sm"
                  />
                )}
                {showColumnsMenu && (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button variant="outline" className="ml-auto">
                        {finalLabels.columnsButton}{" "}
                        <ChevronDown className="ml-2 h-4 w-4" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      {table
                        .getAllColumns()
                        .filter((column) => column.getCanHide())
                        .map((column) => {
                          return (
                            <DropdownMenuCheckboxItem
                              key={column.id}
                              checked={column.getIsVisible()}
                              onCheckedChange={(value) =>
                                column.toggleVisibility(!!value)
                              }
                            >
                              {(column.columnDef.meta as { label?: string })
                                ?.label ?? formatFieldLabel(column.id)}
                            </DropdownMenuCheckboxItem>
                          );
                        })}
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
              </div>
            )}
            <div className="overflow-hidden rounded-md border border-border">
              <div
                className="overflow-y-auto"
                style={{ maxHeight: maxHeight ?? 600 }}
              >
                <Table>
                  <TableHeader className="sticky top-0 bg-background z-10">
                    {table.getHeaderGroups().map((headerGroup) => (
                      <TableRow key={headerGroup.id}>
                        {headerGroup.headers.map((header) => {
                          const isSelectColumn = header.column.id === "select";
                          const sorted = header.column.getIsSorted();
                          return (
                            <TableHead
                              key={header.id}
                              aria-sort={
                                !header.column.getCanSort()
                                  ? undefined
                                  : sorted === "asc"
                                    ? "ascending"
                                    : sorted === "desc"
                                      ? "descending"
                                      : "none"
                              }
                              style={{
                                // Only an explicit width is fixed; other columns size to their content.
                                width: explicitWidth(header.column),
                                position: "relative",
                              }}
                              className={
                                isSelectColumn ? "w-[40px] p-0" : undefined
                              }
                            >
                              {header.isPlaceholder
                                ? null
                                : flexRender(
                                    header.column.columnDef.header,
                                    header.getContext(),
                                  )}
                            </TableHead>
                          );
                        })}
                      </TableRow>
                    ))}
                  </TableHeader>
                  <TableBody>
                    {table.getRowModel().rows?.length ? (
                      table.getRowModel().rows.map((row) => (
                        <TableRow
                          key={row.id}
                          data-state={row.getIsSelected() && "selected"}
                          {...(onRowClick
                            ? {
                                tabIndex: 0,
                                className: "cursor-pointer",
                                onClick: (event: React.MouseEvent) => {
                                  if (isControlTarget(event.target)) return;
                                  onRowClick(row.original);
                                },
                                onKeyDown: (event: React.KeyboardEvent) => {
                                  if (
                                    event.key === "Enter" &&
                                    event.target === event.currentTarget
                                  ) {
                                    onRowClick(row.original);
                                  }
                                },
                              }
                            : {})}
                        >
                          {row.getVisibleCells().map((cell) => {
                            const isSelectColumn = cell.column.id === "select";
                            return (
                              <TableCell
                                key={cell.id}
                                style={{
                                  width: explicitWidth(cell.column),
                                }}
                                className={
                                  isSelectColumn ? "w-[40px] p-0" : undefined
                                }
                              >
                                {flexRender(
                                  cell.column.columnDef.cell,
                                  cell.getContext(),
                                )}
                              </TableCell>
                            );
                          })}
                        </TableRow>
                      ))
                    ) : (
                      <TableRow>
                        <TableCell
                          colSpan={table.getAllColumns().length}
                          className="h-24 text-center"
                        >
                          {finalLabels.noResults}
                        </TableCell>
                      </TableRow>
                    )}
                  </TableBody>
                </Table>
              </div>
            </div>
            {/* On mobile, flex-col-reverse places pagination buttons above the info row for easier thumb access */}
            <div className="flex flex-col-reverse sm:flex-row items-start sm:items-center justify-between gap-3 py-4">
              <div className="flex flex-wrap items-center gap-3 sm:gap-6">
                <div className="text-foreground text-sm">
                  {totalRows > 0
                    ? finalLabels.showing
                        .replace(`\${from}`, fromRow.toString())
                        .replace(`\${to}`, toRow.toString())
                        .replace(`\${total}`, totalRows.toString())
                    : finalLabels.noResults}
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-sm text-foreground">
                    {finalLabels.rowsPerPage}
                  </span>
                  <Select
                    value={currentPageSize.toString()}
                    onValueChange={(value) => {
                      table.setPageSize(Number(value));
                    }}
                  >
                    <SelectTrigger className="w-[70px]">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {pageSizeOptions.map((size) => (
                        <SelectItem key={size} value={size.toString()}>
                          {size}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <div className="space-x-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => table.previousPage()}
                  disabled={!table.getCanPreviousPage()}
                >
                  {finalLabels.previousButton}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => table.nextPage()}
                  disabled={!table.getCanNextPage()}
                >
                  {finalLabels.nextButton}
                </Button>
              </div>
            </div>
          </div>
        );
      }}
    </TableWrapper>
  );
}

function dataSource(props: DataTableInputProps): TableDataSource {
  if (props.queryKey !== undefined) {
    return { queryKey: props.queryKey, parameters: props.parameters };
  }
  return { data: props.data, loading: props.loading, error: props.error };
}

function explicitWidth(column: {
  columnDef: { meta?: unknown };
}): number | undefined {
  // TanStack fills `size` with 150 for every column, so read the width the caller set.
  return (column.columnDef.meta as { width?: number } | undefined)?.width;
}

/** A click on a checkbox, button or link inside the row is not a row click. */
function isControlTarget(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    target.closest('button, a, input, [role="checkbox"]') !== null
  );
}
