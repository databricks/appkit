import { context as otelContext } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { createMockRequest } from "../../testing";
import { createRequestScope, isDevOboFallback } from "../request-scope";

const { warn } = vi.hoisted(() => ({ warn: vi.fn() }));
vi.mock("../../logging/logger", () => ({
  createLogger: () => ({ warn }),
}));

describe("createRequestScope in development", () => {
  let manager: AsyncLocalStorageContextManager;

  beforeEach(() => {
    vi.stubEnv("NODE_ENV", "development");
    warn.mockClear();
    manager = new AsyncLocalStorageContextManager().enable();
    otelContext.setGlobalContextManager(manager);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    otelContext.disable();
    manager.disable();
  });

  // The App Builder preview runs in development behind the Apps Gateway, which
  // sends x-forwarded-user and withholds the token when the app may not act as
  // the user. Falling back to the service principal there would let the
  // preview do what the published app cannot.
  test("x-forwarded-user without a token throws the production error", () => {
    const req = createMockRequest({
      headers: { "x-forwarded-user": "alice@example.com" },
    });
    const createCaller = vi.fn();

    expect(() =>
      createRequestScope(req, ["sql_warehouse"], { createCaller }),
    ).toThrow("This resource is OBO-capable but no user token was forwarded");
    expect(createCaller).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  test("no identity headers still falls back to the service principal", () => {
    const scope = createRequestScope(createMockRequest(), ["sql_warehouse"]);

    expect(warn).toHaveBeenCalledTimes(1);
    expect(scope.run(isDevOboFallback)).toBe(true);
    expect(isDevOboFallback()).toBe(false);
  });
});
