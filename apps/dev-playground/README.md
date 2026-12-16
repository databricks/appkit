# Dev Playground

Test application showing AppKit capabilities including analytics dashboards, SSE streaming, telemetry, and data visualization.

## Development

```bash
# Start development server
pnpm dev

# Build for production
pnpm build

# Start production server
pnpm start:local
```

## MCP

The server exposes an MCP server on `POST /mcp` (`server/mcp/`: `mcp.md`
frontmatter plus one `tool()` per file in `tools/`), with MCP App views in
`client/mcp/views/`. See `docs/docs/plugins/mcp.md` for the API.

```bash
# One-time: configure the app (DATABRICKS_HOST, port 8001, a warehouse for top_pickup_zones)
cp .env.dist .env

# Start the dev server, then POST http://localhost:8001/mcp
pnpm dev

# The same tools declared in code (mcp({ tools }), toolkit(), queries())
# instead of discovered from server/mcp/:
PLAYGROUND_MCP=code pnpm dev
```

The app signs in to `DATABRICKS_HOST` at startup. After that, `greet`,
`counter`, `counter_increment` / `counter_reset` (app-only, called by the
`counter` view) and `fail` make no Databricks calls; `top_pickup_zones`
also needs a `DATABRICKS_WAREHOUSE_ID`.
Set `APPKIT_DEV_OBO=false` in `.env`: no request is then signed in as a
user, so tools that run as the user (`whoami`, `genie.*`, `taxi.*`,
`files.public_read.*`, `query.untagged_apps`) fall back to the App's identity
(locally, your own credentials). Send `x-forwarded-access-token` and
`x-forwarded-user` with a request (not possible from a browser host such as
basic-host) to call them as a user. `files.public_read.list` needs
`DATABRICKS_VOLUME_PUBLIC_READ` set to a volume path. With dev OBO
off, the dev server (on `0.0.0.0`) no longer refuses tokenless requests from
other machines, so also set `FLASK_RUN_HOST=127.0.0.1`; a page in your own
browser can still reach `localhost`, so run it only while you test. To render the views
locally, use the MCP Apps
[basic-host](https://github.com/modelcontextprotocol/ext-apps/tree/main/examples/basic-host)
on `http://localhost:8080`; start the dev server with
`MCP_ALLOWED_ORIGINS=http://localhost:8080` so it accepts basic-host's
cross-origin calls (development only). The
`/pickup-zones` page renders the same component as the `top_pickup_zones`
view, fed from `useAnalyticsQuery` instead.

## Integration Tests

Integration tests use Playwright to verify the application works correctly with mocked backend responses.

**Note:** These are frontend-only integration tests. API calls are intercepted at the browser level and return mock data, so the AppKit backend plugins are not tested. They focus on verifying UI behavior, navigation, data rendering, and client-side interactions.

### Running Tests

```bash
# Run all integration tests
pnpm test:integration

# Run tests with interactive UI mode (for debugging)
pnpm test:integration:ui

# Run tests in headed mode (see the browser)
pnpm test:integration:headed

# Run a specific test file
npx playwright test tests/smoke.spec.ts

# Run tests matching a pattern
npx playwright test -g "analytics"
```
