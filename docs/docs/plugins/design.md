---
sidebar_position: 20
---

# Design plugin

<!-- AUTO-GENERATED: stability-banner-start -->
:::warning Beta plugin
This plugin is currently **beta**. APIs may change between minor releases. Import from `@databricks/appkit/beta`. See [Plugin Stability Tiers](./stability.md).
:::
<!-- AUTO-GENERATED: stability-banner-end -->

Dev-only design pages, for building a layout before it becomes part of the real app. The plugin only runs with `NODE_ENV=development`. In any other environment it does nothing, and `/design` returns 404.

## Basic usage

```ts
import { createApp, server } from "@databricks/appkit";
import { design } from "@databricks/appkit/beta";

await createApp({
  plugins: [server(), design({ builderOrigin: "https://builder.example.com" })],
});
```

## Configuration

| Option | Type | Description |
| ------ | ---- | ----------- |
| `builderOrigin` | `string \| string[]` | Origin(s) of the app builder that embeds the app. The [design](#readiness) and [app](#app-readiness) ready messages are posted only to these origins, and `/design/__status` answers CORS for them. Must be a bare origin like `"https://builder.example.com"`; `"*"` is rejected. Defaults to the `APPKIT_DESIGN_BUILDER_ORIGIN` environment variable (one origin, or several separated by commas), so a builder's runtime can set it for a scaffolded `design()` with no options; an explicit `builderOrigin` wins. Optional: without either, no message is posted, and `/design/__status` still works. |

## Pages

| URL | File |
| --- | ---- |
| `/design` | `client/src/design/index.tsx` |
| `/design/<name>` | `client/src/design/pages/<name>.tsx` |

Each file's default export is the page, rendered on its own at full size with the app's styles (`client/src/index.css`). Unknown design paths return 404. The page names `index` and anything starting with `__` are reserved (`pages/index.tsx` would collide with `/design`, and `__status` is the plugin's own endpoint), so such files aren't served or listed. Pages hot-reload like the rest of the app. The requested page is loaded directly and other pages only when navigated to, so an unfinished draft only breaks its own URL.

When the app has `react-router` (the app template does), design pages share a router whose basename is `/design`. Links between them stay inside `/design`, and keep working when the pages are later promoted into the app's own routes:

```tsx
import { Link } from "react-router";

<Link to="/orders">Orders</Link>; // goes to /design/orders
```

Without `react-router`, each page renders on its own; link with `<a href="/design/orders">`.

```tsx
// client/src/design/index.tsx
import { Button, Card, CardContent, CardHeader, CardTitle } from "@databricks/appkit-ui/react";

export default function DesignPage() {
  return (
    <Card className="m-10 max-w-sm">
      <CardHeader>
        <CardTitle>Orders</CardTitle>
      </CardHeader>
      <CardContent>
        <Button>New order</Button>
      </CardContent>
    </Card>
  );
}
```

## Preview a typed analytics view

Use a binding to keep the query and title mounted while a draft changes. This is optional. Pages without a binding still receive no props, and `useAnalyticsQuery` without `designScope` still calls live analytics, even on a design page.

Use matching releases of `@databricks/appkit` and `@databricks/appkit-ui` that include design bindings and scoped queries. Enable `design()` for previews and `analytics()` for the live query. Use the updated template or add `msw@2.15.0` as a development dependency and update your lockfile. With pnpm 11, set `msw: false` under `allowBuilds` in `pnpm-workspace.yaml`. No browser worker is needed.

For example, suppose `config/queries/deliveries.sql` is a read-only query with no parameters and one string column, `destination`. The view needs only its typed result:

```tsx
// client/src/design/pages/deliveries.tsx
import type { UseAnalyticsQueryResult } from "@databricks/appkit-ui/react";

type Delivery = { destination: string };

export default function Deliveries({ query }: { query: UseAnalyticsQueryResult<Delivery[]> }) {
  if (query.error) return <p>{query.error}</p>;
  if (!query.data) return <p>Loading</p>;
  return <main>{query.data.map(row => row.destination).join(", ") || "No deliveries"}</main>;
}
```

The host loads the matching binding for both `/design/deliveries` and `/design/__stream/deliveries`. Import the view **as a type** so a draft edit doesn't reload the binding. With generated query types, the hook infers the row type from the query name.

```tsx
// client/src/design/bindings/deliveries.tsx
import type { ComponentProps } from "react";
import { Badge, useAnalyticsQuery } from "@databricks/appkit-ui/react";
import type { DesignBindingProps } from "@databricks/appkit-ui/react/beta";
import type Deliveries from "../pages/deliveries";

type Props = DesignBindingProps<ComponentProps<typeof Deliveries>>;
export const source = { kind: "fixture", revision: "sample" } satisfies Props["source"];

export default function Binding({ source, children }: Props) {
  const designScope = source.kind === "fixture" ? source : undefined;
  const query = useAnalyticsQuery("deliveries", undefined, { designScope });
  return (
    <>
      <header className="flex items-center gap-2">
        <h1>Deliveries</h1>
        {designScope && <Badge variant="outline">Sample data</Badge>}
      </header>
      {children({ query })}
    </>
  );
}
```

The title owner renders the badge once, including during loading, empty results and errors. If your host already owns the title, put the badge there instead. To [lock in the draft](#tsx-drafts), move the view to `design/index.tsx`, move its binding to `design/bindings/index.tsx` and update the type import to `../index`. Keep the source unchanged. To connect live data, change only `source` to `{ kind: "live" }`. Vite may reload the page for that change. In an ordinary live app, pass `useAnalyticsQuery("deliveries")` to the same view without importing the binding.

### Serve and test synthetic rows

The development server loads `server/design/fixtures.ts` only for explicit fixture requests. Register each supported revision and query as a POST handler. Use synthetic data only.

```ts
// server/design/fixtures.ts
import { getResponse, http } from "msw";

export const handlers = [
  http.post("*/design/__fixtures/sample/deliveries", () => {
    const data = [{ destination: "Lisbon" }];
    return new Response(`data: ${JSON.stringify({ type: "result", data })}\n\n`, {
      headers: { "Content-Type": "text/event-stream" },
    });
  }),
];

export function resolveFixture(request: Request) {
  return getResponse(handlers, request);
}
```

In Node component tests, register the same handlers with `setupServer(...handlers)` from `msw/node`. Listen with `onUnhandledRequest: "error"`, resolve relative fetch URLs against the test origin and close the server after the suite. Don't import the fixture module into your app's server or client entry.

- Use small, parameterless `JSON_ARRAY` queries. An empty array is a result. Missing handlers, redirects, wrong content types, malformed events and streams ending before a result fail without a live retry.
- Use a new URL-safe revision for each data change. Identical requests share a result only within a revision and a loaded copy of the hook's store, not across tabs, frames, reloads or duplicate SDK copies.
- A scope selects the transport for that hook call. It doesn't restrict other code or prevent a draft from making its own live requests. A referrer never selects fixtures.

## Mapping elements to source

In development, the dev server adds `data-source="file:line:col"` to every native JSX element, on design pages and app pages alike. A builder's element inspector can use it to map what was clicked back to the code that renders it.

## Readiness

A builder that embeds `/design` can wait until there is a real design to show, instead of revealing an empty page. `/design` is **ready** once `client/src/design/index.tsx` exists, isn't the template placeholder, and has rendered in a browser since it last changed. **`ready` needs a browser, but not a visible one**: a client has to load `/design`, and a hidden iframe is enough (nothing waits for a painted frame, and nothing looks at pixels). To wait without a browser at all, use `compiled` and `waitingFor` (below). A page that throws while rendering (in the page file or any component it uses) shows the error in place, reports it, and turns `ready` back to `false` until a render succeeds again.

### What "ready" waits for

After a successful render the page waits until it shows its real content before reporting:

- web fonts have loaded (`document.fonts.ready`);
- no `Suspense` fallback is on screen (lazy components and data that suspend);
- no `fetch` started by the page is still in flight (its data, whatever kind);
- the page's DOM hasn't changed for 300 ms (lists filling in, content appearing);
- then two animation frames, or 100 ms without any: a hidden page (a builder's preview kept out of sight) gets no animation frames, and still reports.

It never reports while the page is the template placeholder or is showing a render error. The automatic waits give up after 10 seconds, so a stream that never ends can't hold the page back forever.

### Holding readiness back: `useDesignReady`

For content the page can't detect on its own (a chart that draws on a timer, an animation, data from a source that isn't `fetch`), hold readiness back explicitly. While any mounted component passes `false`, the page isn't ready, with no time limit:

```tsx
import { useDesignReady } from "@databricks/appkit-ui/react/beta";

function TripsPerDay() {
  const { data, loading } = useAnalyticsQuery("trips_per_day", {});
  useDesignReady(!loading && data != null);
  return <LineChart data={data ?? []} />;
}
```

It also holds back [app readiness](#app-readiness) on the app's own pages in development. Elsewhere (production, tests) it does nothing, so it can stay in components that are later promoted into the app.

### Placeholder

The app template's starter page is marked as a placeholder by this export. Delete it when you write the real page:

```tsx
export const designPlaceholder = true;
```

### `GET /design/__status`

```json
{
  "ready": true,
  "compiled": true,
  "pages": [
    { "name": "index", "path": "/design", "compiled": true, "rendered": true, "errors": [], "state": "ready" },
    { "name": "orders", "path": "/design/orders", "compiled": true, "rendered": true, "errors": [{ "error": "Unhandled rejection: save failed" }], "state": "failed" }
  ],
  "app": { "entry": "/src/main.tsx", "compiled": true, "path": "/", "rendered": true, "template": false, "errors": [] }
}
```

`pages` lists every design page, index first, so a builder can show a page switcher. For each, as a browser (hidden is fine) last reported it for the file's current version:

- `rendered`: React mounted the page without a render error and it settled (see above).
- `errors`: what the page hit: its render error (caught by the page's error boundary), uncaught errors (event handlers, timers), unhandled promise rejections and Vite compile errors, each `{ "error": message }`. `null` until a browser has loaded this version of the page (unknown, not "no errors"). Errors are cleared when the page loads again or takes a hot update (also one to a component it imports): what's still wrong is reported again, so a fixed error disappears without a reload.

`app` is the same for the app's own pages (not `/design`):

- `entry`: the app's entry module, from `client/index.html`.
- `compiled`: that module and everything it imports build, checked server-side like `compiled` below (`compileError` when they don't).
- `path`: the page last reported. Each path is tracked on its own, so two tabs on different pages don't reset each other; `rendered`, `template` and `errors` are this path's.
- `rendered`: something is mounted in `#root` and the page settled (a crash outside an error boundary leaves `#root` empty: `false`, and its error is listed).
- `template`: it's the template's default home page.
- `errors`: as for `pages` (`null` until a page has loaded since the dev server started).

The status also carries:

| Field | Meaning |
| ----- | ------- |
| `compiled` | The index page and every module of the app it imports, transitively, build (compiled server-side as a browser would load them, so no browser is needed; dependencies in `node_modules` aren't recompiled). |
| `compileError` | Why it doesn't, prefixed with the failing module (`src/design/Card.tsx: ...`). |
| `waitingFor` | What `ready` is waiting on: `"index"` (no `index.tsx`), `"placeholder"` (still the template page), `"compile"` (build error), `"paint"` (no browser has rendered it yet, visible or not; the name is kept for compatibility), or `null` when ready. |
| `placeholder` | `index.tsx` is still the template placeholder. |

An agent writing the page waits for `compiled: true`; a builder that wants to reveal it loads `/design` (hidden is fine) and waits for `ready` or the `appkit:design-ready` message. To check that a page works, an agent reads `rendered` and `errors` here, for any kind of app (a game, a form, a chat, a dashboard); it never needs the preview to be visible, a resize, or a look at its pixels:

```ts
const s = await (await fetch(`${appUrl}/design/__status`)).json();
const appWorks = s.app.compiled && s.app.rendered && s.app.errors?.length === 0;
const pagesWork = s.pages.every((p) => p.rendered && p.errors?.length === 0);
```

### `appkit:design-ready` message

Once a design page is ready (see above) and again after each hot update that leaves it ready, the page posts this to `window.parent` (or `window.opener`), only to the configured `builderOrigin`s:

```ts
interface DesignReadyMessage {
  type: "appkit:design-ready";
  version: 1;
  page: string; // name of the page that painted ("index" or <name>)
  pages: { name: string; path: string }[];
}
```

```ts
// In the app builder:
window.addEventListener("message", (event) => {
  if (event.origin !== appOrigin) return;
  if (event.data?.type === "appkit:design-ready" && event.data.version === 1) {
    showDesign(event.data.pages);
  }
});
```

## App readiness

The same idea for the real app, so a builder never reveals the template's default home page. In development the plugin adds a small script to the app's own pages (not `/design`). It always reports to `/design/__status` (`app`, above); with `builderOrigin` set it also posts to the builder. Once a page has settled (the same waits as [design readiness](#what-ready-waits-for), including `useDesignReady`), and again after client-side navigation and hot updates, it posts:

```ts
interface AppReadyMessage {
  type: "appkit:app-ready";
  version: 1;
  path: string; // location.pathname of the page that is ready
}
```

This is the signal for an app that skips `/design` (e.g. one that needs no data): the builder can load the app's `/` in a hidden frame and reveal it when `appkit:app-ready` arrives. It isn't posted while nothing is mounted in `#root` (a crash), and it's sent from a hidden frame too (the final wait for a paint gives up after 100 ms, as on `/design`).

It isn't posted while an element with the `data-appkit-template-home` attribute is on screen. The app template's default home page (`HomePage` in `client/src/App.tsx`) carries it; a builder can also look for it directly. Remove the attribute, or the page, when the app gets its real home page, and the next settle (a hot update counts) posts `appkit:app-ready`.

```ts
// In the app builder:
window.addEventListener("message", (event) => {
  if (event.origin !== appOrigin) return;
  if (event.data?.type === "appkit:app-ready" && event.data.version === 1) {
    showApp(event.data.path);
  }
});
```

## TSX drafts

TSX drafts are design pages written with real appkit-ui components. The plugin only renders them; whatever writes them (an app builder) owns the prompt, the model calls, the mock data and the type-check. A builder writes:

- `client/src/design/mock.ts`: the sample data the drafts share (any module works; the pages import it as `../mock`).
- `client/src/design/pages/<name>.tsx` per draft, default-exporting the page, served at `/design/<name>`. Write a page there only once it type-checks (e.g. write elsewhere, then move it in), so a half-written file never shows. Use theme tokens (`bg-background`, `text-foreground`, ...), so drafts work in dark mode.
- After moving a page in, touch `client/src/index.css` (update its modification time). Tailwind's Vite plugin only rescans sources for classes when the stylesheet changes, so until then a new page renders without its Tailwind styles.

Each page renders in its own error boundary and posts `appkit:design-ready` once rendered. Its state is in `GET /design/__status` under `pages` (see above): `compiled` / `compileError` (built server-side, no browser needed), `rendered`, `errors`, and `state`: `compile-error`, `rendering` (builds, not rendered yet), `ready` or `failed` (a browser reported errors).

### Streaming a draft while it's written

A builder can show a draft while it's still being written, instead of only once it's finished:

- Append the page's source, as it arrives, to `client/src/design/.staging/<name>.tsx`.
- Show `/design/__stream/<name>`. The dev server keeps the latest renderable version of the staging file under the page's real module (`pages/<name>.tsx`): it closes whatever is still open at the cut (JSX tags, brackets, template literals) and stubs what the page uses that hasn't arrived yet. Components not written yet show a `DraftPlaceholder` skeleton of the right shape. Each version reaches the page as a hot update, so it fills in in place, with no reload and with its state kept.
- A version that imports `../mock` is published only once `mock.ts` exists, so it never shows without its data. What counts is the version as Vite compiles it, under the app's tsconfig. An `import type` compiles away. So does an inline `import { type T }`, unless `verbatimModuleSyntax` is set (as in the AppKit template), which keeps it as an import. So does an early cut that doesn't use the values it imports yet, which is published as usual. Until `mock.ts` exists, the page keeps its last version (or stays pending); the moment it lands, the latest version (or the finished page) is published. So write `mock.ts` first, as soon as it's complete.
- When the page type-checks, write it to `pages/<name>.tsx`: the same module then loads from disk. Deleting the staging file starts that draft over.

Every design page, streamed or not, renders through `DesignPage` (from `@databricks/appkit-ui/react/beta`; the plugin adds it, pages don't). It applies the app's theme before the first paint (`?theme=dark` or `?theme=light` on the URL, else the system setting), so a dark page never flashes light. If a render fails mid-stream, it keeps the last good frame on screen instead of a broken page, and holds readiness back until a render succeeds.

#### Page states in the DOM

A builder showing a page in a frame can read what happened from markers on the page, one state at a time:

| State | Marker | When |
| --- | --- | --- |
| pending | no `[data-design-page]` shell yet, or a shell with none of the markers below | The page hasn't loaded, or it suspended (lazy code, data) and a `Suspense` fallback shows. For `/design/__stream/<name>`: no version is published yet (a version that imports `../mock` waits for `mock.ts`). |
| rendered | `[data-design-page][data-design-rendered]` | The page committed a render without an error (set in an effect after mount). A page that renders an empty element counts: that's its own output. |
| last-good | `[data-design-last-good]` inside the shell | A render error once the page has shown: a copy of it as it was on screen when the error came (or, if a `Suspense` fallback had replaced it, as it last showed). No `data-design-rendered`. |
| error | `[data-design-error]` inside the shell, with the message | A render error before any good render, or, on a stream page, a published version that fails to load or evaluate (shown at once). No `data-design-rendered`. |

`data-design-rendered` is removed in the same commit an error (or a `Suspense` fallback) replaces the page, so a `MutationObserver` never sees it together with `[data-design-last-good]` or `[data-design-error]`. It's set again once a retry (a hot update, or the next published version) renders, or the page shows again. A thrown value that isn't an `Error` (a string, `null`) shows as its text, and an `errorFallback` that shows no text (`null`, `false`, `""`) gives way to the message.

What moves a page between them:

| From | What happens | To |
| --- | --- | --- |
| pending | The page renders (an empty page too) | rendered |
| pending | It throws while rendering, or (stream) the published version fails to load or evaluate | error |
| pending | It suspends | pending, the fallback on screen |
| pending or rendered | (stream) A version imports `../mock` before `mock.ts` exists | unchanged (pending, or the last version); once `mock.ts` lands, the latest version (or the finished page) is published |
| pending | (stream) An import fails before any version is out | pending (the server is asked again, in case a publish came before the page listened) |
| pending, the fallback on screen | It shows, or throws | rendered, or error (the fallback is never copied) |
| rendered (from its first commit) | It or an update throws, at once or later (a timer, data), also in the task it committed in | last-good: the frame on screen, that update's included |
| rendered | An update suspends | pending, the fallback on screen; then rendered, or last-good of the page if it throws |
| last-good or error | A retry (a hot update, the next publish) renders | rendered |
| last-good | The retry throws | last-good: the same copy, or the retried page if it showed first |
| error | The retry throws | error: the new message, or last-good if the retried page showed first |
| rendered | (stream) A new version is published | rendered: it arrives as a hot update, not a new import; the finished file remounts the page fresh |
| any | (stream) Versions' imports finish out of order | only the latest publish's result counts |

An error outside rendering (an event handler, a timer, a rejected promise) doesn't change the state: the page is still on screen. For `/design` pages, `/design/__status` lists it under the page's `errors`.

Lock-in is a file operation for the builder: keep the chosen page as `client/src/design/index.tsx` (`/design`, repointing `../mock` to `./mock`), or as the app's home page for apps with no data, and delete the other drafts.
