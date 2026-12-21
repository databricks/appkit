import {
  act,
  cleanup,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { http } from "msw";
import { setupServer } from "msw/node";
import * as react from "react";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
  vi,
} from "vitest";

import { entryModule } from "../../../../../appkit/src/plugins/design/vite-plugin";
import { DesignPage } from "../../design-page";
import { resetAnalyticsRequestStore } from "../analytics-request-store";
import { useAnalyticsQuery } from "../use-analytics-query";
import * as hmr from "../use-query-hmr";
import Binding, { source } from "./design-analytics/bindings/deliveries";
import { handlers, resolveFixture, stream } from "./design-analytics/fixtures";
import Deliveries from "./design-analytics/pages/deliveries";

const live = "/api/analytics/query/deliveries";
const fixtures = "/design/__fixtures";
const server = setupServer(
  ...handlers,
  http.post(
    `*${fixtures}/:revision/deliveries`,
    () => new Response(null, { status: 404 }),
  ),
  http.post(`*${live}`, () =>
    stream('data: {"type":"result","data":[{"destination":"Live Tokyo"}]}\n\n'),
  ),
);
const requests: string[] = [];
beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
beforeEach(() => {
  const intercepted = fetch;
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
    requests.push(url);
    return intercepted(new URL(url, location.href), init);
  });
});
afterEach(() => {
  cleanup();
  resetAnalyticsRequestStore();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  server.resetHandlers();
  requests.length = 0;
});
afterAll(() => server.close());

function Preview({
  revision,
  generation = 0,
}: {
  revision?: string;
  generation?: number;
}) {
  return (
    <Binding
      source={revision ? { kind: "fixture", revision } : { kind: "live" }}
    >
      {(props) => <Deliveries key={generation} {...props} />}
    </Binding>
  );
}

test("the preview resolver answers the selected fixture but never claims the live URL", async () => {
  const post = (path: string) =>
    new Request(new URL(path, location.href), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ format: "JSON_ARRAY" }),
    });
  const response = await resolveFixture(
    post(`${fixtures}/${source.revision}/deliveries`),
  );
  expect(await response?.text()).toContain("Sample Lisbon");
  expect(await resolveFixture(post(live))).toBeUndefined();
});

test("two revisions and a live control share only within their own source", async () => {
  vi.spyOn(document, "referrer", "get").mockReturnValue(
    "http://localhost/design/deliveries",
  );
  render(
    <>
      <Preview revision="sample" />
      <Preview revision="second" />
      <Preview />
      <Preview revision="sample" />
    </>,
  );
  await waitFor(() =>
    expect(screen.getAllByRole("main").map((el) => el.textContent)).toEqual([
      "Sample Lisbon",
      "Sample Paris",
      "Live Tokyo",
      "Sample Lisbon",
    ]),
  );
  expect(requests).toEqual([
    `${fixtures}/sample/deliveries`,
    `${fixtures}/second/deliveries`,
    live,
  ]);
  expect(screen.getAllByText("Sample data")).toHaveLength(3);
});

test("a SQL update restarts the live query but not the matching fixture", async () => {
  const updates = vi.spyOn(hmr, "useQueryHMR");
  render(
    <>
      <Preview revision="sample" />
      <Preview />
    </>,
  );
  await screen.findByText("Sample Lisbon");
  await screen.findByText("Live Tokyo");
  const listeners = new Set(updates.mock.calls.map(([, update]) => update));
  act(() => {
    for (const update of listeners) update(Date.now());
  });
  await screen.findByText("Live Tokyo");
  expect(requests).toEqual([`${fixtures}/sample/deliveries`, live, live]);
});

test("a redirect cannot carry the fixture POST to live analytics", async () => {
  const redirected = vi.fn();
  server.use(
    http.post(`*${fixtures}/redirect/deliveries`, ({ request }) => {
      redirected(request.redirect);
      return Response.redirect(new URL(live, location.href), 307);
    }),
  );
  const { result } = renderHook(() =>
    useAnalyticsQuery("deliveries", undefined, {
      designScope: { revision: "redirect" },
    }),
  );
  await waitFor(() => expect(result.current.error).toBeTruthy());
  expect(redirected).toHaveBeenCalledWith("error");
  expect(requests).toEqual([`${fixtures}/redirect/deliveries`]);
});

test("source alone switches title and rows, including empty and failed fixtures", async () => {
  const { rerender } = render(<Preview revision="error" />);
  await screen.findByText("Fixture unavailable");
  const badge = screen.getByText("Sample data");
  expect(badge.previousElementSibling?.textContent).toBe("Deliveries");
  expect(badge.closest("main")).toBeNull();
  rerender(<Preview revision="empty" />);
  await screen.findByText("No deliveries");
  expect(screen.getByText("Sample data")).toBe(badge);
  rerender(<Preview revision="sample" />);
  await screen.findByText("Sample Lisbon");
  expect(requests).not.toContain(live);
  rerender(<Preview />);
  expect(screen.queryByText("Sample data")).toBeNull();
  expect(screen.queryByText("Sample Lisbon")).toBeNull();
  await screen.findByText("Live Tokyo");
  rerender(<Preview revision="sample" />);
  await screen.findByText("Sample Lisbon");
  expect(screen.getByText("Sample data")).toBeTruthy();
});

