# 003 - Clickstream implementation plan

[Design 003](003_Clickstream.md) · Base: `main` at `38c2de1e2` · Size: feature

One phase, three implementation PRs. The first makes both relays usable by any producer of the documented subset of
Analytics v1. The second removes hand-built records from the browser. Neither PR depends on the old analytics stack,
a new npm package, or changes to the collector or dashboard. The third (D7) replaces the copied handler in AppKit
apps with an opt-in plugin.

## PR 0. Document Clickstream and the app-owned relay

**Objective and decisions.** Record D1 to D6 and the two proofs below. No product or published docs changes.

**Files.** `designs/003_Clickstream.md` and `designs/003_Clickstream-plan.md` only.

**Check first.** Confirm `003` is free on `main` and in open AppKit design PRs. Verify the referenced package
exports, packer and test scripts on this base. No runtime tests for the design commit.

```sh
git ls-tree --name-only origin/main:designs
gh pr list -R databricks/appkit --state open --limit 200 --json files \
  --jq '[.[].files[].path | select(startswith("designs/"))] | unique'
git diff --check origin/main...HEAD
git diff --name-only origin/main...HEAD
```

**Expected and order.** Only designs 001 and 002 precede this reservation. The comparison lists exactly the two
paths above and no whitespace errors. PR 0 goes first. Include D3's prototype path `/_analytics/v1/logs` in the
plan gate. Merge in order. Plan approval is not authorization to publish or deploy.

**Design checks, round 1.** Compared all 28 reserved terms and five thresholds with the reader at `de19ed6e397`.
The version probe below accepted Python 3.13.5 and rejected 3.9.6 and a missing executable. With explicit headers,
`node:http` and `http.client` each sent exactly the five specified headers to a loopback listener. These local
checks do not establish runner availability, handler behavior or live ingestion.

## Phase 1. Send browser events through either backend (first usable phase)

Works when the bundled and static clients pass both local handlers, an idle import sends nothing, and both
required preview runs show the new events in Apps Analytics. Local collector results alone do not pass the phase.

Run from the repository root in a clean checkout with the Node version in `.nvmrc`, pnpm from `package.json`,
`pnpm install --frozen-lockfile` and `python3` on `PATH` for full verification. Test on Python 3.10 or newer to
include Ubuntu 22.04's system Python. This is a test baseline, not a language requirement of the relay. Use the
Apps default Python 3.11 for the preview and CI fallback. The checks below are planned, not results.
Run the common checks on each implementation PR. Reuse a build when the focused checks already ran it against
the same files. Keep evidence with the tested SHA.

```sh
pnpm build && pnpm docs:build
pnpm check:fix && pnpm -r typecheck
pnpm check && pnpm knip
git diff --check
```

Inspect the diff after generated files or fixes. Keep only changes required by that PR and rerun invalidated tests.
Use signed-off conventional commits. Do not update old PRs or add this feature to their branches.

**Mandatory preview approval and evidence for each PR**

Before uploading files, deploying or writing events, obtain explicit operator approval in the thread for the
specific non-production workspace/profile, Analytics-enrolled app, new workspace source directory and synthetic
run. Targets are TBD by the operator before each run. Use a dedicated test app with telemetry on. Confirm access
to manage the app, use the warehouse, catalog and schema, and read its configured logs table, including any prefix.
Do not change permissions or telemetry settings as part of the check. Do not use production or PR CI credentials.

For each approved run, stage only the preview app files described in that PR in `PREVIEW_SOURCE`. Verify that the
CLI profile matches the approved workspace and the app matches the target. Use a fresh revision-specific directory
`PREVIEW_PATH` without overwriting another deployment. With the approved values set, use the CLI's named-app flow:

```sh
databricks apps get "$PREVIEW_APP" --profile "$PREVIEW_PROFILE"
databricks workspace import-dir "$PREVIEW_SOURCE" "$PREVIEW_PATH" --profile "$PREVIEW_PROFILE"
databricks apps deploy "$PREVIEW_APP" --source-code-path "$PREVIEW_PATH" --profile "$PREVIEW_PROFILE"
```

Record the tested SHA, deployment ID, UTC interval, handler, HTTP status, table match and redacted Analytics
screenshots in the review evidence. Use a fresh session and a quiet interval to distinguish this run from old
traffic. Match event IDs in the table and session, name and time in Live Events. Do not publish raw payloads or
identifiers. Missing approval, unavailable access, deployment failure or missing UI evidence blocks that PR's
merge. Do not substitute a mock. Repeat affected checks after changes. The `main` release flow can start on merge.

