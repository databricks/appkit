import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test } from "vitest";

import { CHART_MIN_HEIGHT, chartSizeStyle } from "../constants";
import { ChartWrapper } from "../wrapper";

afterEach(cleanup);

describe("chartSizeStyle", () => {
  test("fills the parent by default, never below the minimum", () => {
    expect(chartSizeStyle()).toEqual({
      height: "100%",
      minHeight: CHART_MIN_HEIGHT,
    });
  });

  test("an explicit height wins", () => {
    expect(chartSizeStyle(208)).toEqual({ height: 208 });
  });
});

describe("ChartWrapper sizing", () => {
  test("its box fills the parent by default", () => {
    render(
      <ChartWrapper data={[{ a: 1 }]} testId="w">
        {() => <span>chart</span>}
      </ChartWrapper>,
    );
    const box = screen.getByTestId("w");
    expect(box.style.height).toBe("100%");
    expect(box.style.minHeight).toBe(`${CHART_MIN_HEIGHT}px`);
  });

  test("and is exactly `height` tall when given", () => {
    render(
      <ChartWrapper data={[{ a: 1 }]} testId="w" height={208}>
        {() => <span>chart</span>}
      </ChartWrapper>,
    );
    const box = screen.getByTestId("w");
    expect(box.style.height).toBe("208px");
    expect(box.style.minHeight).toBe("");
  });
});

describe("className heights and v3 default height (C11)", () => {
  test("a className height leaves no inline height to override it", () => {
    render(
      <ChartWrapper data={[{ a: 1 }]} testId="w" className="h-[400px]">
        {() => <span>chart</span>}
      </ChartWrapper>,
    );
    const box = screen.getByTestId("w");
    expect(box.style.height).toBe("");
    expect(box.style.minHeight).not.toBe("");
  });

  test.each([
    "md:h-96",
    "size-80",
    "rounded h-[18rem] p-2",
    "h-full",
    "h-auto",
  ])(
    "%s is a className height: no inline height, but the minimum stays",
    (className) => {
      expect(chartSizeStyle(undefined, { className })).toEqual({
        minHeight: CHART_MIN_HEIGHT,
      });
    },
  );

  test.each(["min-h-[200px]", "max-h-96", "rounded p-2"])(
    "%s does not",
    (className) => {
      expect(chartSizeStyle(undefined, { className })).toEqual({
        height: "100%",
        minHeight: CHART_MIN_HEIGHT,
      });
    },
  );

  test("v3 takes 300 px when the parent has no height", () => {
    render(
      <ChartWrapper data={[{ a: 1 }]} testId="w" defaults="v3">
        {() => <span>chart</span>}
      </ChartWrapper>,
    );
    const box = screen.getByTestId("w");
    expect(box.style.height).toBe("100%");
    expect(box.style.minHeight).toBe("300px");
  });

  test("an explicit height still wins with v3", () => {
    expect(chartSizeStyle(208, { defaults: "v3" })).toEqual({ height: 208 });
  });
});

describe("states keep the chart box (C26)", () => {
  test("an empty result keeps the height", () => {
    render(
      <ChartWrapper data={[]} testId="w" height={300}>
        {() => <span>chart</span>}
      </ChartWrapper>,
    );
    const box = screen.getByTestId("w");
    expect(box.style.height).toBe("300px");
    expect(box.textContent).toContain("No data available");
  });

  test("data mode shows loading in the chart box", () => {
    render(
      <ChartWrapper data={[]} loading testId="w" height={300}>
        {() => <span>chart</span>}
      </ChartWrapper>,
    );
    const box = screen.getByTestId("w");
    expect(box.style.height).toBe("300px");
    expect(box.textContent).not.toContain("No data available");
    expect(box.querySelector(".animate-pulse")).not.toBeNull();
  });

  test("data mode shows an error in the chart box", () => {
    render(
      <ChartWrapper
        data={[{ a: 1 }]}
        error={new Error("warehouse is down")}
        testId="w"
        height={240}
      >
        {() => <span>chart</span>}
      </ChartWrapper>,
    );
    const box = screen.getByTestId("w");
    expect(box.style.height).toBe("240px");
    expect(box.textContent).toContain("warehouse is down");
  });
});
