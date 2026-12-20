import { readFileSync } from "node:fs";

import { expect, test, vi } from "vitest";

import * as beta from "../../../beta";
import * as main from "../../../index";
import { LakebasePlugin } from "../../lakebase/lakebase";

test.each([
  "database",
  "defineSchema",
  "defineOperation",
  "definePolicy",
  "id",
  "text",
  "fk",
] as const)(
  "%s has the same identity on the stable and beta entries",
  (name) => {
    expect(main[name]).toBeDefined();
    expect(beta[name]).toBe(main[name]);
  },
);

test("registering both Postgres plugins warns and does not reject startup", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  // No Databricks credentials in unit tests, so startup fails later, in auth.
  // The conflict itself must not be what stops it.
  await expect(
    main.createApp({ plugins: [main.database(), main.lakebase()] }),
  ).rejects.not.toThrow(/Choose one Postgres plugin/);
  expect(warn.mock.calls.flat().join(" ")).toContain("Postgres resource");
});

test("the deprecated pool plugin remains available to existing apps", () => {
  expect(main.lakebase().name).toBe("lakebase");
  expect(LakebasePlugin.manifest).toMatchObject({ deprecated: true });
});

test("the beta tooling path aliases the stable entry in development and published packages", () => {
  const { exports, publishConfig } = JSON.parse(
    readFileSync(new URL("../../../../package.json", import.meta.url), "utf-8"),
  );
  for (const entries of [exports, publishConfig.exports]) {
    expect(entries).toHaveProperty(["./database-tooling"]);
    expect(entries["./beta/database-tooling"]).toEqual(
      entries["./database-tooling"],
    );
  }
});