### PR 1.1. Provide tested Node.js and Python relays for Analytics v1

**Objective.** An app owner can copy either handler and deliver Analytics records through the app's own origin.
Neither handler is installed by AppKit. **Decisions:** D2, D3. **Dependency:** PR 0 only. Merge before 1.2.

**First check: Python on both CI runners**

In `.github/workflows/ci.yml`, make `python3 --version` the first probe in `test` and
`playground-integration-test` on `linux-ubuntu-latest-untrusted-2core-8gb`. The image label and the log for
Unit Tests job `154555700243` do not establish that Python is available. Check the actual version numerically:

```sh
python3 --version && python3 -c 'import sys; sys.exit(sys.version_info < (3, 10))'
```

Handle the first probe's nonzero result explicitly. If missing or too old, use
`actions/setup-python@6d4fd22b20465ccc0f7354476588e8df7c9ca0e0` (v7.1.0) with `python-version: '3.11'`
in that job. Repeat the check unconditionally before running tests. Installation failure, a failed recheck or
an unavailable Python test host fails CI. Capture both jobs' version output on the PR, not a local substitute.
If the runner blocks installation, stop before merge and resolve the runner requirement. Do not drop Python.

**Files and implementation choices**

- `.github/workflows/ci.yml` and `CONTRIBUTING.md`: add the checks above to both jobs and document the test
  prerequisite. For local `pnpm test` without Python 3.10+, report the Python cases as skipped with an explicit
  `Install Python 3.10+ as python3 to run Clickstream relay tests` notice. Still run the Node cases. Use the same
  rule for local Playwright. Only a missing or old interpreter outside CI permits a skip, never a handler error.
- `docs/docs/clickstream.md`: use uniquely titled code blocks for the v1 action and handlers. The extracted Node
  module exports the handler and imports only Node built-ins. Show Express parsing and registration separately,
  including `onPluginsReady` with `appkit.server.extend` for already parsed bodies. In Python, expose
  `relay(content_type: str, body: bytes) -> int` with a thin WSGI wrapper for Flask or Dash. Explain how FastAPI
  can call the function from its own ASGI adapter. No drop-in support for FastAPI, Streamlit or Gradio. Cover auth,
  limits, destination, failure statuses and verification. Do not document an unreleased import in this PR.
- `tools/clickstream-fixture.ts`: extract those exact handlers to a temporary directory, rejecting missing or
  duplicate blocks. The fixture mounts the Node export on Express resolved with `createRequire` anchored to
  `packages/appkit/package.json`, not the temporary directory. Test Python through WSGI using a test server only
  locally and in CI. Use ephemeral loopback ports for both hosts and the recording collector. Set the fixture's
  endpoint to that collector only. Do not inherit workspace credentials. Close all listeners and child processes.
- `tools/clickstream-relay.test.ts`: use the existing `tools` Vitest project. Run one table of requests against
  both handlers. Use a test-only auth gate in front of the examples. Do not hand-maintain copies of the handlers.

**Tests first**

1. The test initially fails to find the examples. Once added, send independently constructed action, page-view
   and vital records to each server. Verify the Python function's status for the same inputs before testing its
   WSGI wrapper. Assert one collector POST to `/v1/logs` with original IDs, timestamps and typed attributes, no
   client resource metadata and exactly the five header names and values in the design. Compare the complete
   case-normalized wire headers, not a denylist. Include synthetic inbound sentinel headers and reject any extras
   or copied values. Use `node:http` and `http.client` so each client controls its wire headers.
2. Verify unauthorized requests stop at the host. Exercise wrong media, bad JSON, more than 64 KiB, 26 records,
   invalid shape, missing session, foreign attributes and unsupported schema. Expect the design's rejection status
   and zero collector calls. Exercise an already parsed Express body as well as the standalone mount.
3. Test missing and unsupported destinations, redirects, timeout, collector rejection and partial success, then
   recovery. Give the five-second timeout case a longer Vitest deadline. An empty or JSON success response with
   zero rejected records returns `204`. No response leaks data.

```sh
python3 --version
CI=true pnpm exec vitest run --project tools clickstream-relay
pnpm build && pnpm docs:build
rg -l 'report_exported' docs/build -g 'clickstream.md'
```

**Expected.** CI and the focused proof above run both languages without skips. The generated guide contains the
example that passed. `pnpm test` runs this suite without a build. A stock app gains no route.

