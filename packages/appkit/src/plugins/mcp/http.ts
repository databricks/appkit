import type { ErrorRequestHandler, RequestHandler } from "express";

import { AppKitError } from "../../errors/base";
import { createLogger } from "../../logging/logger";

const logger = createLogger("mcp");

export function originGuard(allowedOrigins: string[] = []): RequestHandler {
  return (req, res, next) => {
    const origin = req.header("origin");
    if (origin === undefined) return next();
    let host: string | undefined;
    try {
      const parsed = new URL(origin);
      if (
        (parsed.protocol === "http:" || parsed.protocol === "https:") &&
        parsed.origin === origin
      )
        host = parsed.host;
    } catch {
      /* invalid Origin */
    }
    if (
      host !== undefined &&
      host === (req.header("x-forwarded-host") ?? req.header("host"))
    )
      return next();
    if (host === undefined || !allowedOrigins.includes(origin)) {
      res.status(403).json({
        jsonrpc: "2.0",
        id: null,
        error: { code: -32600, message: "Forbidden origin" },
      });
      return;
    }
    // A listed cross-origin browser client needs CORS headers and an answered preflight.
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.vary("Origin");
    if (req.method !== "OPTIONS") return next();
    res.setHeader("Access-Control-Allow-Methods", "POST");
    const requested = req.header("access-control-request-headers");
    if (requested) res.setHeader("Access-Control-Allow-Headers", requested);
    res.status(204).end();
  };
}

export const mcpErrorHandler: ErrorRequestHandler = (
  error,
  _req,
  res,
  next,
) => {
  if (res.headersSent) return next(error);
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
