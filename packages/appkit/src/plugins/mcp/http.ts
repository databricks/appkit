import type {
  Application,
  ErrorRequestHandler,
  Request,
  RequestHandler,
  Response,
} from "express";

import { AppKitError } from "../../errors/base";
import { createLogger } from "../../logging/logger";

const logger = createLogger("mcp");

// What a browser MCP client sends; identity headers such as x-forwarded-access-token are never allowed.
const allowedHeaders =
  "content-type, accept, authorization, mcp-protocol-version, mcp-session-id, mcp-method, mcp-name, last-event-id";

/** Let a listed cross-origin browser client read the response. */
function allowListedOrigin(
  req: Request,
  res: Response,
  allowedOrigins: string[],
): void {
  const origin = req.header("origin");
  if (origin === undefined || !allowedOrigins.includes(origin)) return;
  res.setHeader("Access-Control-Allow-Origin", origin);
  res.vary("Origin");
}

/** The origin the browser saw for this request: scheme and host from the proxy headers when present. */
function requestOrigin(req: Request): string | undefined {
  const proto =
    req.header("x-forwarded-proto")?.split(",")[0].trim() ?? req.protocol;
  const host =
    req.header("x-forwarded-host")?.split(",")[0].trim() ?? req.header("host");
  try {
    return new URL(`${proto}://${host}`).origin;
  } catch {
    return undefined;
  }
}

export function originGuard(allowedOrigins: string[] = []): RequestHandler {
  return (req, res, next) => {
    const origin = req.header("origin");
    if (origin === undefined) return next();
    let valid = false;
    try {
      const parsed = new URL(origin);
      valid =
        (parsed.protocol === "http:" || parsed.protocol === "https:") &&
        parsed.origin === origin;
    } catch {
      /* invalid Origin */
    }
    // Same origin means scheme, host and port; a different scheme is cross-origin and needs CORS.
    if (valid && origin === requestOrigin(req)) return next();
    if (!valid || !allowedOrigins.includes(origin)) {
      res.status(403).json({
        jsonrpc: "2.0",
        id: null,
        error: { code: -32600, message: "Forbidden origin" },
      });
      return;
    }
    allowListedOrigin(req, res, allowedOrigins);
    if (req.method !== "OPTIONS") return next();
    res.setHeader("Access-Control-Allow-Methods", "POST");
    res.setHeader("Access-Control-Allow-Headers", allowedHeaders);
    res.status(204).end();
  };
}

/** Let a listed origin read an error raised before a route's origin guard ran, e.g. malformed JSON. */
export const allowOriginOnError =
  (allowedOrigins: string[] = []): ErrorRequestHandler =>
  (error, req, res, next) => {
    if (!res.headersSent) allowListedOrigin(req, res, allowedOrigins);
    next(error);
  };

export const mcpErrorHandler =
  (allowedOrigins: string[] = []): ErrorRequestHandler =>
  (error, req, res, next) => {
    if (res.headersSent) return next(error);
    allowListedOrigin(req, res, allowedOrigins);
    const status =
      error instanceof AppKitError
        ? error.statusCode
        : (error.status ?? error.statusCode ?? 500);
    const code =
      status === 400 && error.type === "entity.parse.failed"
        ? -32700
        : status === 401
          ? -32000
          : status < 500
            ? -32600
            : -32603;
    const message =
      status >= 500
        ? "Internal error"
        : status === 401 && error instanceof AppKitError
          ? error.clientMessage
          : status === 400 && code === -32700
            ? "Parse error"
            : status === 413
              ? "Request too large"
              : "Invalid request";
    if (status >= 500) logger.error("MCP request failed: %O", error);
    res
      .status(status)
      .json({ jsonrpc: "2.0", id: null, error: { code, message } });
  };

/** An argument problem as the MCP SDK words it (its formatter isn't exported). */
export function formatIssue(issue: {
  message: string;
  path?: readonly (PropertyKey | { key: PropertyKey })[];
}): string {
  if (!issue.path?.length) return issue.message;
  return `${issue.path.map((p) => String(typeof p === "object" ? p.key : p)).join(".")}: ${issue.message}`;
}

interface Layer {
  path?: string;
  route?: { path: string; _handles_method(method: string): boolean };
  handle: { stack?: Layer[] };
  match(path: string): boolean;
}

/**
 * The route mounted so far that would answer `POST <path>`, looking into routers.
 *
 * shortcut: reads Express 4's router internals (`_router.stack`); revisit on an Express upgrade.
 */
export function postRouteFor(
  app: Application,
  path: string,
): string | undefined {
  const find = (stack: Layer[], rest: string): string | undefined => {
    for (const layer of stack) {
      if (!layer.match(rest)) continue;
      if (layer.route?._handles_method("post")) return layer.route.path;
      if (layer.route || !layer.handle.stack) continue;
      const base = layer.path ?? "";
      const inner = find(layer.handle.stack, rest.slice(base.length) || "/");
      if (inner) return `${base}${inner}`;
    }
  };
  const router = (app as unknown as { _router?: { stack: Layer[] } })._router;
  return router && find(router.stack, path);
}
