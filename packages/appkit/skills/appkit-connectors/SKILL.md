---
name: appkit-connectors
description: Build AppKit screens that use a viewer's GitHub, Google Drive, Gmail, Google Calendar or other managed connector. Use for repository browsers, file pickers, inboxes and sign-in flows.
---

# Build with the viewer's connectors

Pick the smallest set of reads that answers the request. For “build a GitHub repo browser”, use repository search and directory browsing. Add pull requests only if the user asks for them.

1. Check the installed server and UI packages for the beta exports below. Keep the existing app and server plugins. In the app configuration, request user authorization for `ai-gateway`. Confirm the workspace offers the managed service. A manifest declares a scope but cannot grant it.
2. After a package upgrade, refresh the manifest with `pnpm exec appkit plugin sync --write`. In a CLI-managed project, run `pnpm exec appkit plugin add github --auth-mode obo --yes` for GitHub and verify the bundle requests `ai-gateway`. In a hosted builder that manages app scopes, edit the existing server plugin list directly. Configure the provider once. Use the same camelCase name with `useConnector` in React. See the [working patterns](./patterns.md) for inputs, sign-in and per-provider details.
3. Keep results in the current viewer's component state. Never put credentials, provider responses or sign-in URLs in logs, shared stores, query strings or fixtures. Clear the view on account change. Render files and messages as text.
4. Test with made-up rows. Do not start sign-in or fetch private content during generation, at startup or on page mount. Give the viewer a direct action for each read. Confirm that returning from sign-in rechecks only availability. Check the empty, cancelled, missing identity, denied and unavailable states.

Use the built-in routes for a normal screen. For a custom server handler, use `appkit.asUser(req)` and keep the operation fixed on the server. Never take an MCP endpoint, tool name, output schema or token from the browser. Do not substitute the author or service principal when the viewer is missing.