function pending() {
  const body = new TransformStream<Uint8Array, Uint8Array>();
  const writer = body.writable.getWriter();
  const signal = vi.fn();
  server.use(
    http.post(`*${fixtures}/slow/deliveries`, ({ request }) => {
      request.signal.addEventListener("abort", signal);
      return new Response(body.readable, {
        headers: { "Content-Type": "text/event-stream" },
      });
    }),
  );
  return {
    signal,
    write: (chunk: string) => writer.write(new TextEncoder().encode(chunk)),
    close: () => writer.close(),
  };
}

test.each(["pages/deliveries.tsx", "index.tsx"])(
  "%s keeps a single query across edits and clears the fixture on connection",
  async (file) => {
    const { write, close } = pending();
    const initial = { default: Deliveries };
    const name = file === "index.tsx" ? "index" : "deliveries";
    const code = entryModule(file, [], false)
      .replace(
        /^import \{([^}]*)\} from "([^"]+)";$/gm,
        (_, names, from) =>
          `const {${names}} = modules[${JSON.stringify(from)}];`,
      )
      .replace(/^import \* as initial .*$/m, "const initial = modules.initial;")
      .replace(/^import\.meta\.glob\(.*$/m, "")
      .replace(/import\.meta\.glob\(\[.*\]\)/, "{}")
      .replace(
        'import.meta.glob("/src/design/bindings/*.tsx")',
        "modules.bindings",
      )
      .replaceAll("import.meta.hot", "undefined");
    const mount = new Function("modules", "window", "addEventListener", code);
    const container = document.body.appendChild(document.createElement("div"));
    container.id = "root";
    function open(selected: react.ComponentProps<typeof Binding>["source"]) {
      let page: react.ReactElement | undefined;
      mount(
        {
          react,
          initial,
          "react-dom/client": {
            createRoot: () => ({
              render: (element: react.ReactElement) => {
                page = element;
              },
            }),
          },
          "@databricks/appkit-ui/react/beta": { DesignPage },
          bindings: {
            [`/src/design/bindings/${name}.tsx`]: async () => ({
              default: Binding,
              source: selected,
            }),
          },
        },
        { fetch: async () => new Response() },
        () => {},
      );
      if (!page) throw new Error("Design host did not mount");
      return page;
    }
    const preview = open({ kind: "fixture", revision: "slow" });
    const { rerender } = render(preview, { container });
    await screen.findByText("Loading");
    expect(
      container
        .querySelector("[data-design-page]")
        ?.contains(screen.getByText("Sample data")),
    ).toBe(true);
    const edit = () => {
      initial.default = (props) => <Deliveries {...props} />;
      rerender(react.cloneElement(preview));
    };
    edit();
    await act(async () => {
      await write(
        'data: {"type":"result","data":[{"destination":"Lisbon"}]}\n\n',
      );
      await close();
    });
    await screen.findByText("Lisbon");
    edit();
    expect(screen.getByText("Lisbon")).toBeTruthy();
    expect(requests).toEqual([`${fixtures}/slow/deliveries`]);
    rerender(open({ kind: "live" }));
    expect(screen.queryByText("Sample data")).toBeNull();
    expect(screen.queryByText("Lisbon")).toBeNull();
    await screen.findByText("Live Tokyo");
    expect(requests).toEqual([`${fixtures}/slow/deliveries`, live]);
  },
);

test("partial edits and one subscriber leaving preserve the split result and the completed request", async () => {
  const { write, close, signal } = pending();
  const { rerender } = render(<Preview revision="slow" />);
  const other = render(<Preview revision="slow" />);
  await write('data: {"type":"result","data":[{"destination":"Slo');
  other.unmount();
  rerender(<Preview revision="slow" generation={1} />);
  await write('w"}]}\n');
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(screen.getByText("Loading")).toBeTruthy();
  expect(signal).not.toHaveBeenCalled();
  await act(async () => {
    await write("\n");
    await close();
  });
  await screen.findByText("Slow");
  rerender(<Preview revision="slow" generation={2} />);
  expect(screen.getByText("Slow")).toBeTruthy();
  expect(requests).toEqual([`${fixtures}/slow/deliveries`]);
});

test("last release aborts the old revision and late rows cannot overwrite the new selection", async () => {
  const { signal, write, close } = pending();
  const { rerender } = render(<Preview revision="slow" />);
  await write(": waiting\n\n");
  rerender(<Preview revision="second" />);
  await screen.findByText("Sample Paris");
  await waitFor(() => expect(signal).toHaveBeenCalledOnce());
  await write('data: {"type":"result","data":[]}\n\n');
  await close();
  expect(screen.getByRole("main").textContent).toBe("Sample Paris");
});

