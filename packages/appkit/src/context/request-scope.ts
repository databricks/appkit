import { AsyncLocalStorage } from "node:async_hooks";

import { createContextKey, context as otelContext } from "@opentelemetry/api";
import type { Request } from "express";

import { AuthenticationError } from "../errors";
import { createLogger } from "../logging/logger";
import {
  runInCallerContext,
  runInLegacyCallerContext,
} from "./execution-context";
import { hasOboResource } from "./resource-capabilities";
import { ServiceContext } from "./service-context";

const logger = createLogger("execution-context");
const DEV_OBO_FALLBACK_KEY = createContextKey("appkit.devOboFallback");
// The same fact as DEV_OBO_FALLBACK_KEY, readable without an OpenTelemetry context manager.
const devNoTokenFallback = new AsyncLocalStorage<true>();

/**
 * @internal True only inside createRequestScope's development fallback for a
 * request without a forwarded token, which deliberately runs as the App.
 */
export function inDevNoTokenFallback(): boolean {
  return devNoTokenFallback.getStore() === true;
}

/** Internal scope shared by shorthand calls and the whole run block. */
export interface RequestScope {
  run<T>(fn: () => T): T;
}

export function isDevOboFallback(): boolean {
  return otelContext.active().getValue(DEV_OBO_FALLBACK_KEY) === true;
}

/** Build the caller once from the trusted Apps proxy headers. */
export function createRequestScope(
  req: Request,
  resourceTypes: readonly string[] = [],
  options: {
    createCaller?: typeof ServiceContext.createCallerContext;
    legacy?: boolean;
  } = {},
): RequestScope {
  const token = req.header("x-forwarded-access-token")?.trim();
  const userId = req.header("x-forwarded-user")?.trim();
  const userEmail = req.header("x-forwarded-email");
  const isDev = process.env.NODE_ENV === "development";

  if (!token && isDev) {
    logger.warn(
      "asUser() called without user token in development mode. Skipping user impersonation.",
    );
    return {
      run: (fn) =>
        devNoTokenFallback.run(true, () =>
          otelContext.with(
            otelContext.active().setValue(DEV_OBO_FALLBACK_KEY, true),
            fn,
          ),
        ),
    };
  }
  if (!token) {
    if (hasOboResource(resourceTypes)) {
      const message =
        "This resource is OBO-capable but no user token was forwarded. The app is likely deployed service-principal-only. Enable user authorization and forward x-forwarded-access-token.";
      throw new AuthenticationError(message, { clientMessage: message });
    }
    throw AuthenticationError.missingToken("user token");
  }
  if (!userId && !isDev) throw AuthenticationError.missingUserId();

  const caller = (options.createCaller ?? ServiceContext.createCallerContext)(
    token,
    userId || "dev-user",
    undefined,
    userEmail,
  );
  return {
    run: (fn) =>
      options.legacy
        ? runInLegacyCallerContext(caller, fn)
        : runInCallerContext(caller, fn),
  };
}
