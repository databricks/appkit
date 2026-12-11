import { useCallback, useEffect, useRef, useState } from "react";

import {
  CHART_COLOR_VARS_CATEGORICAL,
  CHART_COLOR_VARS_DIVERGING,
  CHART_COLOR_VARS_SEQUENTIAL,
  CHART_UI_VARS,
  FALLBACK_COLORS_CATEGORICAL,
  FALLBACK_COLORS_DIVERGING,
  FALLBACK_COLORS_SEQUENTIAL,
  FALLBACK_UI_TOKENS,
} from "./constants";
import type { ChartColorPalette, ChartUITokens } from "./types";

// ============================================================================
// Theme Colors (resolved from CSS variables)
// ============================================================================

const PALETTE_CONFIG: Record<
  ChartColorPalette,
  { vars: readonly string[]; fallback: string[] }
> = {
  categorical: {
    vars: CHART_COLOR_VARS_CATEGORICAL,
    fallback: FALLBACK_COLORS_CATEGORICAL,
  },
  sequential: {
    vars: CHART_COLOR_VARS_SEQUENTIAL,
    fallback: FALLBACK_COLORS_SEQUENTIAL,
  },
  diverging: {
    vars: CHART_COLOR_VARS_DIVERGING,
    fallback: FALLBACK_COLORS_DIVERGING,
  },
};

// ============================================================================
// Module-Level Caching
// ============================================================================

/**
 * Cache for computed theme colors to avoid repeated CSS variable lookups.
 * Cache is cleared when theme change events fire (MutationObserver/matchMedia).
 */
const colorCache = new Map<string, string[]>();

/** Cache for the computed chart UI tokens (axis text, grid lines). */
let uiTokenCache: ChartUITokens | null = null;

/** Clears both theme caches (palette colors + UI tokens). */
function clearThemeCaches(): void {
  colorCache.clear();
  uiTokenCache = null;
}

// ============================================================================
// Color Normalization (for ECharts/zrender)
// ============================================================================

/**
 * Colors zrender's own parser understands: hex, and comma-separated
 * `rgb[a]()` / `hsl[a]()`. These pass through untouched.
 */
