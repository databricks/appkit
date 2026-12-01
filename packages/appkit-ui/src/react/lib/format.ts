import { formatLabel } from "../../js/format";

/**
 * Converts field names to human-readable labels
 * @param field - Field name in camelCase or snake_case
 * @returns Formatted label with proper capitalization
 * @example
 * formatFieldLabel("totalCost") // "Total Cost"
 * formatFieldLabel("user_name") // "User Name"
 * formatFieldLabel("revenue") // "Revenue"
 */
export function formatFieldLabel(field: string): string {
  // Strip anything outside the identifier charset before humanizing. Table
  // callers pass a raw `column.id` / `defaultFilterColumn` that has not been
  // through `SAFE_KEY_REGEX`, so the label must not echo arbitrary input.
  return formatLabel(field.replace(/[^a-zA-Z0-9_-]/g, ""));
}

/**
 * Formats byte values into human-readable file sizes
 * @param bytes - The file size in bytes
 * @returns Formatted string (e.g., "1.5 KB", "3.2 MB")
 * @example
 * formatFileSize(512) // "512 B"
 * formatFileSize(1536) // "1.5 KB"
 * formatFileSize(2621440) // "2.5 MB"
 */
export function formatFileSize(bytes: number | undefined): string {
  if (bytes === undefined || bytes === null) return "Unknown";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024)
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

/** Regex for validating field names */
export const SAFE_KEY_REGEX = /^[a-zA-Z_][a-zA-Z0-9_]*$/;
