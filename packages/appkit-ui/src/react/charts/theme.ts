import { color as zrColor } from "echarts/core";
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
// Color normalization
// ============================================================================

/** 1×1 canvas used to convert colors to rgba; null where there is no canvas. */
let colorProbe: CanvasRenderingContext2D | null | undefined;
const normalizedColors = new Map<string, string | undefined>();
const warnedColors = new Set<string>();

function warnInvalidColor(color: string): void {
  if (warnedColors.has(color)) return;
  warnedColors.add(color);
  console.warn(
    `[appkit-ui] chart color "${color}" is not a valid CSS color; the theme's color is used instead.`,
  );
}

/**
 * Colors whose value depends on the element and color scheme. A detached
 * canvas resolves them as black or the light branch, so they are first
 * resolved on an element in the page.
 */
const CONTEXT_COLOR =
  /currentcolor|light-dark\(|^(?:canvas|canvastext|linktext|visitedtext|activetext|buttonface|buttontext|buttonborder|field|fieldtext|highlight|highlighttext|selecteditem|selecteditemtext|mark|marktext|graytext|accentcolor|accentcolortext)$/i;

function resolveInPage(value: string): string {
  const element = document.createElement("span");
  element.style.display = "none";
  element.style.color = value;
  document.documentElement.appendChild(element);
  const computed = getComputedStyle(element).color;
  element.remove();
  return typeof computed === "string" && computed ? computed : value;
}

function getColorProbe(): CanvasRenderingContext2D | null {
  if (colorProbe === undefined) {
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    colorProbe = canvas.getContext("2d", { willReadFrequently: true }) ?? null;
  }
  return colorProbe;
}

/**
 * Converts a CSS color to one ECharts can parse. The canvas draws `oklch()`,
 * `lab()`, `color(display-p3 …)`, `color-mix()` and space-separated
 * `rgb(1 2 3)`, but ECharts derives hover, legend-highlight and heatmap colors
 * with zrender's parser, which only knows hex, comma `rgb()`/`hsl()` and CSS3
 * names. On those colors the derived color was undefined: hovered bars,
 * slices, lines and points vanished and heatmaps drew black. Colors zrender
 * already parses pass through; the rest are painted on a 1×1 canvas and read
 * back as `rgba()` (out-of-gamut colors are mapped to sRGB). Returns
 * undefined for an empty or invalid color (including an unresolved `var()`),
 * which the canvas would skip, so the mark kept the last color drawn or none.
 * Without a canvas (SSR, jsdom) the color is returned as is.
 */
export function toEChartsColor(color: string): string | undefined {
  const value = color.trim();
  if (!value) return undefined;
  if (zrColor.parse(value)) return value;
  if (typeof document === "undefined") return value;
  if (normalizedColors.has(value)) return normalizedColors.get(value);

  const probe = getColorProbe();
  if (!probe) return value;
  const paint = CONTEXT_COLOR.test(value) ? resolveInPage(value) : value;
  // An invalid color leaves fillStyle unchanged, whichever color it was.
  probe.fillStyle = "#ffffff";
  probe.fillStyle = paint;
  const afterWhite = probe.fillStyle;
  probe.fillStyle = "#000000";
  probe.fillStyle = paint;
  const invalid = afterWhite === "#ffffff" && probe.fillStyle === "#000000";
  probe.clearRect(0, 0, 1, 1);
  probe.fillRect(0, 0, 1, 1);
  const pixel = probe.getImageData?.(0, 0, 1, 1)?.data;
  const result = invalid
    ? undefined
    : pixel && pixel.length >= 4
      ? `rgba(${pixel[0]}, ${pixel[1]}, ${pixel[2]}, ${Math.round((pixel[3] / 255) * 1000) / 1000})`
      : value;
  if (invalid) warnInvalidColor(value);

  if (normalizedColors.size > 256) normalizedColors.clear();
  normalizedColors.set(value, result);
  return result;
}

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
  // `light-dark()` and `currentColor` convert differently after a change.
  normalizedColors.clear();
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

  // Compute colors from CSS variables. A categorical slot that is unset or
  // invalid takes the default color for that slot: an invalid value used to
  // hide its series, and a short palette repeated one color on every series.
  // A ramp (sequential, diverging) keeps only its valid stops, in order.
  const styles = getComputedStyle(document.documentElement);
  const values = config.vars.map((varName) => {
    const value = styles.getPropertyValue(varName).trim();
    return value ? toEChartsColor(value) : undefined;
  });

  let result: string[];
  if (!values.some(Boolean)) result = config.fallback;
  else if (palette === "categorical") {
    result = values.map((value, i) => value ?? config.fallback[i]);
  } else result = values.filter((value) => value !== undefined);

  // Cache the result
  colorCache.set(palette, result);

  return result;
}

/**
 * Gets the chart UI tokens (axis text, titles, grid lines) with caching.
 * Authored in `hsla` because ECharts/zrender cannot parse the `oklch` semantic
 * tokens.
 */