**Required before PR 1.1 merges.** Follow the approval and deployment steps above with a minimal Express app
mounting the documented Node handler. From its authenticated page, POST the guide's hand-built `report_exported`
OTLP/HTTP JSON to `/_analytics/v1/logs` with a new event ID, session ID and current timestamp. Require `204`, the
matching row from the app's actual collector and that action in **Analytics > Live Events**. A `502`, an empty
dashboard or a table-only match fails the gate. Resolve transport or reader incompatibility here, before 1.2.

### PR 1.2. Ship the isolated browser import with page views, actions and Web Vitals

**Objective.** Replace manual event creation with `clickstream.init({ webVitals: true })` and
`clickstream.track("report_exported", { format: "csv" })`. **Decisions:** D1 to D6. **Dependency:** 1.1 for
both tested guide examples and the local fixture. Merge last. No browser work starts until explicit initialization.

**Files and implementation choices**

- `packages/appkit/src/clickstream/{index,events,vitals,delivery}.ts` and sibling `tests/*.test.ts`: keep the
  lifecycle at the entry, use a single typed event model and encoder, adapt the five callbacks and bound delivery.
  Reuse applicable logic and cases from #611 at `9a6897d73`, not its package, React wrapper, auto-start, pre-init
  buffer or relaxed validation. Use per-file jsdom directives in the existing `appkit` Vitest project where needed.
- `packages/appkit/{package.json,tsdown.config.ts,tsconfig.json,tsconfig.clickstream.json}`: add a separate
  browser tsdown target with ESM, one output JS file, declarations, inlined `web-vitals` and a license banner.
  Keep DOM libs out of the Node project. Exclude the browser folder there and typecheck it with the dedicated
  config in the package `typecheck` script. Preserve existing Node entry checks and avoid one build cleaning the
  other's output. Map `types` and `default` to the built files in both export maps. Only the workspace map gets
  `development` pointing to source. Do not edit `tools/dist-appkit.ts` or re-export from `index.ts` or `beta.ts`.
- `packages/appkit/package.json`, `pnpm-lock.yaml`, `NOTICE.md`: pin `web-vitals` 6.1.1 as a production dependency.
  Use existing production license and SBOM tooling. Inspect `pnpm size:compare` rather than resetting the baseline.
- `docs/docs/clickstream.md` and `docs/docs/privacy.mdx`: lead with the opt-in import and a successful export.
  Show `npm install --save-dev --save-exact @databricks/appkit` in a separate frontend build project, followed
  by the design's locked build and copy into a Python-only staging tree before upload. Do not commit generated
  JavaScript or upload the npm project. Cover SPA `page()`, path opt-in, session lifetime, Web Vitals, shutdown,
  delivery loss and verification in Analytics. Distinguish the SQL plugin and usage reporter.
- `apps/dev-playground/tests/clickstream.spec.ts`: use `tools/clickstream-fixture.ts` to serve a minimal test page
  from each host. Bundle a frontend importing the default built entry for Node with esbuild's browser target.
  For Python, copy the file using the guide's `require.resolve` command. Do not resolve either to a source alias.
  No new playground screen or template changes.
- `tools/verify-clickstream-package.ts` and `.github/workflows/ci.yml`: run the archive check after
  `pnpm pack:prerelease` in `pr-template-artifact`. Unpack the single AppKit archive under an isolated temporary
  `node_modules/@databricks/appkit`, outside the workspace. The existing `verify-bundled-patches.ts` separately
  covers actual npm and pnpm installs. Leave it unchanged.

**Tests first**

1. Prove the public subpath is absent before the change. Make the archive check resolve that exact specifier,
   typecheck a consumer with TypeScript bundler resolution, and bundle it with esbuild `platform: "browser"` and
   no external dependencies or polyfills. Inspect its metafile. Require a self-contained module with no Node,
   React, AppKit server, workspace or network dependencies. Compare the resolved file byte for byte to the tested
   `dist/clickstream/index.js`. Check the archive contains declarations, the guide and attribution. Record gzip
   size. In the workspace, check the built Node and beta entry graphs without external npm modules and confirm
   neither imports the browser client. Do not assume the unpack-only consumer has AppKit's server dependencies.
2. Cover idle, repeated init, shutdown and restart. Verify no timers, storage writes, observers or requests on
   import, no pre-init replay and one initial view. Test a stable session over reload, 30-minute expiry, blocked
   storage and malformed stored data. Keep the reader SHA `de19ed6e397` next to independent expected fixtures.
   Cover the design's reader rules: `user_count` versus `keyboard`, `api_key` versus `api_keys`, `Report Exported`
   versus `report_exported`, `/User/orders`, `/a//b`, a trailing slash, path length limits, query and fragment
   removal, private-value patterns, controls and 1,024 versus 1,025 code points. Assert invalid action rejection
   versus optional-field omission and sorted selection of the first 50 valid properties. Check the outgoing bytes,
   not just return values. No runtime or CI dependency on the reader repository.
