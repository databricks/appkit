import { useCallback, useEffect, useRef, useState } from "react";
import {
  camelToKebab,
  connectorWire,
  connectorInputs,
  connectorOutputs,
  type ConnectorInput,
  type ConnectorOutput,
  type ConnectorName,
  type ConnectorFailure,
  type ConnectorRead,
} from "shared";
import type { ZodType } from "zod";

import { useConnectorSignIn } from "./use-connector-sign-in";

type Outcome<T> =
  | { kind: "success"; data: T }
  | { kind: "error"; error: ConnectorFailure };
type Read<I, T> = {
  (input: I, signal: AbortSignal): Promise<Outcome<T>>;
  readonly operation: ConnectorRead;
  subscribe: (invalidate: () => void) => () => void;
};
/** Each state narrows independently in a switch or a sequence of early returns. */
export type ConnectorQueryState<T> =
  | Outcome<T>
  | { kind: "idle" }
  | { kind: "loading" };

type State =
  | { kind: "idle" }
  | { kind: "available" }
  | { kind: "error"; error: ConnectorFailure };

// Viewer authorization belongs to the app. Provider grants belong to one service.
const viewerLossListeners = new Set<() => void>();

async function request<T>(
  key: ConnectorRead | `${ConnectorName}.status`,
  input: unknown,
  schema: ZodType<T>,
  signal: AbortSignal,
): Promise<Outcome<T>> {
  try {
    const [plugin, method] = key.split(".");
    const response = await fetch(`/api/${camelToKebab(plugin)}/${method}`, {
      method: "POST",
      cache: "no-store",
      redirect: "error",
      signal,
      headers: {
        "Content-Type": "application/json",
        "X-AppKit-Connector": "1",
      },
      body: JSON.stringify({ input }),
    });
    const json: unknown = await response.json();
    if (!response.ok) {
      const error = connectorWire.failure.parse(json);
      if (!signal.aborted && error.code === "missing_viewer") {
        for (const invalidate of viewerLossListeners) invalidate();
      }
      return { kind: "error", error };
    }
    return { kind: "success", data: schema.parse(json) };
  } catch {
    return { kind: "error", error: { code: "unavailable", signInUrl: null } };
  }
}

function useConnection(name: ConnectorName) {
  const [state, setState] = useState<State>({ kind: "idle" });
  const [checking, setChecking] = useState(false);
  const [signInUrl, setSignInUrl] = useState<string | null>(null);
  const current = useRef<AbortController | null>(null);
  const version = useRef(0);
  const activeName = useRef(name);
  const active = activeName.current === name;
  const invalidations = useRef(new Set<() => void>());
  const subscribe = useCallback((invalidate: () => void) => {
    invalidations.current.add(invalidate);
    return () => {
      invalidations.current.delete(invalidate);
    };
  }, []);
  function invalidateQueries() {
    for (const invalidate of invalidations.current) invalidate();
  }
  const status = (signal: AbortSignal) =>
    request(`${name}.status`, null, connectorWire.status, signal);
  const signIn = useConnectorSignIn({
    mode: name === "github" ? "untilAvailable" : "return",
    check: async (signal) => {
      const result = await status(signal);
      if (signal.aborted) return false;
      if (result.kind === "success") {
        setSignInUrl(result.data.signInUrl);
        return true;
      }
      const { code } = result.error;
      if (code !== "needs_login" && code !== "unavailable") {
        setState(result);
        signIn.cancel();
      }
      return false;
    },
    onAvailable: () => setState({ kind: "available" }),
  });
  function stop() {
    version.current++;
    current.current?.abort();
    setChecking(false);
    signIn.cancel();
  }
  async function refresh() {
    stop();
    const attempt = new AbortController();
    current.current = attempt;
    setChecking(true);
    const result = await status(attempt.signal);
    if (attempt.signal.aborted) return;
    setChecking(false);
    if (result.kind === "success") setSignInUrl(result.data.signInUrl);
    setState(result.kind === "success" ? { kind: "available" } : result);
  }
  function cancel() {
    stop();
    invalidateQueries();
  }
  useEffect(() => {
    function loseViewer() {
      cancel();
      setSignInUrl(null);
      setState({
        kind: "error",
        error: { code: "missing_viewer", signInUrl: null },
      });
    }
    viewerLossListeners.add(loseViewer);
    return () => {
      viewerLossListeners.delete(loseViewer);
      current.current?.abort();
      version.current++;
    };
  }, []);
  function query<K extends ConnectorRead>(read: K) {
    type I = ConnectorInput[K];
    type T = ConnectorOutput[K];
    const inputSchema = connectorInputs[read];
    const schema = connectorOutputs[read];
    const run = async (input: I, signal: AbortSignal) => {
      stop();
      const id = version.current;
      const parsed = inputSchema.safeParse(input);
      const result: Outcome<T> = parsed.success
        ? await request(read, parsed.data, schema, signal)
        : { kind: "error", error: { code: "invalid_input", signInUrl: null } };
      if (!signal.aborted && version.current === id)
        setState(result.kind === "success" ? { kind: "available" } : result);
      return result;
    };
    return Object.assign(run, { operation: read, subscribe });
  }
  useEffect(() => {
    if (activeName.current === name) return;
    activeName.current = name;
    cancel();
    setState({ kind: "idle" });
    setSignInUrl(null);
  }, [name]);
  const url = active
    ? state.kind === "error"
      ? state.error.signInUrl
      : signInUrl
    : null;
  function connectProps(presentation: "popup" | "tab") {
    if (!url) return null;
    return {
      href: url,
      target: "_blank",
      rel: "noopener noreferrer",
      onClick: (
        event: Parameters<ReturnType<typeof signIn.handleClick>>[0],
      ) => {
        if (event.defaultPrevented) return;
        cancel();
        signIn.handleClick(presentation)(event);
      },
    };
  }
  const visibleState: State = active ? state : { kind: "idle" };
  return {
    query,
    controls: {
      state: visibleState,
      checking: active && checking,
      refresh,
      waiting: active && signIn.waiting,
      connectProps,
      cancel,
    },
  };
}

