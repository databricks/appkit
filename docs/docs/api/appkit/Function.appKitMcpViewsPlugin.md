# Function: appKitMcpViewsPlugin()

```ts
function appKitMcpViewsPlugin(): Plugin$1;
```

Builds every `client/mcp/views/<name>.tsx` into a single-file
`dist/mcp/views/<name>.html` at the app root, once per client build, and in
dev again whenever a file the view is built from changes. Add it once to the
client's `vite.config.ts`; the AppKit dev server loads that same file, so
this one line covers both.

## Returns

`Plugin$1`
