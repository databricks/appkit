import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, test } from "vitest";

import { Badge, badgeVariants } from "../badge";

afterEach(cleanup);

describe("Badge", () => {
  test("uses the theme radius by default", () => {
    const { container } = render(<Badge>Sample data</Badge>);
    const badge = container.querySelector('[data-slot="badge"]');
    expect(badge?.className).toContain("rounded-md");
    expect(badge?.className).not.toContain("rounded-full");
  });

  test("keeps the pill shape with followTheme={false}", () => {
    const { container } = render(<Badge followTheme={false}>Sample data</Badge>);
    const badge = container.querySelector('[data-slot="badge"]');
    expect(badge?.className).toContain("rounded-full");
    expect(badge?.className).not.toContain("rounded-md");
  });

  test("badgeVariants follows the theme radius", () => {
    expect(badgeVariants()).toContain("rounded-md");
  });
});