test.each([
  ["missing handler", undefined],
  ["no event", ""],
  [
    "progress only",
    'data: {"type":"warehouse_status","status":{"state":"STARTING","elapsedMs":10}}\n\n',
  ],
  ["missing rows", 'data: {"type":"result"}\n\n'],
  ["non-array result", 'data: {"type":"result","data":{}}\n\n'],
  ["unknown event", 'data: {"type":"other"}\n\n'],
  ["malformed JSON", "data: {\n\n"],
  ["wrong MIME", 'data: {"type":"result","data":[]}\n\n'],
])("%s fails once without live fallback", async (reason, body) => {
  if (body !== undefined)
    server.use(
      http.post(`*${fixtures}/bad/deliveries`, () =>
        reason === "wrong MIME" ? new Response(body) : stream(body),
      ),
    );
  const { result } = renderHook(() =>
    useAnalyticsQuery("deliveries", undefined, {
      designScope: { revision: "bad" },
    }),
  );
  await waitFor(() => expect(result.current.error).toBeTruthy());
  expect(result.current).toMatchObject({ loading: false, data: null });
  expect(requests).toEqual([`${fixtures}/bad/deliveries`]);
});

test("a rejected cleanup cannot replace a wrong-transport fixture error", async () => {
  const failure = new Error("cleanup failed");
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const fetch = vi.fn(
    async () =>
      new Response(
        new ReadableStream({
          cancel() {
            throw failure;
          },
        }),
        { headers: { "Content-Type": "text/plain" } },
      ),
  );
  vi.stubGlobal("fetch", fetch);
  render(<Preview revision="wrong" />);
  await screen.findByText("Unable to load design fixture");
  expect(warn).toHaveBeenCalledWith(expect.any(String), failure);
  expect(fetch).toHaveBeenCalledOnce();
});

test("a fixture that stalls after progress reaches the request deadline without going live", async () => {
  vi.useFakeTimers();
  try {
    const { signal, write } = pending();
    render(<Preview revision="slow" />);
    await act(async () => {
      await write(
        'data: {"type":"warehouse_status","status":{"state":"STARTING","elapsedMs":10}}\n\n',
      );
    });
    expect(screen.getByText("Loading")).toBeTruthy();
    await act(() => vi.advanceTimersByTimeAsync(300_000));
    expect(screen.getByText("Unable to load design fixture")).toBeTruthy();
    expect(screen.getByText("Sample data")).toBeTruthy();
    expect(signal).toHaveBeenCalledOnce();
    expect(requests).toEqual([`${fixtures}/slow/deliveries`]);
  } finally {
    vi.useRealTimers();
  }
});

test("an idle fixture waits for autoStart and the first complete result wins", async () => {
  server.use(
    http.post(`*${fixtures}/multi/deliveries`, () =>
      stream(
        'data: {"type":"result","data":[]}\n\ndata: {"type":"error","error":"late"}\n\n',
      ),
    ),
  );
  const { result, rerender } = renderHook(
    (autoStart: boolean) =>
      useAnalyticsQuery(
        "deliveries",
        {},
        { designScope: { revision: "multi" }, autoStart },
      ),
    { initialProps: false },
  );
  expect(requests).toEqual([]);
  rerender(true);
  await waitFor(() =>
    expect(result.current).toMatchObject({
      loading: false,
      data: [],
      error: null,
    }),
  );
  expect(requests).toEqual([`${fixtures}/multi/deliveries`]);
});

test("invalid scopes, parameters, unsupported formats and production fail before fetch", () => {
  for (const revision of ["", ".", "..", "a/b", "%2e", "v 1"]) {
    const { result } = renderHook(() =>
      useAnalyticsQuery("deliveries", undefined, { designScope: { revision } }),
    );
    expect(result.current.error).toBeTruthy();
  }
  const designScope = { revision: "sample" };
  for (const query of [".", "..", "a/b"]) {
    expect(
      renderHook(() => useAnalyticsQuery(query, undefined, { designScope }))
        .result.current.error,
    ).toBeTruthy();
  }
  expect(
    renderHook(() =>
      useAnalyticsQuery("deliveries", { id: 1 }, { designScope }),
    ).result.current.error,
  ).toBeTruthy();
  expect(
    renderHook(() =>
      useAnalyticsQuery("deliveries", undefined, {
        designScope,
        format: "ARROW_STREAM",
      }),
    ).result.current.error,
  ).toBeTruthy();
  vi.stubEnv("DEV", false);
  expect(
    renderHook(() =>
      useAnalyticsQuery("deliveries", undefined, { designScope }),
    ).result.current.error,
  ).toBeTruthy();
  expect(requests).toEqual([]);
});