const ZRENDER_SAFE_COLOR =
  /^(#[0-9a-f]{3,4}|#[0-9a-f]{6}|#[0-9a-f]{8}|(rgb|hsl)a?\([^()]*,[^()]*\))$/i;

/** Normalized results, keyed by the input color string. */
const normalizedColorCache = new Map<string, string>();

let probeContext: CanvasRenderingContext2D | null | undefined;

/** Lazily creates a 1x1 canvas context used to let the browser parse colors. */
function getProbeContext(): CanvasRenderingContext2D | null {
  if (probeContext !== undefined) return probeContext;
  try {
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    probeContext = canvas.getContext("2d", { willReadFrequently: true });
  } catch {
    probeContext = null;
  }
  return probeContext;
}

/**
 * Converts any CSS color the browser understands (`oklch()`, `lab()`,
 * space-separated `hsl(221 83% 53%)`, named colors, ...) into an `rgba()`
 * string zrender can parse.
 *
 * Why: ECharts draws the hover (emphasis) state by darkening the series color
 * with zrender's color parser. When that parser can't read the color, the
 * hovered fill becomes `undefined` and the bar/slice turns invisible, even
 * though the browser canvas painted the resting state fine.
 *
 * The color is painted onto a 1x1 canvas and read back as sRGB pixels, which
 * also gamut-maps wide-gamut colors. Strings the browser rejects, and
 * environments without a 2D canvas (SSR, jsdom), return the input unchanged.
 *
 * @param color - Any CSS color string.
 * @returns A zrender-parseable color string, or the input if it can't be converted.
 * @internal
 */
export function toEChartsColor(color: string): string {
  const value = color.trim();
  if (!value || ZRENDER_SAFE_COLOR.test(value)) return value;
  if (typeof document === "undefined") return value;

  const cached = normalizedColorCache.get(value);
  if (cached !== undefined) return cached;

  const ctx = getProbeContext();
  if (!ctx) return value;

  // An invalid color leaves fillStyle unchanged; two different sentinels tell
  // "invalid" apart from a valid color that equals one of them.
  ctx.fillStyle = "#000000";
  ctx.fillStyle = value;
  const first = ctx.fillStyle;
  ctx.fillStyle = "#ffffff";
  ctx.fillStyle = value;
  if (first === "#000000" && ctx.fillStyle === "#ffffff") {
    normalizedColorCache.set(value, value);
    return value;
  }

  ctx.clearRect(0, 0, 1, 1);
  ctx.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
  const alpha = Math.round((a / 255) * 1000) / 1000;
  const result = `rgba(${r}, ${g}, ${b}, ${alpha})`;

  normalizedColorCache.set(value, result);
  return result;
}

/**
 * Resets the normalized-color cache and probe canvas. Used by tests.
 * @internal
 */
export function resetColorNormalization(): void {
  normalizedColorCache.clear();
  probeContext = undefined;
}

/**
 * Gets theme colors with module-level caching.
 * Avoids repeated CSS variable lookups for the same palette within a theme.
 */
function getThemeColors(palette: ChartColorPalette = "categorical"): string[] {
  const config = PALETTE_CONFIG[palette];

  if (typeof window === "undefined") return config.fallback;

  // Return cached colors if available
  const cached = colorCache.get(palette);
  if (cached) {
    return cached;
  }

  // Compute colors from CSS variables
  const styles = getComputedStyle(document.documentElement);
  const colors: string[] = [];

  for (const varName of config.vars) {
    const value = styles.getPropertyValue(varName).trim();
    if (value) colors.push(toEChartsColor(value));
  }

  const result = colors.length > 0 ? colors : config.fallback;

  // Cache the result
  colorCache.set(palette, result);

  return result;
}

/**
 * Gets the chart UI tokens (axis text, titles, grid lines) with caching.
 * Authored in `hsla`; other formats (e.g. `oklch`) are normalized with
 * {@link toEChartsColor} because ECharts/zrender cannot parse them.
 */
function getThemeUITokens(): ChartUITokens {
  if (typeof window === "undefined") return FALLBACK_UI_TOKENS;

  if (uiTokenCache) return uiTokenCache;

  const styles = getComputedStyle(document.documentElement);
  const read = (varName: string, fallback: string): string => {
    const value = styles.getPropertyValue(varName).trim();
    return value ? toEChartsColor(value) : fallback;
  };

  uiTokenCache = {
    axisLabel: read(CHART_UI_VARS.axisLabel, FALLBACK_UI_TOKENS.axisLabel),
    axisTitle: read(CHART_UI_VARS.axisTitle, FALLBACK_UI_TOKENS.axisTitle),
    grid: read(CHART_UI_VARS.grid, FALLBACK_UI_TOKENS.grid),
    tooltipBg: read(CHART_UI_VARS.tooltipBg, FALLBACK_UI_TOKENS.tooltipBg),
  };

  return uiTokenCache;
}

// ============================================================================
// Theme Change Subscription (shared)
// ============================================================================

// One shared, ref-counted matchMedia + MutationObserver for the whole module: a
// theme change clears the caches once, then notifies every subscribed hook.
const subscribers = new Set<() => void>();
let teardownListeners: (() => void) | null = null;

function handleThemeChange(): void {
  clearThemeCaches();
  // Snapshot: a subscriber may add/remove itself during iteration.
  for (const notify of [...subscribers]) notify();
}

function ensureListening(): void {
  if (teardownListeners) return;

  const mediaQuery = window.matchMedia("(prefers-color-scheme: dark)");
  mediaQuery.addEventListener("change", handleThemeChange);

  const observer = new MutationObserver(handleThemeChange);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["class", "data-theme", "data-mode"],
  });

  teardownListeners = () => {
    mediaQuery.removeEventListener("change", handleThemeChange);
    observer.disconnect();
  };
}

/**
 * Resets all module-level theme state: clears both caches and drops the shared
 * subscription (removing the matchMedia/MutationObserver listeners). Used by
 * tests to isolate runs; the runtime only ever clears caches.
 * @internal
 */
export function resetThemeCache(): void {
  clearThemeCaches();
  subscribers.clear();
  teardownListeners?.();
  teardownListeners = null;
}

/**
 * Subscribes `onChange` to theme changes (system color scheme via matchMedia, or
 * a theme attribute on the root element). Listeners are shared and ref-counted,
 * so each hook subscribes once per mount regardless of how `onChange`'s identity
 * changes between renders.
 */
