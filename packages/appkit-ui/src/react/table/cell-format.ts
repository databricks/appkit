/** How a DataTable column's cells are shown. Inferred from the values, never from the key. */
type ColumnKind = "number" | "text" | "boolean" | "date" | "timestamp" | "json";

/** Shown for null, undefined and empty-string cells. */
export const EMPTY_CELL = "—";

// A number written as text: optional sign, no leading zero (so "02134" stays a
// code), optional fraction. DECIMAL and BIGINT values arrive in this form.
const NUMERIC_TEXT = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/;
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const TIMESTAMP =
  /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(:\d{2})?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/;

function isEmpty(value: unknown): boolean {
  return value === null || value === undefined || value === "";
}

function kindOf(value: unknown): ColumnKind {
  if (typeof value === "number" || typeof value === "bigint") return "number";
  if (typeof value === "boolean") return "boolean";
  if (value instanceof Date) return "timestamp";
  if (typeof value === "object") return "json";
  const text = String(value);
  if (NUMERIC_TEXT.test(text)) return "number";
  if (DATE_ONLY.test(text)) return "date";
  if (TIMESTAMP.test(text)) return "timestamp";
  return "text";
}

/**
 * Infers a column's kind from all of its non-empty values. Mixed columns are
 * text, so one odd value never reformats the rest.
 */
export function inferColumnKind(values: readonly unknown[]): ColumnKind {
  let kind: ColumnKind | null = null;
  for (const value of values) {
    if (isEmpty(value)) continue;
    const next = kindOf(value);
    if (kind === null) kind = next;
    else if (kind !== next) {
      if (
        (kind === "date" && next === "timestamp") ||
        (kind === "timestamp" && next === "date")
      ) {
        kind = "timestamp";
        continue;
      }
      return "text";
    }
  }
  return kind ?? "text";
}

function formatNumber(value: unknown): string {
  // A double's shortest text can carry float noise (12.333333333333334); 15
  // significant digits is what a double holds. DECIMAL text is kept as written.
  const text =
    typeof value === "number"
      ? String(Number(value.toPrecision(15)))
      : typeof value === "string"
        ? value
        : String(value);
  const [whole, fraction] = text.replace(/^-/, "").split(".");
  // Four-digit integers (years, small counts) read better without a separator.
  const grouped =
    whole.length > 4 ? whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",") : whole;
  const sign = text.startsWith("-") ? "-" : "";
  return fraction !== undefined
    ? `${sign}${grouped}.${fraction}`
    : `${sign}${grouped}`;
}

function formatTimestamp(value: unknown): string {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime())
      ? EMPTY_CELL
      : value.toISOString().replace("T", " ").slice(0, 19);
  }
  const match = TIMESTAMP.exec(String(value));
  if (!match) return String(value);
  // Wall-clock text as written: the same for every viewer.
  return `${match[1]} ${match[2]}${match[3] ?? ""}${match[4] === "Z" ? " UTC" : match[4] ? ` ${match[4]}` : ""}`;
}

/** A boolean cell's value: real booleans, 1/0, and "true"/"false" (or "1"/"0") text. */
function isTrue(value: unknown): boolean {
  if (typeof value === "string") {
    const text = value.trim().toLowerCase();
    return text !== "false" && text !== "0";
  }
  return Boolean(value);
}

/** Formats one cell by its column kind, at full precision. */
export function formatCell(value: unknown, kind: ColumnKind): string {
  if (isEmpty(value)) return EMPTY_CELL;
  switch (kind) {
    case "number":
      return formatNumber(value);
    case "boolean":
      return isTrue(value) ? "true" : "false";
    case "timestamp":
      return formatTimestamp(value);
    case "json":
      return typeof value === "object" ? JSON.stringify(value) : String(value);
    default:
      return typeof value === "object" ? JSON.stringify(value) : String(value);
  }
}
