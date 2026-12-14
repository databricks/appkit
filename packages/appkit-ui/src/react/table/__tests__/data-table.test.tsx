import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { tableFromArrays } from "apache-arrow";
import { useState } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";

const mockUseAnalyticsQuery = vi.fn();

vi.mock("../../hooks/use-analytics-query", () => ({
  useAnalyticsQuery: (...args: unknown[]) => mockUseAnalyticsQuery(...args),
}));

import { DataTable } from "../data-table";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("DataTable query compatibility", () => {
  test("query mode ignores legacy extra data, loading, and error props", () => {
    mockUseAnalyticsQuery.mockReturnValue({
      data: [{ region: "query" }],
      loading: false,
      error: null,
    });
    const props = {
      queryKey: "orders",
      parameters: {},
      data: [{ region: "direct" }],
      loading: true,
      error: "ignored",
    };
    render(<DataTable {...props} />);
    expect(mockUseAnalyticsQuery).toHaveBeenCalledWith("orders", {});
    expect(screen.getByText("query")).toBeTruthy();
    expect(screen.queryByText("direct")).toBeNull();
    expect(screen.queryByText("ignored")).toBeNull();
  });
});

describe("DataTable data mode", () => {
  test("renders rows passed as data without fetching", () => {
    render(
      <DataTable
        data={[
          { region: "EMEA", orders: 12 },
          { region: "APAC", orders: 7 },
        ]}
      />,
    );
    expect(mockUseAnalyticsQuery).not.toHaveBeenCalled();
    expect(screen.getByText("EMEA")).toBeTruthy();
    expect(screen.getByText("APAC")).toBeTruthy();
  });

  test("accepts an Arrow Table", () => {
    const table = tableFromArrays({
      region: ["EMEA", "AMER"],
      orders: Int32Array.from([3, 4]),
    });
    render(<DataTable data={table} />);
    expect(screen.getByText("AMER")).toBeTruthy();
  });

  test("shows loading and error states in data mode", () => {
    const { rerender } = render(<DataTable data={[]} loading />);
    expect(screen.queryByText("No data available")).toBeNull();
    rerender(<DataTable data={[]} error="boom" />);
    expect(screen.getByText(/boom/)).toBeTruthy();
  });
});

describe("DataTable columns", () => {
  const rows = [
    { "count(1)": 3, region: "EMEA", growth_pct: 12.5, cost_center: 4521 },
  ];

  test("keeps keys that are not identifiers", () => {
    render(<DataTable data={rows} />);
    expect(screen.getByText("count(1)")).toBeTruthy();
    expect(screen.getByText("3")).toBeTruthy();
  });

  test("never formats by name: no USD for cost or growth keys", () => {
    render(<DataTable data={rows} />);
    expect(screen.getByText("12.5")).toBeTruthy();
    expect(screen.getByText("4521")).toBeTruthy();
    expect(screen.queryByText(/\$/)).toBeNull();
  });

  test("columns sets order, label, format, alignment and custom cells", () => {
    render(
      <DataTable
        data={rows}
        columns={[
          { key: "region", label: "Sales region" },
          {
            key: "growth_pct",
            label: "Growth",
            format: (v) => `${v}%`,
            align: "center",
          },
          { key: "cost_center", cell: (v) => <a href={`/cc/${v}`}>cc</a> },
        ]}
      />,
    );
    expect(screen.getByText("Sales region")).toBeTruthy();
    expect(screen.getByText("12.5%").className).toContain("text-center");
    expect(screen.getByText("cc").getAttribute("href")).toBe("/cc/4521");
    expect(screen.queryByText("count(1)")).toBeNull();
  });

  test("warns about a column key that is not in the rows", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    render(<DataTable data={rows} columns={[{ key: "regoin" }]} />);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('"regoin"'));
    warn.mockRestore();
  });
});

describe("DataTable header alignment", () => {
  test("a numeric column's header is right-aligned like its cells", () => {
    render(<DataTable data={[{ region: "EMEA", orders: 12 }]} />);
    const numericHeader = screen.getByText("Orders").closest("div");
    const textHeader = screen.getByText("Region").closest("div");
    expect(numericHeader?.className).toContain("justify-end");
    expect(textHeader?.className).toContain("justify-start");
  });
});

