import type { ErrorRequestHandler, RequestHandler, Response } from "express";

import { AppKitError } from "../../errors/base";
import { createLogger } from "../../logging/logger";

const logger = createLogger("mcp");

/** Response headers the MCP SDK client reads back on a cross-origin response. */
const EXPOSE_HEADERS = "mcp-session-id, mcp-protocol-version";
/** Allowed on a preflight when the browser asks for none specifically. */
const DEFAULT_ALLOW_HEADERS =
  "content-type, accept, authorization, mcp-protocol-version, mcp-session-id, last-event-id";

function setCorsHeaders(res: Response, origin: string): void {
  res.setHeader("Access-Control-Allow-Origin", origin);
  res.setHeader("Vary", "Origin");
  res.setHeader("Access-Control-Expose-Headers", EXPOSE_HEADERS);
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
        parsed.origin === origin &&
        (parsed.host ===
          (req.header("x-forwarded-host") ?? req.header("host")) ||
          allowedOrigins.includes(origin));
    } catch {
      /* invalid Origin */
    }
    if (!valid) {
      res.status(403).json({
        jsonrpc: "2.0",
        id: null,
        error: { code: -32600, message: "Forbidden origin" },
      });
      return;
    }
    // Same host and not listed: a same-origin call, which needs no CORS headers.
    // A listed origin always gets them, also on the same host with another scheme.
    if (!allowedOrigins.includes(origin)) return next();

    // Allowed cross-origin browser client: answer CORS for it. No
    // Access-Control-Allow-Credentials — tokens never ride on these calls.
    setCorsHeaders(res, origin);
    if (req.method === "OPTIONS") {
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE");
      res.setHeader(
        "Access-Control-Allow-Headers",
        req.header("access-control-request-headers") ?? DEFAULT_ALLOW_HEADERS,
      );
      res.setHeader("Access-Control-Max-Age", "600");
      res.status(204).end();
      return;
    }
    next();
  };
}

export function mcpErrorHandler(
  allowedOrigins: string[] = [],
): ErrorRequestHandler {
  return (error, req, res, next) => {
    if (res.headersSent) return next(error);
    const origin = req.header("origin");
    if (origin !== undefined && allowedOrigins.includes(origin))
      setCorsHeaders(res, origin);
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
}
