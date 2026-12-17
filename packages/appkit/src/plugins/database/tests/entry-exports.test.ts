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
] as const)("%s is exported only from the stable entry", (name) => {
  expect(main[name]).toBeDefined();
  expect(beta).not.toHaveProperty(name);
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

test("the CLI tooling ships only at the stable subpath", () => {
  const { exports, publishConfig } = JSON.parse(
    readFileSync(new URL("../../../../package.json", import.meta.url), "utf-8"),
  );
  for (const entries of [exports, publishConfig.exports]) {
    expect(entries).toHaveProperty(["./database-tooling"]);
    expect(entries).not.toHaveProperty(["./beta/database-tooling"]);
  }
});