describe("DataTable sorting", () => {
  const rows = [
    { region: "A", orders: 1 },
    { region: "B", orders: 3 },
    { region: "C", orders: 2 },
  ];

  test.each([
    [true, ["9", "5", "1", "—", "—"]],
    [false, ["1", "5", "9", "—", "—"]],
  ])("empty numeric cells sort last with descending=%s", (desc, expected) => {
    render(
      <DataTable
        data={[
          { amount: 5 },
          { amount: null },
          { amount: 9 },
          { amount: "" },
          { amount: 1 },
        ]}
        columns={[{ key: "amount", format: "number" }]}
        defaultSort={{ key: "amount", desc }}
      />,
    );
    expect(screen.getAllByRole("cell").map((cell) => cell.textContent)).toEqual(
      expected,
    );
  });

  test("custom numeric cells receive original empty values", () => {
    const cell = vi.fn((value: unknown) => String(value));
    render(
      <DataTable
        data={[{ amount: null }, { amount: "" }, { amount: 3 }]}
        columns={[{ key: "amount", format: "number", cell }]}
      />,
    );
    expect(cell.mock.calls.map(([value]) => value)).toEqual([null, "", 3]);
  });

  test("defaultSort sorts and headers expose aria-sort", () => {
    render(
      <DataTable data={rows} defaultSort={{ key: "orders", desc: true }} />,
    );
    const cells = screen.getAllByRole("cell").map((c) => c.textContent);
    expect(cells.slice(0, 2)).toEqual(["B", "3"]);
    const headers = screen.getAllByRole("columnheader");
    expect(headers.map((h) => h.getAttribute("aria-sort"))).toEqual([
      "none",
      "descending",
    ]);
  });
});

describe("DataTable toolbar", () => {
  const rows = [
    { region: "EMEA", owner: "ana", orders: 12 },
    { region: "APAC", owner: "bo", orders: 70 },
  ];

  test("toolbar={false} hides the search box and Columns menu", () => {
    render(<DataTable data={rows} toolbar={false} />);
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByText("Columns")).toBeNull();
  });

  test("toolbar object hides one part", () => {
    render(<DataTable data={rows} toolbar={{ columns: false }} />);
    expect(screen.getByRole("textbox")).toBeTruthy();
    expect(screen.queryByText("Columns")).toBeNull();
  });

  test("search matches any column, numbers included", () => {
    render(<DataTable data={rows} />);
    const input = screen.getByRole("textbox");
    fireEvent.change(input, { target: { value: "bo" } });
    expect(screen.queryByText("EMEA")).toBeNull();
    expect(screen.getByText("APAC")).toBeTruthy();
    fireEvent.change(input, { target: { value: "12" } });
    expect(screen.getByText("EMEA")).toBeTruthy();
    expect(screen.queryByText("APAC")).toBeNull();
  });
});

describe("DataTable empty result", () => {
  test("keeps the headers from columns and shows an empty row", () => {
    render(
      <DataTable
        data={[]}
        testId="orders"
        columns={[{ key: "region" }, { key: "orders" }]}
      />,
    );
    expect(screen.getByText("Region")).toBeTruthy();
    expect(screen.getByText("Orders")).toBeTruthy();
    expect(screen.getAllByText("No results found.").length).toBeGreaterThan(0);
    expect(screen.getByTestId("orders")).toBeTruthy();
  });

  test("keeps className and testId without columns", () => {
    render(<DataTable data={[]} testId="t" className="my-table" />);
    expect(screen.getByTestId("t").className).toContain("my-table");
    expect(screen.getByText("No data available")).toBeTruthy();
  });
});

describe("DataTable column widths", () => {
  test("columns size to content unless a width is given", () => {
    render(
      <DataTable
        data={[{ region: "EMEA", note: "a very long note" }]}
        columns={[
          { key: "region", width: 120 },
          { key: "note", truncate: 80 },
        ]}
      />,
    );
    const [regionHead, noteHead] = screen.getAllByRole("columnheader");
    expect(regionHead.style.width).toBe("120px");
    expect(noteHead.style.width).toBe("");
    const note = screen.getByText("a very long note");
    expect(note.className).toContain("truncate");
    expect(note.style.maxWidth).toBe("80px");
    expect(note.getAttribute("title")).toBe("a very long note");
  });
});

