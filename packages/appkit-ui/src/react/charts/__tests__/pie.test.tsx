import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";

import { PieChart } from "../pie";
import { installEChartsEnv } from "./helpers/echarts-env";

beforeAll(() => installEChartsEnv());
afterEach(() => cleanup());

describe("negative values (PIE-01)", () => {
  test("show an error instead of dropping the slice", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { getByRole } = render(
      <PieChart
        data={[
          { seg: "A", v: 60 },
          { seg: "B", v: -20 },
          { seg: "C", v: 40 },
        ]}
        xKey="seg"
        yKey="v"
      />,
    );
    expect(getByRole("alert").textContent).toContain("negative");
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });
});
