import { AsyncLocalStorage } from "node:async_hooks";

import {
  IdentityExpiredError,
  isUnauthorized,
} from "../errors/identity-expired";
import {
  captureWarehouseId,
  getWarehouseId as getResourceWarehouseId,
  runWithResourceBindings,
  type WarehouseBinding,
} from "../resources/warehouse";
import { type CallerContext, snapshotCallerContext } from "./caller-context";
import { warnContextDeprecation } from "./deprecation";
import { ServiceContext, type ServiceContextState } from "./service-context";
import {
  legacyUserContext,
  toCallerContext,
  type UserContext,
} from "./user-context";

interface CallerScope {
  readonly caller?: CallerContext;
  readonly legacyExecution?: boolean;
  /** Set only for createRequestScope's development request without a token, which has no caller. */
  readonly devNoTokenFallback?: true;
}

const executionContextStorage = new AsyncLocalStorage<CallerScope>();

function runInCallerScope<T>(
  callerContext: CallerContext,
  fn: () => T,
  legacyResources?: WarehouseBinding,
  legacyExecution = false,
): T {
  const scope = Object.freeze({
    caller: snapshotCallerContext(callerContext),
    // Deprecated entry points cannot disable guards in an existing new scope.
    legacyExecution:
      legacyExecution &&
      (executionContextStorage.getStore()?.legacyExecution ?? true),
  });
  return runWithResourceBindings(legacyResources, () =>
    executionContextStorage.run(scope, () => {
      try {
        const result = fn();
        if (result instanceof Promise) {
          return result.catch((error) => {
            throw normalizeIdentityError(error);
          }) as T;
        }
        return result;
      } catch (error) {
        throw normalizeIdentityError(error);
      }
    }),
  );
}

/**
 * Convert rejected caller credentials (a downstream 401, or a 403 invalid
 * token) before recording or surfacing caller failures.
 */
export function normalizeIdentityError(error: unknown): unknown {
  const caller = getCallerContext();
  if (
    !caller ||
    error instanceof IdentityExpiredError ||
    !isUnauthorized(error)
  )
    return error;
  return new IdentityExpiredError(caller.tokenFingerprint);
}

/**
 * Run a function with an immutable snapshot of the caller context.
 * Nested and concurrent scopes keep their own identities.
 *
 * @param callerContext - The caller context to use
 * @param fn - The function to run
 * @returns The result of the function
 */
export function runInCallerContext<T>(
  callerContext: CallerContext,
  fn: () => T,
): T {
  return runInCallerScope(callerContext, fn);
}

/** @internal Preserve legacy resource behavior without weakening an enclosing scope. */
export function runInLegacyCallerContext<T>(
  caller: CallerContext,
  fn: () => T,
): T {
  return runInCallerScope(caller, fn, undefined, true);
}

/** @internal Legacy user entry points retain their established resource routing. */
export function isLegacyCallerScope(): boolean {
  return executionContextStorage.getStore()?.legacyExecution === true;
}

/** @deprecated Use runInCallerContext. */
export function runInUserContext<T>(
  userContext: UserContext | (CallerContext & Pick<UserContext, "warehouseId">),
  fn: () => T,
): T {
  warnContextDeprecation("runInUserContext", "runInCallerContext");
  if (!("principal" in userContext) || "warehouseId" in userContext) {
    return runInCallerScope(
      toCallerContext(userContext),
      fn,
      Object.freeze({ warehouseId: userContext.warehouseId }),
      true,
    );
  }
  return runInLegacyCallerContext(toCallerContext(userContext), fn);
}

/**
 * Get the current execution context.
 *
 * - If running inside a caller context (via asUser), returns the caller context
 * - Otherwise, returns the service context
 *
 * @throws Error if ServiceContext is not initialized
 */
export function getExecutionContext():
  | ServiceContextState
  | (CallerContext & UserContext) {
  const callerContext = getCallerContext();
  if (callerContext) {
    return legacyUserContext(callerContext, captureWarehouseId());
  }
  return ServiceContext.get();
}

/**
 * Get the principal key for future cache keying: `app` or `user:<id>`.
 */
export function getCurrentPrincipalKey(): string {
  const caller = getCallerContext();
  return caller ? `user:${caller.principal.userId}` : "app";
}

/** The initiating user in a caller scope; no user actor exists in service scope. */
export function getCurrentActorId(): string | undefined {
  return getCallerContext()?.principal.userId;
}

/** @internal Bare ID of the effective caller or service principal. */
export function getCurrentPrincipalId(): string {
  return getCurrentActorId() ?? ServiceContext.get().serviceUserId;
}

/**
 * @deprecated Use getCurrentPrincipalKey for new cache keys or getCurrentActorId
 * for audit. Preserves the bare user or service ID for existing callers.
 */
export function getCurrentUserId(): string {
  warnContextDeprecation(
    "getCurrentUserId",
    "getCurrentPrincipalKey (cache) or getCurrentActorId (audit)",
  );
  return getCurrentPrincipalId();
}

/**
 * Get the WorkspaceClient for the current execution context.
 */
export function getWorkspaceClient() {
  return (getCallerContext() ?? ServiceContext.get()).client;
}

/**
 * @deprecated Import getWarehouseId from @databricks/appkit instead of context.
 */
export function getWarehouseId(): Promise<string> {
  warnContextDeprecation(
    "context.getWarehouseId",
    "getWarehouseId() from @databricks/appkit",
  );
  return getResourceWarehouseId();
}

/**
 * Get the workspace ID promise.
 */
export function getWorkspaceId(): Promise<string> {
  return (getCallerContext() ?? ServiceContext.get()).workspaceId;
}

/**
 * Check if currently running in a user context.
 */
export function isInUserContext(): boolean {
  return executionContextStorage.getStore()?.caller !== undefined;
}

/**
 * @internal Run `fn` as the development request without a forwarded token,
 * which runs as the App on purpose. Kept in the caller-scope store, so any
 * nested caller scope or {@link runOutsideCallerScope} drops it.
 */
export function runInDevNoTokenFallback<T>(fn: () => T): T {
  // Inside a caller's scope the fallback must not widen it to the App: that caller stays.
  if (executionContextStorage.getStore()?.caller) return fn();
  return executionContextStorage.run({ devNoTokenFallback: true }, fn);
}

/** @internal True directly inside {@link runInDevNoTokenFallback}, never in a scope nested in it. */
export function inDevNoTokenFallback(): boolean {
  return executionContextStorage.getStore()?.devNoTokenFallback === true;
}

/**
 * @internal Run `fn` with no caller scope, so it executes as the app service
 * principal even inside an on-behalf-of-user run. Used for app-owned
 * state such as the agents thread store.
 */
export function runOutsideCallerScope<T>(fn: () => T): T {
  return executionContextStorage.exit(fn);
}

/**
 * Get the caller context if one is active, otherwise `undefined`.
 * Unlike `getExecutionContext()`, this does not require `ServiceContext`
 * to be initialized and never throws.
 */
export function getCallerContext(): CallerContext | undefined {
  return executionContextStorage.getStore()?.caller;
}

/** @deprecated Use getCallerContext and its principal field. */
export function getUserContext(): (CallerContext & UserContext) | undefined {
  warnContextDeprecation("getUserContext", "getCallerContext");
  const caller = getCallerContext();
  return caller ? legacyUserContext(caller, captureWarehouseId()) : undefined;
}
