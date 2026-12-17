import { Readable } from "node:stream";
import { types } from "node:util";

import { isPlainObject } from "../utils/is-plain-object";
import type { RequestScope } from "./request-scope";

const EXCLUDED_FROM_PROXY = new Set([
  "setup",
  "shutdown",
  "attachContext",
  "injectRoutes",
  "getEndpoints",
  "getSkipBodyParsingPaths",
  "abortActiveOperations",
  "clientConfig",
  "constructor",
]);

// Methods that would re-scope a scoped surface to another identity. Only
// these are hidden; other `as*` names (asCsv, asArrow) are ordinary exports.
const IDENTITY_METHODS: ReadonlySet<PropertyKey> = new Set(["asUser"]);

function isIdentityMethod(key: PropertyKey): boolean {
  return IDENTITY_METHODS.has(key);
}

function isNativeStream(value: unknown): boolean {
  return (
    (typeof ReadableStream !== "undefined" &&
      value instanceof ReadableStream) ||
    value instanceof Readable
  );
}

/**
 * Whether a value can run code later and so must run in the caller scope:
 * a function, a Promise, a non-native async iterable, or a plain object
 * reaching one of those through its own properties. Getter properties count,
 * and are not invoked here. Arrays and other objects are plain data, as before.
 */
function needsScope(value: unknown, seen = new Set<object>()): boolean {
  if (typeof value === "function" || value instanceof Promise) return true;
  if (!value || typeof value !== "object" || isNativeStream(value)) {
    return false;
  }
  if (Symbol.asyncIterator in value) return true;
  if (!isPlainObject(value) || seen.has(value)) return false;
  seen.add(value);
  return Reflect.ownKeys(value).some((key) => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return descriptor?.get !== undefined || needsScope(descriptor?.value, seen);
  });
}

/** Preserve identity across callable exports, returned handles, and lazy streams. */
export function scopeApi<T>(
  value: T,
  scope: RequestScope,
  receiver?: unknown,
  preserveIdentityMethods = false,
): T {
  if (typeof value === "function") {
    return new Proxy(value, {
      apply: (fn, thisArg, args) => {
        const result = scope.run(() =>
          Reflect.apply(fn, receiver ?? thisArg, args),
        );
        // Ambient resource guards must not change ordinary SP result objects.
        if (preserveIdentityMethods) return result;
        return scopeApi(result, scope);
      },
      get: (fn, key) =>
        !preserveIdentityMethods && isIdentityMethod(key)
          ? undefined
          : scopeApi(Reflect.get(fn, key), scope, fn, preserveIdentityMethods),
    });
  }
  if (value instanceof Promise) {
    return value.then((result) =>
      scopeApi(result, scope, undefined, preserveIdentityMethods),
    ) as T;
  }
  // Native streams pass through unchanged. The authenticated request already
  // ran inside the caller scope; reading the body is pure data with no
  // deferred identity work, and wrapping would strip getReader/pipe/cancel.
  if (isNativeStream(value)) {
    return value;
  }
  if (value && typeof value === "object" && Symbol.asyncIterator in value) {
    const iterable = value as AsyncIterable<unknown>;
    const wrapIterator = (
      iterator: AsyncIterator<unknown>,
    ): AsyncIterableIterator<unknown> => {
      const finish = iterator.return?.bind(iterator);
      const fail = iterator.throw?.bind(iterator);
      return {
        [Symbol.asyncIterator]() {
          return this;
        },
        next: (...args: [] | [unknown]) =>
          scope.run(() => iterator.next(...args)),
        ...(finish && {
          return: (result?: unknown) => scope.run(() => finish(result)),
        }),
        ...(fail && {
          throw: (error?: unknown) => scope.run(() => fail(error)),
        }),
      };
    };
    if ("next" in value && typeof value.next === "function") {
      return wrapIterator(value as AsyncIterableIterator<unknown>) as T;
    }
    return {
      [Symbol.asyncIterator]: () =>
        wrapIterator(scope.run(() => iterable[Symbol.asyncIterator]())),
    } as T;
  }
  if (isPlainObject(value)) {
    // Plain data results come back unchanged: mutable and identity-stable.
    if (!needsScope(value)) return value;
    const result = Object.create(Object.getPrototypeOf(value));
    for (const key of Reflect.ownKeys(value)) {
      if (!preserveIdentityMethods && isIdentityMethod(key)) continue;
      Object.defineProperty(result, key, {
        enumerable: Object.getOwnPropertyDescriptor(value, key)?.enumerable,
        configurable: true,
        get: () => {
          const member = scope.run(() => Reflect.get(value, key));
          // Data members are returned as-is so repeated reads are identical.
          return needsScope(member)
            ? scopeApi(
                member,
                scope,
                receiver ?? value,
                preserveIdentityMethods,
              )
            : member;
        },
        set: (next: unknown) => {
          Reflect.set(value, key, next);
        },
      });
    }
    return result;
  }
  return value;
}

/**
 * Stricter than scopeApi for ctx.plugins: values read, written, returned or
 * yielded, class members and prototypes included, run in scope and cannot
 * expose asUser; values a plugin hands to a tool's callback are scoped too.
 * Values with no code to run when they cross (plain data without accessors,
 * bytes, dates, native streams, whose bodies are data) pass through, and so do
 * errors, so `instanceof` and error mapping keep working. A handle's prototype
 * is scoped, so it is not instanceof its raw class.
 */
