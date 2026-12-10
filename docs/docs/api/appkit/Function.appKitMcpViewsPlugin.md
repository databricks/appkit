# Function: appKitMcpViewsPlugin()

```ts
function appKitMcpViewsPlugin(): Plugin$1;
```

Builds every `client/mcp/views/<name>.tsx` into a single-file
`dist/mcp/views/<name>.html` at the app root, once per client build and in
watch mode alongside the app's dev server. Add it once to the client's
`vite.config.ts`; the AppKit dev server loads that same file, so this one
line covers both.

## Returns

`Plugin$1`