function useThemeChangeEffect(onChange: () => void): void {
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  useEffect(() => {
    const subscriber = () => onChangeRef.current();
    subscribers.add(subscriber);
    ensureListening();

    return () => {
      subscribers.delete(subscriber);
      if (subscribers.size === 0 && teardownListeners) {
        teardownListeners();
        teardownListeners = null;
      }
    };
  }, []);
}

// ============================================================================
// Hooks
// ============================================================================

/**
 * Hook to get theme colors with automatic updates on theme change.
 * Re-resolves CSS variables when color scheme or theme attributes change.
 *
 * @param palette - Color palette type: "categorical" (default), "sequential", or "diverging"
 */
export function useThemeColors(
  palette: ChartColorPalette = "categorical",
): string[] {
  const [colors, setColors] = useState<string[]>(() =>
    typeof window === "undefined"
      ? PALETTE_CONFIG[palette].fallback
      : getThemeColors(palette),
  );

  // Re-resolve colors when the theme changes.
  const updateColors = useCallback(() => {
    setColors(getThemeColors(palette));
  }, [palette]);

  useThemeChangeEffect(updateColors);

  return colors;
}

/**
 * Hook to get the chart UI tokens (axis text, titles, grid lines) with automatic
 * updates on theme change. Pass the result into the ECharts option builders so
 * axis labels, lines, legends, and titles follow the active theme.
 */
export function useChartUITokens(): ChartUITokens {
  const [tokens, setTokens] = useState<ChartUITokens>(() =>
    typeof window === "undefined" ? FALLBACK_UI_TOKENS : getThemeUITokens(),
  );

  // Re-resolve tokens when the theme changes.
  const updateTokens = useCallback(() => {
    setTokens(getThemeUITokens());
  }, []);

  useThemeChangeEffect(updateTokens);

  return tokens;
}

const CSS_VAR_PATTERN = /^var\(\s*(--[\w-]+)\s*(?:,\s*(.+?)\s*)?\)$/;

/**
 * Resolves `var(--name)` and `var(--name, fallback)` colors against the root
 * element's computed style, then normalizes every color with
 * {@link toEChartsColor}. ECharts draws on a canvas and can't resolve `var()`
 * (an unresolved token draws grey), and its hover state can't parse `oklch()`.
 */
function resolveColors(colors: string[]): string[] {
  if (typeof window === "undefined") return colors;
  const hasVar = colors.some((color) => CSS_VAR_PATTERN.test(color.trim()));
  const styles = hasVar ? getComputedStyle(document.documentElement) : null;
  return colors.map((color) => {
    const match = styles ? CSS_VAR_PATTERN.exec(color.trim()) : null;
    if (!match || !styles) return toEChartsColor(color);
    const value = styles.getPropertyValue(match[1]).trim();
    return value ? toEChartsColor(value) : toEChartsColor(match[2] || color);
  });
}

/**
 * Hook that resolves theme tokens in custom `colors` (`var(--chart-cat-1)`)
 * to concrete colors, again whenever the theme changes.
 */
export function useResolvedColors(
  colors: string[] | undefined,
): string[] | undefined {
  const key = colors?.join("|");
  const [resolved, setResolved] = useState(() =>
    colors ? resolveColors(colors) : undefined,
  );
  const colorsRef = useRef(colors);
  colorsRef.current = colors;

  // Re-resolve when the colors change by content, not array identity.
  useEffect(() => {
    setResolved(
      colorsRef.current ? resolveColors(colorsRef.current) : undefined,
    );
  }, [key]);

  const update = useCallback(() => {
    setResolved(
      colorsRef.current ? resolveColors(colorsRef.current) : undefined,
    );
  }, []);
  useThemeChangeEffect(update);

  return resolved;
}

/**
 * Hook to get all three color palettes at once.
 * Useful when a component needs access to multiple palette types.
 */
export function useAllThemeColors(): {
  categorical: string[];
  sequential: string[];
  diverging: string[];
} {
  const categorical = useThemeColors("categorical");
  const sequential = useThemeColors("sequential");
  const diverging = useThemeColors("diverging");

  return { categorical, sequential, diverging };
}