3. Assert literal expected OTLP keys and types for all three event families. Inject all five metrics, including
   zero CLS, threshold boundaries, repeated sample IDs and unsupported browser APIs. Check `doubleValue` for
   integral measurements. Exercise UTF-8 byte and record limits, a blocked fetch, one oversized record, explicit
   flush, hide, a late metric after hide, timeout and shutdown. Confirm no unhandled rejection and no attempt to
   send outside the origin.
4. In Chromium, load the built JS on both hosts with no init first. Then initialize, export a report and flush.
   Check the recorder, not just the browser's response. Require a page view, the action and at least one real
   browser measurement such as FCP or TTFB per host. Test the copied static file with no client bundler. Verify
   a missing handler does not break the host interaction. Do not require every metric on every navigation.

```sh
pnpm exec vitest run --project appkit clickstream
CI=true pnpm exec vitest run --project tools clickstream-relay
pnpm build:notice && pnpm check:licenses
pnpm pack:prerelease
pnpm exec tsx tools/verify-clickstream-package.ts
pnpm release:sbom
rg -l 'web-vitals' NOTICE.md && rg -l 'web-vitals' packages/appkit/tmp/sbom.cdx.json
pnpm size:compare
pnpm --filter=dev-playground exec playwright install chromium
CI=true APPKIT_E2E_TEST=true DATABRICKS_WAREHOUSE_ID=e2e-mock DATABRICKS_WORKSPACE_ID=e2e-mock \
  DATABRICKS_SERVING_ENDPOINT_NAME=e2e-mock pnpm --filter=dev-playground exec playwright test \
  tests/clickstream.spec.ts --project=chromium --reporter=line
```

**Expected.** The archive consumer resolves the beta export without the monorepo. The copy and built file match.
The recorder receives v1 rows from real browser activity through both hosts. The `appkit` unit and playground
integration jobs exercise the same tests. There is no separate tarball or new route for non-adopters.

**Required before PR 1.2 merges.** Follow the approval and deployment steps above with a Python WSGI preview app
and the tested static file from the candidate archive, not the current npm release. Verify the staging tree contains
`static/clickstream.js` but no root `package.json`, npm lockfile or `node_modules`. Confirm from the deployment log
that no Node dependency install ran. Verify the browser loaded the exact candidate module by comparing its digest.

On a real page, call `init({ webVitals: true })`, trigger `report_exported` and flush after a real FCP or TTFB.
Require the page view, action and Web Vital in the app's logs table and **Analytics > Live Events**. Refresh
**Analytics > Web Vitals** for the same interval and confirm a new sample for that metric against the baseline.
Do not substitute a synthetic metric, a `204` or a generic telemetry row.

**Phase proof.** Retain both PRs' live evidence, the package version and digest, compressed browser bytes,
per-host local results and negative cases. The phase is not usable until both preview gates have passed.

### PR 1.3. Add the opt-in `clickstream()` AppKit plugin (D7)

**Objective.** `createApp({ plugins: [server(), clickstream()] })` plus `clickstream.init()` in the client, with no
copied handler. **Decisions:** D4, D7. **Dependency:** 1.2. Merge last.

**Files.**

- `packages/appkit/src/plugins/clickstream/{manifest.json,index.ts,relay.ts}` and `tests/`: beta manifest, plugin,
  and a Node-built-ins-only handler ported from the guide's Node relay. Generated `beta-exports.generated.ts` and
  `template/appkit.plugins.json` come from the build. No template code change.
- `packages/appkit/src/clickstream/{index,delivery}.ts`: the `endpoint` option and `window.__appkit__` discovery.
- `tools/clickstream-fixture.ts` and `tools/clickstream-relay.test.ts`: add an `appkit` host that mounts the
  plugin handler, and run the same table, so all three handlers accept and forward identical bytes.
- `docs/docs/plugins/clickstream.md`, `docs/docs/clickstream.md`, `docs/docs/privacy.mdx`.

**Tests first.** The shared relay table on the `appkit` host. Plugin unit cases: route mounted only with the
plugin, `413` before parsing, `403` cross-site, `429` budget, `503` and one startup warning without an endpoint,
`clientConfig`. Client cases: discovery, explicit options winning, invalid endpoint ignored.

**Required before PR 1.3 merges.** The third live check in the design, on an approved AppKit preview app.
