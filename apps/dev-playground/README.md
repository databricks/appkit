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
# One-time: configure the app (port 8001, and a warehouse for top_pickup_zones)
cp .env.dist .env

# Start the dev server, then POST http://localhost:8001/mcp
pnpm dev

# The same tools declared in code (mcp({ tools }), toolkit(), queries())
# instead of discovered from server/mcp/:
PLAYGROUND_MCP=code pnpm dev
```

Examples to try, offline unless noted: `greet`, `counter`,
`counter_increment` / `counter_reset` (app-only, called by the `counter`
view) and `fail` run without Databricks; `whoami` and `top_pickup_zones`
need `DATABRICKS_HOST` (and a `DATABRICKS_WAREHOUSE_ID` for the latter).
Set `APPKIT_DEV_OBO=false` in `.env` to keep tool calls on the App's
identity. To render the views locally, use the MCP Apps
[basic-host](https://github.com/modelcontextprotocol/ext-apps/tree/main/examples/basic-host)
on `http://localhost:8080` (an allowed origin in development).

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