export function createScopeMembrane(scope: RequestScope): <T>(value: T) => T {
  const proxies = new WeakMap<object, object>();
  const originals = new WeakMap<object, object>();
  const callbacks = new WeakMap<object, unknown>();

  const unwrap = (value: unknown): unknown =>
    value !== null && (typeof value === "object" || typeof value === "function")
      ? (originals.get(value) ?? value)
      : value;

  const isLive = (value: unknown, seen = new Set<object>()): boolean => {
    if (typeof value === "function" || value instanceof Promise) return true;
    if (value === null || typeof value !== "object") return false;
    if (
      isNativeStream(value) ||
      ArrayBuffer.isView(value) ||
      types.isAnyArrayBuffer(value) ||
      types.isDate(value) ||
      types.isRegExp(value) ||
      types.isNativeError(value)
    )
      return false;
    if (seen.has(value)) return false;
    seen.add(value);
    const proto = Reflect.getPrototypeOf(value);
    if (
      Symbol.asyncIterator in value ||
      (proto !== Object.prototype &&
        proto !== Array.prototype &&
        proto !== null)
    )
      return true;
    return Reflect.ownKeys(value).some((key) => {
      const own = Reflect.getOwnPropertyDescriptor(value, key);
      // Any accessor runs code, a setter-only one included.
      return (own !== undefined && "get" in own) || isLive(own?.value, seen);
    });
  };

  // A tool's own callback reaches the plugin wrapped, so what the plugin passes it is scoped.
  const toPlugin = (arg: unknown): unknown => {
    const raw = unwrap(arg);
    if (raw !== arg || typeof arg !== "function") return raw;
    let callback = callbacks.get(arg);
    if (!callback) {
      const fn = arg as (...args: unknown[]) => unknown;
      callback = function (this: unknown, ...args: unknown[]) {
        return toPlugin(Reflect.apply(fn, wrap(this), args.map(wrap)));
      };
      callbacks.set(arg, callback);
    }
    return callback;
  };

  const wrap = <T>(value: T): T => {
    if (
      value === null ||
      (typeof value !== "object" && typeof value !== "function")
    )
      return value;
    if (originals.has(value)) return value;
    const cached = proxies.get(value);
    if (cached) return cached as T;
    if (value instanceof Promise) {
      const result = value.then(wrap);
      proxies.set(value, result);
      originals.set(result, value);
      return result as T;
    }
    if (!scope.run(() => isLive(value))) return value;

    const shell =
      typeof value === "function" ? () => {} : Array.isArray(value) ? [] : {};
    const read = (key: PropertyKey) =>
      isIdentityMethod(key)
        ? undefined
        : wrap(scope.run(() => Reflect.get(value, key, value)));
    const proxy = new Proxy(shell, {
      get: (_target, key) => read(key),
      apply: (_target, self, args) => {
        // shortcut: arguments are converted one level; a handle or callback nested inside an argument reaches the plugin as is. Go deeper if a plugin needs that.
        return wrap(
          scope.run(() =>
            Reflect.apply(
              value as (...args: unknown[]) => unknown,
              unwrap(self),
              args.map(toPlugin),
            ),
          ),
        );
      },
      set: (_target, key, next) =>
        scope.run(() => Reflect.set(value, key, toPlugin(next), value)),
      has: (_target, key) =>
        !isIdentityMethod(key) && scope.run(() => Reflect.has(value, key)),
      ownKeys: () =>
        scope
          .run(() => Reflect.ownKeys(value))
          .filter((key) => !isIdentityMethod(key)),
      deleteProperty: (_target, key) =>
        scope.run(() => Reflect.deleteProperty(value, key)),
      defineProperty: (_target, key, descriptor) =>
        scope.run(() => Reflect.defineProperty(value, key, descriptor)),
      getPrototypeOf: () =>
        wrap(scope.run(() => Reflect.getPrototypeOf(value))),
      getOwnPropertyDescriptor: (target, key) => {
        if (isIdentityMethod(key)) return undefined;
        const own = scope.run(() =>
          Reflect.getOwnPropertyDescriptor(value, key),
        );
        if (!own) return undefined;
        if ("get" in own || "set" in own)
          return {
            get: () => read(key),
            set: own.set
              ? (next: unknown) => {
                  scope.run(() =>
                    Reflect.set(value, key, toPlugin(next), value),
                  );
                }
              : undefined,
            enumerable: own.enumerable,
            configurable: true,
          };
        const shellOwn = Reflect.getOwnPropertyDescriptor(target, key);
        if (shellOwn?.configurable === false)
          return {
            value: read(key),
            writable: shellOwn.writable,
            enumerable: shellOwn.enumerable,
            configurable: false,
          };
        return {
          value: read(key),
          writable: own.writable,
          enumerable: own.enumerable,
          configurable: true,
        };
      },
    });
    proxies.set(value, proxy);
    originals.set(proxy, value);
    return proxy as T;
  };
  return wrap;
}

/** Compatibility adapter for direct Plugin.asUser callers. */
export function scopePlugin<T extends object>(
  plugin: T,
  scope: RequestScope,
): T {
  return new Proxy(plugin, {
    get(target, key) {
      if (isIdentityMethod(key)) return undefined;
      const value = Reflect.get(target, key, target);
      if (typeof key === "string" && EXCLUDED_FROM_PROXY.has(key)) return value;
      if (key === "exports" && typeof value === "function") {
        return () =>
          scopeApi(scope.run(() => value.call(target)) ?? {}, scope, target);
      }
      if (typeof value === "function") {
        return (...args: unknown[]) =>
          scope.run(() => Reflect.apply(value, target, args));
      }
      return scopeApi(value, scope, target);
    },
  });
}