describe("DataTable row events", () => {
  const rows = [
    { region: "EMEA", orders: 12 },
    { region: "APAC", orders: 70 },
  ];

  test("onRowClick receives the row, by click or Enter", () => {
    const onRowClick = vi.fn();
    render(<DataTable data={rows} onRowClick={onRowClick} />);
    const row = screen.getByText("APAC").closest("tr") as HTMLElement;
    fireEvent.click(row);
    fireEvent.keyDown(row, { key: "Enter" });
    expect(onRowClick).toHaveBeenNthCalledWith(1, rows[1]);
    expect(onRowClick).toHaveBeenNthCalledWith(2, rows[1]);
  });

  test("onSelectionChange receives the selected rows; a checkbox click is not a row click", () => {
    const onSelectionChange = vi.fn();
    const onRowClick = vi.fn();
    render(
      <DataTable
        data={rows}
        enableRowSelection
        onSelectionChange={onSelectionChange}
        onRowClick={onRowClick}
      />,
    );
    fireEvent.click(screen.getAllByLabelText("Select row")[0]);
    expect(onSelectionChange).toHaveBeenLastCalledWith([rows[0]]);
    expect(onRowClick).not.toHaveBeenCalled();
  });

  test("inline data and transform do not report another empty selection on rerender", () => {
    const onSelectionChange = vi.fn();
    function Example() {
      const [version, setVersion] = useState(0);
      return (
        <>
          <button onClick={() => setVersion(version + 1)}>Refresh</button>
          <DataTable
            data={[{ region: `region-${version}` }]}
            transform={(input) => input.map((row) => ({ ...row }))}
            enableRowSelection
            onSelectionChange={onSelectionChange}
          />
        </>
      );
    }
    render(<Example />);
    expect(onSelectionChange).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByText("Refresh"));
    expect(screen.getByText("region-1")).toBeTruthy();
    expect(onSelectionChange).toHaveBeenCalledTimes(1);
  });

  test("inline selection callback may update parent state without a loop", () => {
    const onChange = vi.fn();
    function Example() {
      const [selected, setSelected] = useState<unknown[]>([]);
      return (
        <>
          <div>Selected: {selected.length}</div>
          <DataTable
            data={rows}
            enableRowSelection
            onSelectionChange={(value) => {
              onChange(value);
              if (onChange.mock.calls.length < 5) setSelected(value);
            }}
          />
        </>
      );
    }
    render(<Example />);
    expect(onChange).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getAllByLabelText("Select row")[0]);
    expect(screen.getByText("Selected: 1")).toBeTruthy();
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  test("replacing the data clears the selection instead of keeping its positions", () => {
    const onSelectionChange = vi.fn();
    const { rerender } = render(
      <DataTable
        data={rows}
        enableRowSelection
        onSelectionChange={onSelectionChange}
      />,
    );
    fireEvent.click(screen.getAllByLabelText("Select row")[0]);
    expect(onSelectionChange).toHaveBeenLastCalledWith([rows[0]]);
    rerender(
      <DataTable
        data={[
          { region: "EMEA", orders: 5 },
          { region: "LATAM", orders: 6 },
        ]}
        enableRowSelection
        onSelectionChange={onSelectionChange}
      />,
    );
    expect(onSelectionChange).toHaveBeenLastCalledWith([]);
  });
});

describe("DataTable numeric text sorting", () => {
  test("a column of numeric text sorts by value, not as text", () => {
    render(<DataTable data={[{ v: "10.5" }, { v: "9.25" }, { v: "100" }]} />);
    fireEvent.click(screen.getByText("V").closest("button") as HTMLElement);
    const cells = screen.getAllByRole("cell").map((c) => c.textContent);
    expect(cells).toEqual(["9.25", "10.5", "100"]);
  });
});

describe("DataTable maxHeight", () => {
  test("defaults to 600 px and can be changed", () => {
    const { container, rerender } = render(<DataTable data={[{ a: 1 }]} />);
    const scroller = () =>
      container.querySelector(".overflow-y-auto") as HTMLElement;
    expect(scroller().style.maxHeight).toBe("600px");
    rerender(<DataTable data={[{ a: 1 }]} maxHeight="50vh" />);
    expect(scroller().style.maxHeight).toBe("50vh");
  });
});

describe("DataTable data source", () => {
  test("requires a query key or data, not both", () => {
    const validQuery = <DataTable queryKey="q" parameters={{}} />;
    const validData = <DataTable data={[]} />;
    // @ts-expect-error A data source is required.
    const missing = <DataTable />;
    // @ts-expect-error Query and direct data cannot be combined.
    const mixed = <DataTable queryKey="q" parameters={{}} data={[]} />;
    expect([validQuery, validData, missing, mixed]).toHaveLength(4);
  });
});
