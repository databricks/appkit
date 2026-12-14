/**
 * Lazy loader for Apache Arrow library.
 * The arrow library is substantial (~200KB+ gzipped), so we only load it
 * when Arrow format is actually used.
 *
 * This module caches the import promise to ensure the library is only
 * loaded once, even if multiple components request it simultaneously.
 */

// ============================================================================
// Lazy Module Loading
// ============================================================================

// Cache the import promise to avoid multiple loads
let arrowModulePromise: Promise<typeof import("apache-arrow")> | null = null;

/**
 * Lazily loads the Apache Arrow library.
 * Returns cached module if already loaded.
 *
 * @example
 * ```typescript
 * const arrow = await getArrowModule();
 * const table = arrow.tableFromIPC(buffer);
 * ```
 */
export async function getArrowModule(): Promise<typeof import("apache-arrow")> {
  if (!arrowModulePromise) {
    arrowModulePromise = import("apache-arrow");
  }
  return arrowModulePromise;
}

// ============================================================================
// Cached Type ID Sets
// ============================================================================

// These are initialized lazily when Arrow is first loaded
let temporalTypeIds: Set<number> | null = null;
let numericTypeIds: Set<number> | null = null;
let stringTypeIds: Set<number> | null = null;
let decimalTypeId: number | null = null;

type ArrowTypeEnum = typeof import("apache-arrow").Type;
type TypeIdKey =
  | "Date"
  | "DateDay"
  | "DateMillisecond"
  | "Timestamp"
  | "TimestampSecond"
  | "TimestampMillisecond"
  | "TimestampMicrosecond"
  | "TimestampNanosecond"
  | "Time"
  | "TimeSecond"
  | "TimeMillisecond"
  | "TimeMicrosecond"
  | "TimeNanosecond"
  | "Int"
  | "Int8"
  | "Int16"
  | "Int32"
  | "Int64"
  | "Uint8"
  | "Uint16"
  | "Uint32"
  | "Uint64"
  | "Float"
  | "Float16"
  | "Float32"
  | "Float64"
  | "Decimal"
  | "Utf8"
  | "LargeUtf8";

/**
 * The Arrow `Type` ids used for field detection. They are part of the Arrow
 * format, so they are fixed; a test checks them against `apache-arrow`. This
 * lets detection run on a Table the app built itself, before (or without)
 * this package ever loading Arrow.
 */
export const ARROW_TYPE_IDS: Readonly<Record<TypeIdKey, number>> = {
  Date: 8,
  DateDay: -13,
  DateMillisecond: -14,
  Timestamp: 10,
  TimestampSecond: -15,
  TimestampMillisecond: -16,
  TimestampMicrosecond: -17,
  TimestampNanosecond: -18,
  Time: 9,
  TimeSecond: -19,
  TimeMillisecond: -20,
  TimeMicrosecond: -21,
  TimeNanosecond: -22,
  Int: 2,
  Int8: -2,
  Int16: -3,
  Int32: -4,
  Int64: -5,
  Uint8: -6,
  Uint16: -7,
  Uint32: -8,
  Uint64: -9,
  Float: 3,
  Float16: -10,
  Float32: -11,
  Float64: -12,
  Decimal: 7,
  Utf8: 5,
  LargeUtf8: 20,
};

function setTypeIdSets(Type: Readonly<Record<TypeIdKey, number>>): void {
  temporalTypeIds = new Set([
    Type.Date,
    Type.DateDay,
    Type.DateMillisecond,
    Type.Timestamp,
    Type.TimestampSecond,
    Type.TimestampMillisecond,
    Type.TimestampMicrosecond,
    Type.TimestampNanosecond,
    Type.Time,
    Type.TimeSecond,
    Type.TimeMillisecond,
    Type.TimeMicrosecond,
    Type.TimeNanosecond,
  ]);

  numericTypeIds = new Set([
    Type.Int,
    Type.Int8,
    Type.Int16,
    Type.Int32,
    Type.Int64,
    Type.Uint8,
    Type.Uint16,
    Type.Uint32,
    Type.Uint64,
    Type.Float,
    Type.Float16,
    Type.Float32,
    Type.Float64,
    Type.Decimal,
  ]);

  stringTypeIds = new Set([Type.Utf8, Type.LargeUtf8]);

  decimalTypeId = Type.Decimal;
}

/**
 * Initializes the type ID sets from the Arrow Type enum.
 * Call this after loading the Arrow module.
 */
export async function initializeTypeIdSets(): Promise<void> {
  if (temporalTypeIds !== null) return; // Already initialized

  const { Type } = await getArrowModule();
  setTypeIdSets(Type satisfies ArrowTypeEnum);
}

/**
 * Initializes the type ID sets synchronously from {@link ARROW_TYPE_IDS} when
 * they are not set yet. An Arrow Table passed as chart `data` never went
 * through `processArrowBuffer`, so detection must not depend on it.
 */
function ensureTypeIdSets(): void {
  if (temporalTypeIds === null) setTypeIdSets(ARROW_TYPE_IDS);
}

/**
 * Returns the cached type ID sets.
 * Initializes them from the fixed Arrow type ids on first use.
 */
export function getTypeIdSets(): {
  temporal: Set<number>;
  numeric: Set<number>;
  string: Set<number>;
} {
  ensureTypeIdSets();
  if (!temporalTypeIds || !numericTypeIds || !stringTypeIds) {
    throw new Error("Arrow type IDs could not be initialized.");
  }
  return {
    temporal: temporalTypeIds,
    numeric: numericTypeIds,
    string: stringTypeIds,
  };
}

/**
 * Returns the Decimal type ID, initializing the type ids on first use.
 */
export function getDecimalTypeId(): number {
  ensureTypeIdSets();
  if (decimalTypeId === null) {
    throw new Error("Arrow type IDs could not be initialized.");
  }
  return decimalTypeId;
}
