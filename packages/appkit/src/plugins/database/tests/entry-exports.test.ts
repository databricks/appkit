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
] as const)("%s graduates without breaking beta imports", (name) => {
  expect(main[name]).toBeDefined();
  expect(main[name]).toBe(beta[name]);
});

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

test("the CLI tooling has a stable entry and keeps the beta path as an alias", () => {
  const { publishConfig } = JSON.parse(
    readFileSync(new URL("../../../../package.json", import.meta.url), "utf-8"),
  );
  expect(publishConfig.exports["./database-tooling"]).toBe(
    publishConfig.exports["./beta/database-tooling"],
  );
});
