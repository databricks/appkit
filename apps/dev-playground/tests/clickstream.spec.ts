import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { expect, test, type Page } from "@playwright/test";
import { build } from "esbuild";
import { z } from "zod";

import {
  auth,
  collector,
  hasPython,
  route,
  startHost,
  type Host,
} from "../../../tools/clickstream-fixture";

const html = `<!doctype html><title>Reports</title>
<button id="start">Initialize</button><button id="exportReport">Export</button><output></output>
<script type="module">
import {clickstream} from '/clickstream.js';
document.querySelector('#start').onclick = () => clickstream.init({webVitals:true});
document.querySelector('#exportReport').onclick = async () => {
  clickstream.track('report_exported',{format:'csv',rows:1240});
  await clickstream.flush();
  document.querySelector('output').textContent = 'Export complete';
};
</script>`;

async function script(host: Host) {
  const specifier = "@databricks/appkit/beta/clickstream";
  if (host === "python") {
    const entry = execFileSync(
      process.execPath,
      ["-p", `require.resolve('${specifier}')`],
      { encoding: "utf8" },
    ).trim();
    expect(entry).toBe(
      resolve("../../packages/appkit/dist/clickstream/index.js"),
    );
    return readFileSync(entry);
  }
  const bundle = await build({
    stdin: {
      contents: `export {clickstream} from '${specifier}';`,
      resolveDir: process.cwd(),
    },
    bundle: true,
    platform: "browser",
    format: "esm",
    metafile: true,
    write: false,
  });
  expect(Object.keys(bundle.metafile.inputs)).toContain(
    "../../packages/appkit/dist/clickstream/index.js",
  );
  return bundle.outputFiles[0].contents;
}

const envelope = z.object({
  resourceLogs: z
    .array(
      z.object({
        scopeLogs: z
          .array(
            z.object({
              logRecords: z.array(
                z.object({
                  timeUnixNano: z.string().regex(/^\d+$/),
                  eventName: z.string(),
                  attributes: z.array(
                    z.object({
                      key: z.string(),
                      value: z.record(z.string(), z.unknown()),
                    }),
                  ),
                }),
              ),
            }),
          )
          .length(1),
      }),
    )
    .length(1),
});

test("a same-origin popup starts its own session and keeps it on reload", async ({
  page,
  context,
}) => {
  await context.setExtraHTTPHeaders(auth);
  const asset = await script("node");
  const receiver = await collector();
  async function sessionFor(tab: Page) {
    const before = receiver.requests.length;
    await tab.getByRole("button", { name: "Initialize" }).click();
    await tab.getByRole("button", { name: "Export" }).click();
    await expect(tab.locator("output")).toHaveText("Export complete");
    const views = receiver.requests
      .slice(before)
      .flatMap(
        ({ body }) =>
          envelope.parse(JSON.parse(body)).resourceLogs[0].scopeLogs[0]
            .logRecords,
      )
      .filter((row) => row.eventName === "page_view");
    expect(views).toHaveLength(1);
    const session = views[0].attributes.find(
      (a) => a.key === "databricks.app.analytics.session.id",
    );
    return z.string().uuid().parse(session?.value.stringValue);
  }
  try {
    const server = await startHost("node", receiver.endpoint, {
      html,
      script: asset,
    });
    try {
      await page.goto(server.url);
      const parent = await sessionFor(page);
      const opened = page.waitForEvent("popup");
      await page.evaluate(() => {
        window.open("/", "_blank");
      });
      const popup = await opened;
      const child = await sessionFor(popup);
      expect(child).not.toBe(parent);
      await popup.reload();
      expect(await sessionFor(popup)).toBe(child);
      await page.reload();
      expect(await sessionFor(page)).toBe(parent);
    } finally {
      await server.close();
    }
  } finally {
    receiver.close();
  }
});

const python = hasPython();
for (const host of ["node", "python"] as const) {
  test(`${host}: sends browser events only after init and tolerates a missing relay`, async ({
    page,
  }) => {
    test.skip(
      host === "python" && !python,
      "Install Python 3.10+ as python3 to run Clickstream relay tests",
    );
    const asset = await script(host);
    const receiver = await collector();
    const errors: Error[] = [];
    page.on("pageerror", (error) => errors.push(error));
    await page.setExtraHTTPHeaders(auth);
    await page.emulateMedia({ reducedMotion: "reduce" });
    try {
      const server = await startHost(host, receiver.endpoint, {
        html,
        script: asset,
      });
      try {
        await page.goto(server.url);
        const button = page.getByRole("button", { name: "Export" });
        await button.click();
        await expect(page.locator("output")).toHaveText("Export complete");
        expect(await page.evaluate(() => sessionStorage.length)).toBe(0);
        expect(receiver.requests).toHaveLength(0);
        await page.getByRole("button", { name: "Initialize" }).click();
        await button.press("Enter");
        const records = () =>
          receiver.requests.flatMap(
            ({ body }) =>
              envelope.parse(JSON.parse(body)).resourceLogs[0].scopeLogs[0]
                .logRecords,
          );
        await expect
          .poll(() => records().map((r) => r.eventName), { timeout: 10000 })
          .toEqual(
            expect.arrayContaining([
              "page_view",
              "report_exported",
              expect.stringMatching(/^(fcp|ttfb)$/),
            ]),
          );
        expect(
          records().filter((row) => row.eventName === "report_exported"),
        ).toHaveLength(1);
        for (const record of records()) {
          const fields = Object.fromEntries(
            record.attributes.map((a) => [a.key, a.value]),
          );
          const prefix = "databricks.app.analytics.";
          expect(fields[prefix + "schema.version"]).toEqual({ intValue: "1" });
          expect(fields[prefix + "event.name"]).toEqual({
            stringValue: record.eventName,
          });
          expect(fields[prefix + "session.id"]).toEqual({
            stringValue: expect.any(String),
          });
          expect(fields[prefix + "page.path"]).toBeUndefined();
          if (record.eventName === "report_exported") {
            expect(fields[prefix + "properties.rows"]).toEqual({
              intValue: "1240",
            });
            expect(fields[prefix + "properties.format"]).toEqual({
              stringValue: "csv",
            });
          } else if (record.eventName !== "page_view") {
            expect(fields[prefix + "web_vital.value"]).toEqual({
              doubleValue: expect.any(Number),
            });
          }
        }
        console.log(
          host,
          records().map((r) => r.eventName),
        );
        await page.route(`**${route}`, (request) =>
          request.fulfill({ status: 404 }),
        );
        await page
          .locator("output")
          .evaluate((element) => (element.textContent = ""));
        const missing = page.waitForResponse(
          (response) =>
            response.url().endsWith(route) && response.status() === 404,
        );
        await button.click();
        await missing;
        await expect(page.locator("output")).toHaveText("Export complete");
        expect(errors).toEqual([]);
      } finally {
        await server.close();
      }
    } finally {
      receiver.close();
    }
  });
}
