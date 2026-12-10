import type { CacheStorage } from "shared";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { initializeLakebasePool } from "@/connectors/lakebase";

import { CacheManager } from "../../index";

// Mock initializeLakebasePool
const mockPoolQuery = vi.fn();
const mockPoolEnd = vi.fn();
vi.mock("@/connectors/lakebase", () => ({
  initializeLakebasePool: vi.fn().mockImplementation(async () => ({
    query: mockPoolQuery,
    end: mockPoolEnd.mockResolvedValue(undefined),
  })),
}));

// Mock PersistentStorage
vi.mock("../storage/persistent", () => ({
  // Function impl: vitest 4 requires it for mocks called with `new`.
  PersistentStorage: vi.fn().mockImplementation(function (
    _config: any,
    pool: any,
  ) {
    const cache = new Map<string, { value: unknown; expiry: number }>();
    return {
      initialize: vi.fn().mockResolvedValue(undefined),
      get: vi
        .fn()
        .mockImplementation(async (key: string) => cache.get(key) || null),
      set: vi
        .fn()
        .mockImplementation(async (key: string, entry: any) =>
          cache.set(key, entry),
        ),
      delete: vi
        .fn()
        .mockImplementation(async (key: string) => cache.delete(key)),
      clear: vi.fn().mockImplementation(async () => cache.clear()),
      has: vi.fn().mockImplementation(async (key: string) => cache.has(key)),
      size: vi.fn().mockImplementation(async () => cache.size),
      isPersistent: vi.fn().mockReturnValue(true),
      healthCheck: vi.fn().mockImplementation(async () => {
        // Simulate real healthCheck: calls pool.query('SELECT 1')
        try {
          await pool.query("SELECT 1");
          return true;
        } catch {
          return false;
        }
      }),
      close: vi.fn().mockImplementation(async () => pool.end()),
      cleanupExpired: vi.fn().mockResolvedValue(0),
    };
  }),
}));

// Mock createWorkspaceClient (preserve Time, TimeUnits, and other wrapper exports)
vi.mock("../../workspace-client", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../workspace-client")>();
  return {
    ...actual,
    createWorkspaceClient: vi.fn().mockImplementation(() => ({})),
  };
});

/** Create a mock storage for testing */
function createMockStorage(persistent = false): CacheStorage {
  const cache = new Map<string, { value: unknown; expiry: number }>();

  return {
    get: vi.fn().mockImplementation(async (key: string) => {
      return cache.get(key) || null;
    }),
    set: vi.fn().mockImplementation(async (key: string, entry: any) => {
      cache.set(key, entry);
    }),
    delete: vi.fn().mockImplementation(async (key: string) => {
      cache.delete(key);
    }),
    clear: vi.fn().mockImplementation(async () => {
      cache.clear();
    }),
    has: vi.fn().mockImplementation(async (key: string) => {
      return cache.has(key);
    }),
    size: vi.fn().mockImplementation(async () => {
      return cache.size;
    }),
    isPersistent: vi.fn().mockReturnValue(persistent),
    healthCheck: vi.fn().mockResolvedValue(true),
    close: vi.fn().mockResolvedValue(undefined),
  };
}

/** Create a mock storage with healthCheck returning false */
function createUnhealthyMockStorage(): CacheStorage {
  const storage = createMockStorage();
  storage.healthCheck = vi.fn().mockResolvedValue(false);
  return storage;
}