type Connection = ReturnType<typeof useConnection>;
function github({ query, controls }: Connection) {
  return {
    ...controls,
    searchRepositories: query("github.searchRepositories"),
    getContents: query("github.getContents"),
    listBranches: query("github.listBranches"),
    listCommits: query("github.listCommits"),
    listPullRequests: query("github.listPullRequests"),
  };
}
function drive({ query, controls }: Connection) {
  return { ...controls, listRecent: query("googleDrive.listRecent") };
}
function gmail({ query, controls }: Connection) {
  return { ...controls, search: query("gmail.search") };
}
function googleCalendar({ query, controls }: Connection) {
  return { ...controls, listEvents: query("googleCalendar.listEvents") };
}
/** Use one instance per service. Share the returned controls with any view. */
export function useConnector(name: "github"): ReturnType<typeof github>;
export function useConnector(name: "googleDrive"): ReturnType<typeof drive>;
export function useConnector(name: "gmail"): ReturnType<typeof gmail>;
export function useConnector(
  name: "googleCalendar",
): ReturnType<typeof googleCalendar>;
export function useConnector(name: ConnectorName): Connection["controls"];
export function useConnector(name: ConnectorName) {
  const connection = useConnection(name);
  return name === "github"
    ? github(connection)
    : name === "googleDrive"
      ? drive(connection)
      : name === "gmail"
        ? gmail(connection)
        : name === "googleCalendar"
          ? googleCalendar(connection)
          : connection.controls;
}

/** Explicit reads only. Calling run replaces the previous result and ignores late replies. */
export function useConnectorQuery<I, T>(read: Read<I, T>) {
  const { operation, subscribe } = read;
  const source = useRef({ operation, subscribe });
  function isCurrentSource() {
    return (
      source.current.operation === operation &&
      source.current.subscribe === subscribe
    );
  }
  const [result, setResult] = useState<ConnectorQueryState<T>>({
    kind: "idle",
  });
  const current = useRef<AbortController | null>(null);
  useEffect(() => () => current.current?.abort(), []);
  function clear() {
    current.current?.abort();
    current.current = null;
    setResult({ kind: "idle" });
  }
  useEffect(() => {
    if (!isCurrentSource()) {
      source.current = { operation, subscribe };
      clear();
    }
    return subscribe(clear);
  }, [operation, subscribe]);
  async function run(input: I) {
    if (!isCurrentSource()) return;
    current.current?.abort();
    const attempt = new AbortController();
    current.current = attempt;
    setResult({ kind: "loading" });
    const next = await read(input, attempt.signal);
    if (!attempt.signal.aborted) setResult(next);
  }
  const visible: typeof result = isCurrentSource() ? result : { kind: "idle" };
  return { result: visible, run, clear };
}
