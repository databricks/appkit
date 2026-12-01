import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";

import DataTableExample from "../../table/examples/data-table.example";
import AreaExample from "../area/examples/area.example";
import BarExample from "../bar/examples/bar.example";
import HeatmapExample from "../heatmap/examples/heatmap.example";
import LineExample from "../line/examples/line.example";
import DonutExample from "../pie/examples/donut.example";
import PieExample from "../pie/examples/pie.example";
import RadarExample from "../radar/examples/radar.example";
import ScatterExample from "../scatter/examples/scatter.example";
import { installEChartsEnv } from "./helpers/echarts-env";

const examples = {
  area: AreaExample,
  bar: BarExample,
  heatmap: HeatmapExample,
  line: LineExample,
  donut: DonutExample,
  pie: PieExample,
  radar: RadarExample,
  scatter: ScatterExample,
  "data-table": DataTableExample,
};

beforeAll(() => {
  installEChartsEnv();
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("documented examples", () => {
  test("covers every chart and the table", () => {
    expect(Object.keys(examples).length).toBe(9);
  });

  test.each(Object.entries(examples))(
    "%s renders without errors or warnings",
    (_name, Example) => {
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      render(<Example />);
      expect(screen.queryByText(/Failed to render|No data/)).toBeNull();
      expect(error).not.toHaveBeenCalled();
      // jsdom has no layout, so ECharts always reports a 0x0 box; any other
      // warning (unknown key, ignored prop, mixed signs, ...) is a bad example.
      const warnings = warn.mock.calls.filter(
        ([message]) => !String(message).startsWith("[ECharts] Can't get DOM"),
      );
      expect(warnings).toEqual([]);
    },
  );
});