describe("CacheManager", () => {
  // Reset singleton between tests
  beforeEach(() => {
    // Access private static fields to reset singleton
    (CacheManager as any).instance = null;
    (CacheManager as any).initPromise = null;
    // Default: Lakebase unavailable (most tests pass explicit storage)
    mockPoolQuery.mockRejectedValue(new Error("Connection failed"));
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  describe("singleton pattern", () => {
    test("getInstanceSync should throw when not initialized", () => {
      expect(() => CacheManager.getInstanceSync()).toThrow(
        "CacheManager not initialized",
      );
    });

    test("getInstance should create singleton", async () => {
      const instance1 = await CacheManager.getInstance({
        storage: createMockStorage(),
      });
      const instance2 = await CacheManager.getInstance();

      expect(instance1).toBe(instance2);
    });

    test("getInstanceSync should return instance after initialization", async () => {
      await CacheManager.getInstance({ storage: createMockStorage() });

      const instance = CacheManager.getInstanceSync();

      expect(instance).toBeInstanceOf(CacheManager);
    });
  });

  describe("generateKey", () => {
    test("should generate consistent hash for same inputs", async () => {
      const cache = await CacheManager.getInstance({
        storage: createMockStorage(),
      });

      const key1 = cache.generateKey(["users", 123], "user1");
      const key2 = cache.generateKey(["users", 123], "user1");

      expect(key1).toBe(key2);
    });

    test("should generate different hash for different inputs", async () => {
      const cache = await CacheManager.getInstance({
        storage: createMockStorage(),
      });

      const key1 = cache.generateKey(["users", 123], "user1");
      const key2 = cache.generateKey(["users", 456], "user1");
      const key3 = cache.generateKey(["users", 123], "user2");

      expect(key1).not.toBe(key2);
      expect(key1).not.toBe(key3);
      expect(key2).not.toBe(key3);
    });

    test("should handle objects in key parts", async () => {
      const cache = await CacheManager.getInstance({
        storage: createMockStorage(),
      });

      const key1 = cache.generateKey([{ filter: "active" }], "user1");
      const key2 = cache.generateKey([{ filter: "active" }], "user1");
      const key3 = cache.generateKey([{ filter: "inactive" }], "user1");

      expect(key1).toBe(key2);
      expect(key1).not.toBe(key3);
    });
  });

  describe("get/set operations", () => {
    test("should return null for non-existent key", async () => {
      const cache = await CacheManager.getInstance({
        storage: createMockStorage(),
      });

      const result = await cache.get("non-existent");

      expect(result).toBeNull();
    });

    test("should set and get value", async () => {
      const cache = await CacheManager.getInstance({
        storage: createMockStorage(),
      });

      await cache.set("test-key", { data: "test-value" });
      const result = await cache.get("test-key");

      expect(result).toEqual({ data: "test-value" });
    });

    test("should respect TTL expiry", async () => {
      const cache = await CacheManager.getInstance({
        storage: createMockStorage(),
      });

      // Set with very short TTL
      await cache.set("test-key", "value", { ttl: 0.001 }); // 1ms

      // Wait for expiry
      await new Promise((resolve) => setTimeout(resolve, 10));

      const result = await cache.get("test-key");

      expect(result).toBeNull();
    });
  });

  describe("delete operation", () => {
    test("should delete existing key", async () => {
      const cache = await CacheManager.getInstance({
        storage: createMockStorage(),
      });

      await cache.set("test-key", "value");
      await cache.delete("test-key");

      const result = await cache.get("test-key");
      expect(result).toBeNull();
    });
  });

  describe("has operation", () => {
    test("should return true for existing key", async () => {
      const cache = await CacheManager.getInstance({
        storage: createMockStorage(),
      });

      await cache.set("test-key", "value");

      const exists = await cache.has("test-key");
      expect(exists).toBe(true);
    });

    test("should return false for non-existent key", async () => {
      const cache = await CacheManager.getInstance({
        storage: createMockStorage(),
      });

      const exists = await cache.has("non-existent");
      expect(exists).toBe(false);
    });

    test("should return false for expired key", async () => {
      const cache = await CacheManager.getInstance({
        storage: createMockStorage(),
      });

      await cache.set("test-key", "value", { ttl: 0.001 });
      await new Promise((resolve) => setTimeout(resolve, 10));

      const exists = await cache.has("test-key");
      expect(exists).toBe(false);
    });
  });

  describe("clear operation", () => {
    test("should clear all entries", async () => {
      const cache = await CacheManager.getInstance({
        storage: createMockStorage(),
      });

      await cache.set("key1", "value1");
      await cache.set("key2", "value2");

      await cache.clear();

      expect(await cache.get("key1")).toBeNull();
      expect(await cache.get("key2")).toBeNull();
    });
  });

  describe("getOrExecute", () => {
    test("should execute function on cache miss", async () => {
      const cache = await CacheManager.getInstance({
        storage: createMockStorage(),
      });
      const fn = vi.fn().mockResolvedValue("result");

      const result = await cache.getOrExecute(["key"], fn, "user1");

      expect(result).toBe("result");
      expect(fn).toHaveBeenCalledTimes(1);
    });

    test("should return cached value on cache hit", async () => {
      const cache = await CacheManager.getInstance({
        storage: createMockStorage(),
      });
      const fn = vi.fn().mockResolvedValue("new-result");

      // First call - populates cache
      await cache.getOrExecute(["key"], async () => "cached-result", "user1");

      // Second call - should use cache
      const result = await cache.getOrExecute(["key"], fn, "user1");

      expect(result).toBe("cached-result");
      expect(fn).not.toHaveBeenCalled();
    });

    test("should deduplicate concurrent requests", async () => {
      const cache = await CacheManager.getInstance({
        storage: createMockStorage(),
      });
      let callCount = 0;
      const fn = vi.fn().mockImplementation(async () => {
        callCount++;
        await new Promise((resolve) => setTimeout(resolve, 50));
        return `result-${callCount}`;
      });

      // Fire multiple concurrent requests
      const promises = [
        cache.getOrExecute(["key"], fn, "user1"),
        cache.getOrExecute(["key"], fn, "user1"),
        cache.getOrExecute(["key"], fn, "user1"),
      ];

      const results = await Promise.all(promises);

      // All should return same result
      expect(results[0]).toBe(results[1]);
      expect(results[1]).toBe(results[2]);
      // Function should only be called once
      expect(fn).toHaveBeenCalledTimes(1);
    });

    test("should use different cache keys for different users", async () => {
      const cache = await CacheManager.getInstance({
        storage: createMockStorage(),
      });

      await cache.getOrExecute(["key"], async () => "user1-data", "user1");
      await cache.getOrExecute(["key"], async () => "user2-data", "user2");

      const result1 = await cache.getOrExecute(
        ["key"],
        async () => "should-not-be-called",
        "user1",
      );
      const result2 = await cache.getOrExecute(
        ["key"],
        async () => "should-not-be-called",
        "user2",
      );

      expect(result1).toBe("user1-data");
      expect(result2).toBe("user2-data");
    });

    test("should re-execute function when cached entry has expired", async () => {
      const cache = await CacheManager.getInstance({
        storage: createMockStorage(),
      });
      let calls = 0;
      const fn = vi.fn().mockImplementation(async () => `result-${++calls}`);

      // First call - populates cache with a 1ms TTL
      const r1 = await cache.getOrExecute(["key"], fn, "user1", {
        ttl: 0.001,
      });
      expect(r1).toBe("result-1");

      // Wait for expiry
      await new Promise((resolve) => setTimeout(resolve, 10));

      // Second call - cached entry is past its expiry, fn must run again
      const r2 = await cache.getOrExecute(["key"], fn, "user1", {
        ttl: 0.001,
      });
      expect(r2).toBe("result-2");
      expect(fn).toHaveBeenCalledTimes(2);
    });

    test("should work when fn ignores signal parameter (non-signal caller regression)", async () => {
      const cache = await CacheManager.getInstance({
        storage: createMockStorage(),
      });
      // Simulates direct callers like telemetry-example-plugin that pass
      // a plain async function without accepting the shared signal.
      const fn = vi.fn().mockResolvedValue("no-signal-result");

      const result = await cache.getOrExecute(["key"], fn, "user1", {
        ttl: 60,
      });

      expect(result).toBe("no-signal-result");
      expect(fn).toHaveBeenCalledTimes(1);
      // The cache passes the shared AbortSignal even if the fn ignores it
      expect(fn).toHaveBeenCalledWith(expect.any(AbortSignal));
    });
  });

  describe("abort / ref-counting", () => {
    test("one caller aborts while another still waits — waiting caller resolves normally", async () => {
      const cache = await CacheManager.getInstance({
        storage: createMockStorage(),
      });

      let resolveFn!: (value: string) => void;
      const fn = vi.fn().mockImplementation(
        () =>
          new Promise<string>((resolve) => {
            resolveFn = resolve;
          }),
      );

      const controller1 = new AbortController();
      const controller2 = new AbortController();

      const p1 = cache.getOrExecute(["key"], fn, "user1", {
        ttl: 60,
        callerSignal: controller1.signal,
      });
      const p2 = cache.getOrExecute(["key"], fn, "user1", {
        ttl: 60,
        callerSignal: controller2.signal,
      });

      // Wait for fn to be invoked and both callers to join the entry
      await vi.waitFor(() => expect(fn).toHaveBeenCalledTimes(1));
      await new Promise((r) => setTimeout(r, 0));

      // Abort caller 1 — caller 2 still holds a ref
      controller1.abort();
      await expect(p1).rejects.toThrow();

      // Resolve the underlying fn — caller 2 should still get the result
      resolveFn("shared-result");
      await expect(p2).resolves.toBe("shared-result");

      expect(fn).toHaveBeenCalledTimes(1);
    });

    test("all callers abort — shared controller signal is aborted", async () => {
      const cache = await CacheManager.getInstance({
        storage: createMockStorage(),
      });

      let capturedSignal!: AbortSignal;
      const fn = vi.fn().mockImplementation(
        (signal: AbortSignal) =>
          new Promise<string>((resolve, reject) => {
            capturedSignal = signal;
            signal.addEventListener("abort", () =>
              reject(new DOMException("aborted", "AbortError")),
            );
          }),
      );

      const controller1 = new AbortController();
      const controller2 = new AbortController();

      const p1 = cache.getOrExecute(["key"], fn, "user1", {
        ttl: 60,
        callerSignal: controller1.signal,
      });
      const p2 = cache.getOrExecute(["key"], fn, "user1", {
        ttl: 60,
        callerSignal: controller2.signal,
      });

      // Wait for fn to be invoked inside the telemetry span
      await vi.waitFor(() => expect(capturedSignal).toBeDefined());
      expect(capturedSignal.aborted).toBe(false);

      controller1.abort();
      await expect(p1).rejects.toThrow();

      // Shared signal still active — one caller remains
      expect(capturedSignal.aborted).toBe(false);

      controller2.abort();
      await expect(p2).rejects.toThrow();

      // Shared signal not yet aborted (grace period)
      expect(capturedSignal.aborted).toBe(false);

      // Wait for grace period to expire
      await new Promise((r) => setTimeout(r, 150));
      expect(capturedSignal.aborted).toBe(true);
    });

    test("pre-aborted callerSignal throws immediately without executing fn", async () => {
      const cache = await CacheManager.getInstance({
        storage: createMockStorage(),
      });

      const controller = new AbortController();
      controller.abort();

      const fn = vi.fn().mockResolvedValue("should-not-run");

      await expect(
        cache.getOrExecute(["key"], fn, "user1", {
          ttl: 60,
          callerSignal: controller.signal,
        }),
      ).rejects.toThrow();

      expect(fn).not.toHaveBeenCalled();
    });

    test("single caller abort mid-flight rejects with abort error and aborts shared controller", async () => {
      const cache = await CacheManager.getInstance({
        storage: createMockStorage(),
      });

      let capturedSignal!: AbortSignal;
      const fn = vi.fn().mockImplementation(
        (signal: AbortSignal) =>
          new Promise<string>((resolve, reject) => {
            capturedSignal = signal;
            signal.addEventListener("abort", () =>
              reject(new DOMException("aborted", "AbortError")),
            );
          }),
      );

      const controller = new AbortController();
      const p = cache.getOrExecute(["key"], fn, "user1", {
        ttl: 60,
        callerSignal: controller.signal,
      });

      controller.abort();
      await expect(p).rejects.toThrow();

      // Grace period: shared controller not yet aborted
      expect(capturedSignal.aborted).toBe(false);

      // Wait for grace period to expire
      await new Promise((r) => setTimeout(r, 150));
      expect(capturedSignal.aborted).toBe(true);
    });

    test("deduped caller abort does not poison the first caller's result", async () => {
      const cache = await CacheManager.getInstance({
        storage: createMockStorage(),
      });

      let resolveFn!: (value: string) => void;
      const fn = vi.fn().mockImplementation(
        () =>
          new Promise<string>((resolve) => {
            resolveFn = resolve;
          }),
      );

      const controllerDeduped = new AbortController();

      // First caller — no signal (or non-aborting)
      const p1 = cache.getOrExecute(["key"], fn, "user1", { ttl: 60 });

      // Second caller joins with an abort signal
      const p2 = cache.getOrExecute(["key"], fn, "user1", {
        ttl: 60,
        callerSignal: controllerDeduped.signal,
      });

      // Abort the deduped caller
      controllerDeduped.abort();
      await expect(p2).rejects.toThrow();

      // Resolve underlying fn — first caller should get the result
      resolveFn("first-caller-result");
      await expect(p1).resolves.toBe("first-caller-result");

      expect(fn).toHaveBeenCalledTimes(1);
    });

    test("fn rejects while multiple callers wait — all receive the error", async () => {
      const cache = await CacheManager.getInstance({
        storage: createMockStorage(),
      });

      let rejectFn!: (error: Error) => void;
      const fn = vi.fn().mockImplementation(
        () =>
          new Promise<string>((_resolve, reject) => {
            rejectFn = reject;
          }),
      );

      const controller1 = new AbortController();
      const controller2 = new AbortController();

      const p1 = cache.getOrExecute(["key"], fn, "user1", {
        ttl: 60,
        callerSignal: controller1.signal,
      });
      const p2 = cache.getOrExecute(["key"], fn, "user1", {
        ttl: 60,
        callerSignal: controller2.signal,
      });

      // Wait for fn to be invoked inside the telemetry span
      await vi.waitFor(() => expect(rejectFn).toBeDefined());

      const networkError = new Error("network failure");
      rejectFn(networkError);

      await expect(p1).rejects.toThrow("network failure");
      await expect(p2).rejects.toThrow("network failure");
      expect(fn).toHaveBeenCalledTimes(1);
    });

    test("caller aborts after promise already resolved — gets the resolved value", async () => {
      const cache = await CacheManager.getInstance({
        storage: createMockStorage(),
      });

      let resolveFn!: (value: string) => void;
      const fn = vi.fn().mockImplementation(
        () =>
          new Promise<string>((resolve) => {
            resolveFn = resolve;
          }),
      );

      const controller = new AbortController();

      const p = cache.getOrExecute(["key"], fn, "user1", {
        ttl: 60,
        callerSignal: controller.signal,
      });

      // Wait for fn to be invoked inside the telemetry span
      await vi.waitFor(() => expect(resolveFn).toBeDefined());

      // Resolve first, then abort
      resolveFn("already-resolved");
      // Allow microtask to settle the promise
      await new Promise((r) => setTimeout(r, 0));
      controller.abort();

      await expect(p).resolves.toBe("already-resolved");
    });

    test("new caller after previous entry fully aborted gets fresh execution", async () => {
      const cache = await CacheManager.getInstance({
        storage: createMockStorage(),
      });

      let callCount = 0;
      const capturedSignals: AbortSignal[] = [];
      const fn = vi.fn().mockImplementation(
        (signal: AbortSignal) =>
          new Promise<string>((resolve, reject) => {
            callCount++;
            capturedSignals.push(signal);
            const currentCall = callCount;
            signal.addEventListener("abort", () =>
              reject(new DOMException("aborted", "AbortError")),
            );
            // Only auto-resolve for the second call (first is held open
            // until the abort timer fires and cancels it)
            if (currentCall > 1) {
              setTimeout(() => {
                if (!signal.aborted) resolve(`result-${currentCall}`);
              }, 10);
            }
          }),
      );

      const controller1 = new AbortController();
      const p1 = cache.getOrExecute(["key"], fn, "user1", {
        ttl: 60,
        callerSignal: controller1.signal,
      });

      // Abort the only caller — shared controller should abort after grace period
      controller1.abort();
      await expect(p1).rejects.toThrow();

      // Wait for grace period + .finally() cleanup
      await new Promise((r) => setTimeout(r, 200));

      // New caller arrives — should get a fresh execution, not the aborted one
      const p2 = cache.getOrExecute(["key"], fn, "user1", { ttl: 60 });
      await expect(p2).resolves.toBe("result-2");

      expect(fn).toHaveBeenCalledTimes(2);
      expect(capturedSignals[0].aborted).toBe(true);
      expect(capturedSignals[1].aborted).toBe(false);
    });

    test("grace period: new caller joins before timer fires — no abort, single execution", async () => {
      const cache = await CacheManager.getInstance({
        storage: createMockStorage(),
      });

      let resolveFn!: (value: string) => void;
      let capturedSignal!: AbortSignal;
      const fn = vi.fn().mockImplementation(
        (signal: AbortSignal) =>
          new Promise<string>((resolve) => {
            capturedSignal = signal;
            resolveFn = resolve;
          }),
      );

      const controller1 = new AbortController();

      // Mount #1: starts execution
      const p1 = cache.getOrExecute(["key"], fn, "user1", {
        ttl: 60,
        callerSignal: controller1.signal,
      });

      // Wait for fn to be invoked
      await vi.waitFor(() => expect(fn).toHaveBeenCalledTimes(1));

      // Mount #1 unmounts — abort fires, grace period starts
      controller1.abort();
      await expect(p1).rejects.toThrow();

      // Shared signal should NOT be aborted yet (grace period active)
      expect(capturedSignal.aborted).toBe(false);

      // Mount #2 arrives within the grace period — joins the same entry
      const p2 = cache.getOrExecute(["key"], fn, "user1", { ttl: 60 });

      // Resolve the underlying fn — mount #2 gets the result
      resolveFn("shared-result");
      await expect(p2).resolves.toBe("shared-result");

      // fn was only called once — no duplicate execution
      expect(fn).toHaveBeenCalledTimes(1);
      // Shared signal was never aborted
      expect(capturedSignal.aborted).toBe(false);
    });

    test("grace period: no new caller arrives — timer fires and aborts shared controller", async () => {
      const cache = await CacheManager.getInstance({
        storage: createMockStorage(),
      });

      let capturedSignal!: AbortSignal;
      const fn = vi.fn().mockImplementation(
        (signal: AbortSignal) =>
          new Promise<string>((_resolve, reject) => {
            capturedSignal = signal;
            signal.addEventListener("abort", () =>
              reject(new DOMException("aborted", "AbortError")),
            );
          }),
      );

      const controller = new AbortController();
      const p = cache.getOrExecute(["key"], fn, "user1", {
        ttl: 60,
        callerSignal: controller.signal,
      });

      await vi.waitFor(() => expect(capturedSignal).toBeDefined());

      controller.abort();
      await expect(p).rejects.toThrow();

      // Shared signal not yet aborted (grace period)
      expect(capturedSignal.aborted).toBe(false);

      // Wait for grace period to expire (100ms + buffer)
      await new Promise((r) => setTimeout(r, 150));

      // Now shared signal should be aborted
      expect(capturedSignal.aborted).toBe(true);
    });
  });

  describe("disabled cache", () => {
    test("should bypass cache when disabled", async () => {
      const cache = await CacheManager.getInstance({
        enabled: false,
        storage: createMockStorage(),
      });
      const fn = vi.fn().mockResolvedValue("result");

      const result1 = await cache.getOrExecute(["key"], fn, "user1");
      const result2 = await cache.getOrExecute(["key"], fn, "user1");

      expect(result1).toBe("result");
      expect(result2).toBe("result");
      expect(fn).toHaveBeenCalledTimes(2); // Called twice because cache is disabled
    });

    test("should return null for get when disabled", async () => {
      const cache = await CacheManager.getInstance({
        enabled: false,
        storage: createMockStorage(),
      });

      await cache.set("test-key", "value");
      const result = await cache.get("test-key");

      expect(result).toBeNull();
    });

    test("should return false for has when disabled", async () => {
      const cache = await CacheManager.getInstance({
        enabled: false,
        storage: createMockStorage(),
      });

      await cache.set("test-key", "value");
      const exists = await cache.has("test-key");

      expect(exists).toBe(false);
    });
  });

  describe("storage health", () => {
    test("should check storage health", async () => {
      const cache = await CacheManager.getInstance({
        storage: createMockStorage(),
      });

      const isHealthy = await cache.isStorageHealthy();

      expect(isHealthy).toBe(true);
    });
  });

  describe("close", () => {
    test("should close storage", async () => {
      const cache = await CacheManager.getInstance({
        storage: createMockStorage(),
      });

      await expect(cache.close()).resolves.not.toThrow();
    });
  });

  describe("maybeCleanup", () => {
    test("should not trigger cleanup for non-persistent storage", async () => {
      const cache = await CacheManager.getInstance({
        storage: createMockStorage(false),
        cleanupProbability: 1, // 100% probability
      });

      // Access private method via reflection
      const maybeCleanup = (cache as any).maybeCleanup.bind(cache);
      const storage = (cache as any).storage;

      maybeCleanup();

      // cleanupExpired should not exist on in-memory storage
      expect(storage.isPersistent()).toBe(false);
    });

    test("should respect MIN_CLEANUP_INTERVAL_MS", async () => {
      const cache = await CacheManager.getInstance({
        storage: createMockStorage(),
        cleanupProbability: 1,
      });

      // Simulate persistent storage
      const mockStorage = {
        isPersistent: vi.fn().mockReturnValue(true),
        cleanupExpired: vi.fn().mockResolvedValue(5),
      };
      (cache as any).storage = mockStorage;
      (cache as any).lastCleanupAttempt = Date.now(); // Just cleaned up

      const maybeCleanup = (cache as any).maybeCleanup.bind(cache);
      maybeCleanup();

      // Should not trigger cleanup due to interval
      expect(mockStorage.cleanupExpired).not.toHaveBeenCalled();
    });

    test("should trigger cleanup when probability allows and interval passed", async () => {
      const cache = await CacheManager.getInstance({
        storage: createMockStorage(),
        cleanupProbability: 1, // 100% probability
      });

      // Simulate persistent storage
      const mockStorage = {
        isPersistent: vi.fn().mockReturnValue(true),
        cleanupExpired: vi.fn().mockResolvedValue(5),
      };
      (cache as any).storage = mockStorage;
      (cache as any).lastCleanupAttempt = 0; // Long time ago

      const maybeCleanup = (cache as any).maybeCleanup.bind(cache);
      maybeCleanup();

      // Should trigger cleanup
      expect(mockStorage.cleanupExpired).toHaveBeenCalled();
    });

    test("should not trigger cleanup when already in progress", async () => {
      const cache = await CacheManager.getInstance({
        storage: createMockStorage(),
        cleanupProbability: 1,
      });

      const mockStorage = {
        isPersistent: vi.fn().mockReturnValue(true),
        cleanupExpired: vi.fn().mockResolvedValue(5),
      };
      (cache as any).storage = mockStorage;
      (cache as any).lastCleanupAttempt = 0;
      (cache as any).cleanupInProgress = true; // Already running

      const maybeCleanup = (cache as any).maybeCleanup.bind(cache);
      maybeCleanup();

      expect(mockStorage.cleanupExpired).not.toHaveBeenCalled();
    });

    test("should handle cleanup errors gracefully", async () => {
      const cache = await CacheManager.getInstance({
        storage: createMockStorage(),
        cleanupProbability: 1,
      });

      const mockStorage = {
        isPersistent: vi.fn().mockReturnValue(true),
        cleanupExpired: vi.fn().mockRejectedValue(new Error("Cleanup failed")),
      };
      (cache as any).storage = mockStorage;
      (cache as any).lastCleanupAttempt = 0;

      const maybeCleanup = (cache as any).maybeCleanup.bind(cache);

      // Should not throw
      expect(() => maybeCleanup()).not.toThrow();

      // Wait for async cleanup to complete
      await new Promise((resolve) => setTimeout(resolve, 10));

      // cleanupInProgress should be reset
      expect((cache as any).cleanupInProgress).toBe(false);
    });
  });

  describe("getOrExecute error handling", () => {
    test("should propagate errors from executed function", async () => {
      const cache = await CacheManager.getInstance({
        storage: createMockStorage(),
      });
      const error = new Error("Execution failed");
      const fn = vi.fn().mockRejectedValue(error);

      await expect(cache.getOrExecute(["key"], fn, "user1")).rejects.toThrow(
        "Execution failed",
      );
    });

    test("should remove in-flight request on error", async () => {
      const cache = await CacheManager.getInstance({
        storage: createMockStorage(),
      });
      const error = new Error("Execution failed");
      const fn = vi.fn().mockRejectedValue(error);

      try {
        await cache.getOrExecute(["key"], fn, "user1");
      } catch {
        // Expected
      }

      // Verify in-flight request was cleaned up
      const cacheKey = cache.generateKey(["key"], "user1");
      expect((cache as any).inFlightRequests.has(cacheKey)).toBe(false);
    });

    test("should re-throw ApiError without wrapping", async () => {
      const { ApiError } = await import("../../workspace-client");
      const cache = await CacheManager.getInstance({
        storage: createMockStorage(),
      });
      const apiError = new ApiError(
        "Not Found",
        "NOT_FOUND",
        404,
        undefined,
        [],
      );
      const fn = vi.fn().mockRejectedValue(apiError);

      await expect(cache.getOrExecute(["key"], fn, "user1")).rejects.toThrow(
        apiError,
      );
    });

    test("should re-throw a modular SDK ApiError without wrapping (keeps its status)", async () => {
      const { ModularApiError } = await import("shared/workspace-client");
      const cache = await CacheManager.getInstance({
        storage: createMockStorage(),
      });
      const body = new TextEncoder().encode(
        JSON.stringify({
          error_code: "INVALID_PARAMETER_VALUE",
          message: "Run 1 does not exist.",
        }),
      );
      const apiError = ModularApiError.fromHttpError(400, undefined, body);
      const fn = vi.fn().mockRejectedValue(apiError);

      await expect(cache.getOrExecute(["key"], fn, "user1")).rejects.toBe(
        apiError,
      );
    });

    test("should allow retry after error", async () => {
      const cache = await CacheManager.getInstance({
        storage: createMockStorage(),
      });
      const fn = vi
        .fn()
        .mockRejectedValueOnce(new Error("First attempt failed"))
        .mockResolvedValueOnce("success");

      // First call fails
      await expect(cache.getOrExecute(["key"], fn, "user1")).rejects.toThrow();

      // Second call succeeds
      const result = await cache.getOrExecute(["key"], fn, "user1");
      expect(result).toBe("success");
    });
  });

  describe("strictPersistence mode", () => {
    test("should disable cache when strictPersistence is true and storage unhealthy", async () => {
      // Reset singleton
      (CacheManager as any).instance = null;
      (CacheManager as any).initPromise = null;

      // Pass an unhealthy storage with strictPersistence: true
      const cache = await CacheManager.getInstance({
        storage: createUnhealthyMockStorage(),
        strictPersistence: true,
      });

      // Cache should be disabled
      const fn = vi.fn().mockResolvedValue("result");
      await cache.getOrExecute(["key"], fn, "user1");
      await cache.getOrExecute(["key"], fn, "user1");

      // Function called twice because cache is disabled
      expect(fn).toHaveBeenCalledTimes(2);
    });
  });

  describe("storage fallback", () => {
    test("should fallback to in-memory when provided storage is unhealthy", async () => {
      // Reset singleton
      (CacheManager as any).instance = null;
      (CacheManager as any).initPromise = null;

      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

      // Pass an unhealthy storage, should fallback to in-memory
      const cache = await CacheManager.getInstance({
        storage: createUnhealthyMockStorage(),
        strictPersistence: false,
      });

      // Cache should still work (in-memory fallback)
      await cache.set("test-key", "value");
      const result = await cache.get("test-key");
      expect(result).toBe("value");
      expect(warn).toHaveBeenCalledWith(
        "[appkit:cache]",
        "Configured cache storage failed its health check, using in-memory cache",
      );
      warn.mockRestore();
    });

    test("should use in-memory storage when provided storage health check fails", async () => {
      // Reset singleton
      (CacheManager as any).instance = null;
      (CacheManager as any).initPromise = null;

      const cache = await CacheManager.getInstance({
        storage: createUnhealthyMockStorage(),
        strictPersistence: false,
      });

      // Should be using in-memory storage (not persistent)
      const storage = (cache as any).storage;
      expect(storage.isPersistent()).toBe(false);
    });
  });

  describe("lakebase default storage", () => {
    // Lakebase is only tried when configured
    beforeEach(() => {
      vi.stubEnv("LAKEBASE_ENDPOINT", "projects/p/branches/b/endpoints/e");
    });

    afterEach(() => {
      vi.unstubAllEnvs();
    });

    test("should use Lakebase when no storage provided and Lakebase is available", async () => {
      // Reset singleton
      (CacheManager as any).instance = null;
      (CacheManager as any).initPromise = null;

      // Make pool.query succeed for healthCheck ('SELECT 1')
      mockPoolQuery.mockResolvedValue({
        rows: [{ "?column?": 1 }],
        rowCount: 1,
      });

      const cache = await CacheManager.getInstance({});

      // Storage should be persistent (Lakebase)
      const storage = (cache as any).storage;
      expect(storage.isPersistent()).toBe(true);
      // The startup helper resolves the Postgres user (PGUSER, then currentUser.me())
      expect(initializeLakebasePool).toHaveBeenCalledOnce();
    });

    test("should fallback to in-memory when Lakebase is unavailable", async () => {
      // Reset singleton
      (CacheManager as any).instance = null;
      (CacheManager as any).initPromise = null;

      // Lakebase unhealthy (pool.query fails, default in beforeEach)
      mockPoolQuery.mockRejectedValue(new Error("Connection failed"));

      const cache = await CacheManager.getInstance({});

      // Cache should work (in-memory fallback)
      await cache.set("test-key", "value");
      const result = await cache.get("test-key");
      expect(result).toBe("value");

      // Storage should not be persistent
      const storage = (cache as any).storage;
      expect(storage.isPersistent()).toBe(false);
    });

    test("should disable cache when Lakebase unavailable and strictPersistence is true", async () => {
      // Reset singleton
      (CacheManager as any).instance = null;
      (CacheManager as any).initPromise = null;

      // Lakebase unhealthy (pool.query fails)
      mockPoolQuery.mockRejectedValue(new Error("Connection failed"));

      const cache = await CacheManager.getInstance({
        strictPersistence: true,
      });

      // Cache should be disabled
      const fn = vi.fn().mockResolvedValue("result");
      await cache.getOrExecute(["key"], fn, "user1");
      await cache.getOrExecute(["key"], fn, "user1");

      // Function called twice because cache is disabled
      expect(fn).toHaveBeenCalledTimes(2);
    });

    test("should use in-memory storage when Lakebase health check fails", async () => {
      // Reset singleton
      (CacheManager as any).instance = null;
      (CacheManager as any).initPromise = null;

      // Lakebase unhealthy - pool.query('SELECT 1') fails
      mockPoolQuery.mockRejectedValue(new Error("Health check failed"));

      const cache = await CacheManager.getInstance({});

      // Should be using in-memory storage
      const storage = (cache as any).storage;
      expect(storage.isPersistent()).toBe(false);
    });

    test("should use in-memory storage when Lakebase throws an error", async () => {
      // Reset singleton
      (CacheManager as any).instance = null;
      (CacheManager as any).initPromise = null;

      // Lakebase throws
      mockPoolQuery.mockRejectedValue(new Error("Connection refused"));

      const cache = await CacheManager.getInstance({});

      // Should be using in-memory storage
      const storage = (cache as any).storage;
      expect(storage.isPersistent()).toBe(false);
    });

    describe("fallback logging", () => {
      let warn: ReturnType<typeof vi.spyOn>;

      beforeEach(() => {
        warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        vi.stubEnv("LAKEBASE_ENDPOINT", "");
        vi.stubEnv("PGHOST", "");
      });

      afterEach(() => {
        warn.mockRestore();
        vi.unstubAllEnvs();
      });

      test("warns with the cause and closes the pool when configured Lakebase fails", async () => {
        vi.stubEnv("LAKEBASE_ENDPOINT", "projects/p/branches/b/endpoints/e");
        mockPoolQuery.mockRejectedValue(
          new Error('database "missing" does not exist'),
        );

        const cache = await CacheManager.getInstance({});

        expect((cache as any).storage.isPersistent()).toBe(false);
        expect(mockPoolEnd).toHaveBeenCalled();
        expect(warn).toHaveBeenCalledTimes(1);
        const [prefix, message] = warn.mock.calls[0];
        expect(prefix).toBe("[appkit:cache]");
        expect(message).toContain(
          "Lakebase cache storage unavailable, using in-memory cache",
        );
        expect(message).toContain('database "missing" does not exist');
      });

      test("stays quiet when Lakebase is not configured", async () => {
        const cache = await CacheManager.getInstance({});

        expect((cache as any).storage.isPersistent()).toBe(false);
        expect(warn).not.toHaveBeenCalled();
        // No user lookup (SCIM Me call) for apps without Lakebase
        expect(initializeLakebasePool).not.toHaveBeenCalled();
      });

      test("warns when the Postgres user cannot be resolved", async () => {
        vi.stubEnv("LAKEBASE_ENDPOINT", "projects/p/branches/b/endpoints/e");
        vi.mocked(initializeLakebasePool).mockRejectedValueOnce(
          new Error(
            "Could not determine the PostgreSQL user from the current Databricks credentials.",
          ),
        );

        const cache = await CacheManager.getInstance({});

        expect((cache as any).storage.isPersistent()).toBe(false);
        expect(warn).toHaveBeenCalledTimes(1);
        expect(warn.mock.calls[0][1]).toContain(
          "Could not determine the PostgreSQL user",
        );
      });

      test("warns that the cache is disabled under strictPersistence", async () => {
        await CacheManager.getInstance({ strictPersistence: true });

        expect(warn).toHaveBeenCalledTimes(1);
        expect(warn.mock.calls[0][1]).toContain(
          "Lakebase cache storage unavailable, cache disabled (strictPersistence)",
        );
      });
    });
  });
});