function getThemeUITokens(): ChartUITokens {
  if (typeof window === "undefined") return FALLBACK_UI_TOKENS;

  if (uiTokenCache) return uiTokenCache;

  const styles = getComputedStyle(document.documentElement);
  const read = (varName: string, fallback: string): string => {
    const value = styles.getPropertyValue(varName).trim();
    return value || fallback;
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

/**
 * The `--chart-*` and `color-scheme` declarations in the root element's inline
 * style. `color-scheme` picks the side of every `light-dark()` chart color.
 */
function chartVarsInStyle(): string {
  const style = document.documentElement.getAttribute("style") ?? "";
  return (
    style.match(/(?:--chart-[\w-]+|color-scheme)\s*:[^;]*/g)?.join(";") ?? ""
  );
}

function ensureListening(): void {
  if (teardownListeners) return;

  const mediaQuery = window.matchMedia("(prefers-color-scheme: dark)");
  mediaQuery.addEventListener("change", handleThemeChange);

  // `style`: theme and brand pickers set the chart variables and `color-scheme`
  // with `document.documentElement.style`, which charts missed. Other
  // inline style writes (scroll lock, scroll position vars) are ignored.
  let chartStyle = chartVarsInStyle();
  const observer = new MutationObserver((mutations) => {
    const next = chartVarsInStyle();
    const chartVarsChanged = next !== chartStyle;
    chartStyle = next;
    if (
      chartVarsChanged ||
      mutations.some((mutation) => mutation.attributeName !== "style")
    ) {
      handleThemeChange();
    }
  });
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["class", "data-theme", "data-mode", "style"],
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
  warnedColors.clear();
  colorProbe = undefined;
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

/** Keeps the previous array when the colors are the same, so charts don't rebuild. */
function keepIfSame<T>(prev: T[] | undefined, next: T[] | undefined) {
  return prev &&
    next &&
    prev.length === next.length &&
    prev.every((color, i) => color === next[i])
    ? prev
    : next;
}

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
    setColors((prev) => keepIfSame(prev, getThemeColors(palette)) ?? prev);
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
    setTokens((prev) => {
      const next = getThemeUITokens();
      return (Object.keys(next) as (keyof ChartUITokens)[]).every(
        (key) => prev[key] === next[key],
      )
        ? prev
        : next;
    });
  }, []);

  useThemeChangeEffect(updateTokens);

  return tokens;
}

const CSS_VAR_PATTERN = /^var\(\s*(--[\w-]+)\s*(?:,\s*(.+?)\s*)?\)$/;

/**
 * Resolves `var(--name)` and `var(--name, fallback)` colors against the root
 * element's computed style. ECharts draws on a canvas and can't resolve
 * `var()`. Every color is then converted to one ECharts parses; an invalid or
 * unresolved color becomes undefined ({@link toEChartsColor}).
 */
function resolveColors(colors: string[]): (string | undefined)[] {
  if (typeof window === "undefined") return colors;
  const styles = colors.some((color) => CSS_VAR_PATTERN.test(color.trim()))
    ? getComputedStyle(document.documentElement)
    : undefined;
  return colors.map((color) => {
    const match = styles && CSS_VAR_PATTERN.exec(color.trim());
    if (!match) return toEChartsColor(color);
    const value = styles.getPropertyValue(match[1]).trim();
    return toEChartsColor(value || match[2] || color);
  });
}

/**
 * Hook that resolves theme tokens in custom `colors` (`var(--chart-cat-1)`)
 * to concrete colors, again whenever the theme changes.
 */
export function useResolvedColors(
  colors: string[] | undefined,
): (string | undefined)[] | undefined {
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
    setResolved((prev) =>
      keepIfSame(
        prev,
        colorsRef.current ? resolveColors(colorsRef.current) : undefined,
      ),
    );
  }, []);
  useThemeChangeEffect(update);

  return resolved;
}

/**
 * Custom colors with gaps filled from the theme. An empty `colors` array drew
 * nothing (`colors[i % 0]`), and an invalid entry drew no series or reused the
 * last color. Series and slices take the theme color for an invalid or
 * missing slot; a heatmap ramp drops the invalid stops.
 */
export function withThemeFallback(
  custom: (string | undefined)[] | undefined,
  theme: string[],
  ramp: boolean,
): string[] {
  if (!custom) return theme;
  const valid = custom.filter((color) => color !== undefined);
  if (valid.length === 0) return theme;
  if (ramp) return valid;
  const colors = custom.map((color, i) => color ?? theme[i % theme.length]);
  // Fewer colors than the theme has: the rest come from the theme, so a
  // single custom color no longer paints every series the same.
  for (let i = colors.length; i < theme.length; i++) colors.push(theme[i]);
  return colors;
}

/**
 * Colors for `count` series or slices drawn from a sequential ramp. The first
 * steps sit next to the background (near white in light mode, near black in
 * dark mode), so series 1 used to be almost invisible: up to two are skipped
 * (fewer when 7 or 8 series each need a color), and the series are spread over
 * the rest of the ramp.
 */
export function sampleRampForSeries(ramp: string[], count: number): string[] {
  // Skip up to two light steps, fewer when more series need their own color.
  const skip = Math.max(0, Math.min(2, ramp.length - Math.max(count, 2)));
  const usable = ramp.slice(skip);
  if (count <= 1) return [usable[Math.floor((usable.length * 2) / 3)]];
  if (count >= usable.length) return usable;
  return Array.from(
    { length: count },
    (_, i) => usable[Math.round((i * (usable.length - 1)) / (count - 1))],
  );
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
