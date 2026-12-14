import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
  CHART_COLOR_VARS_CATEGORICAL,
  CHART_COLOR_VARS_DIVERGING,
  CHART_COLOR_VARS_SEQUENTIAL,
  CHART_UI_VARS,
  FALLBACK_COLORS_CATEGORICAL,
  FALLBACK_COLORS_DIVERGING,
  FALLBACK_COLORS_SEQUENTIAL,
  FALLBACK_UI_TOKENS,
} from "../constants";
import {
  resetThemeCache,
  sampleRampForSeries,
  toEChartsColor,
  withThemeFallback,
  useAllThemeColors,
  useChartUITokens,
  useResolvedColors,
  useThemeColors,
} from "../theme";
import type { ChartColorPalette } from "../types";

/** A categorical palette: the given colors, then the defaults for the rest. */
function withDefaults(...head: string[]): string[] {
  return [...head, ...FALLBACK_COLORS_CATEGORICAL.slice(head.length)];
}

// Create a mock matchMedia function that returns a proper MediaQueryList mock
function createMockMatchMedia() {
  return (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  });
}

describe("useThemeColors", () => {
  // Store original getComputedStyle
  const originalGetComputedStyle = window.getComputedStyle;
  const originalMatchMedia = window.matchMedia;

  beforeEach(() => {
    // Reset the module-level cache before each test
    resetThemeCache();

    // Mock matchMedia
    window.matchMedia = createMockMatchMedia() as typeof window.matchMedia;

    // Reset to empty CSS variables by default
    vi.spyOn(window, "getComputedStyle").mockImplementation(
      () =>
        ({
          getPropertyValue: () => "",
        }) as unknown as CSSStyleDeclaration,
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
    window.getComputedStyle = originalGetComputedStyle;
    window.matchMedia = originalMatchMedia;
  });

  describe("fallback behavior", () => {
    test("returns categorical fallback colors when CSS vars unavailable", () => {
      const { result } = renderHook(() => useThemeColors("categorical"));

      expect(result.current).toEqual(FALLBACK_COLORS_CATEGORICAL);
    });

    test("returns sequential fallback colors when CSS vars unavailable", () => {
      const { result } = renderHook(() => useThemeColors("sequential"));

      expect(result.current).toEqual(FALLBACK_COLORS_SEQUENTIAL);
    });

    test("returns diverging fallback colors when CSS vars unavailable", () => {
      const { result } = renderHook(() => useThemeColors("diverging"));

      expect(result.current).toEqual(FALLBACK_COLORS_DIVERGING);
    });

    test("defaults to categorical when no palette specified", () => {
      const { result } = renderHook(() => useThemeColors());

      expect(result.current).toEqual(FALLBACK_COLORS_CATEGORICAL);
    });
  });

  describe("CSS variable resolution", () => {
    test("reads colors from CSS variables", () => {
      const mockColors = ["#ff0000", "#00ff00", "#0000ff"];

      vi.spyOn(window, "getComputedStyle").mockImplementation(() => {
        let callCount = 0;
        return {
          getPropertyValue: (prop: string) => {
            if (prop.startsWith("--chart-cat-")) {
              const color = mockColors[callCount] || "";
              callCount++;
              return color;
            }
            return "";
          },
        } as unknown as CSSStyleDeclaration;
      });

      const { result } = renderHook(() => useThemeColors("categorical"));

      expect(result.current).toEqual(withDefaults(...mockColors));
    });

    test("filters out empty/invalid CSS variable values", () => {
      vi.spyOn(window, "getComputedStyle").mockImplementation(() => {
        const values: Record<string, string> = {
          "--chart-cat-1": "#ff0000",
          "--chart-cat-2": "", // empty
          "--chart-cat-3": "#0000ff",
          "--chart-cat-4": "   ", // whitespace only
          "--chart-cat-5": "#00ff00",
        };
        return {
          getPropertyValue: (prop: string) => values[prop] || "",
        } as unknown as CSSStyleDeclaration;
      });

      const { result } = renderHook(() => useThemeColors("categorical"));

      // Unset slots take the default color for that slot.
      const expected = withDefaults("#ff0000", "", "#0000ff", "", "#00ff00");
      expected[1] = FALLBACK_COLORS_CATEGORICAL[1];
      expected[3] = FALLBACK_COLORS_CATEGORICAL[3];
      expect(result.current).toEqual(expected);
    });

    test("uses fallback when all CSS variables are empty", () => {
      vi.spyOn(window, "getComputedStyle").mockImplementation(
        () =>
          ({
            getPropertyValue: () => "",
          }) as unknown as CSSStyleDeclaration,
      );

      const { result } = renderHook(() => useThemeColors("categorical"));

      expect(result.current).toEqual(FALLBACK_COLORS_CATEGORICAL);
    });
  });

  describe("return value characteristics", () => {
    test("returns an array of strings", () => {
      const { result } = renderHook(() => useThemeColors());

      expect(Array.isArray(result.current)).toBe(true);
      result.current.forEach((color) => {
        expect(typeof color).toBe("string");
      });
    });

    test("returns at least 8 colors", () => {
      const { result } = renderHook(() => useThemeColors());

      expect(result.current.length).toBeGreaterThanOrEqual(8);
    });

    test("all fallback colors are valid CSS color values", () => {
      const { result } = renderHook(() => useThemeColors());

      result.current.forEach((color) => {
        // Check that it's a valid hsla or hex color
        expect(color).toMatch(/^(hsla?\(|rgba?\(|#)/);
      });
    });
  });

  describe("palette switching", () => {
    test("returns different colors for different palettes", () => {
      const { result: categorical } = renderHook(() =>
        useThemeColors("categorical"),
      );
      const { result: sequential } = renderHook(() =>
        useThemeColors("sequential"),
      );
      const { result: diverging } = renderHook(() =>
        useThemeColors("diverging"),
      );

      // Each palette should return different colors
      expect(categorical.current).not.toEqual(sequential.current);
      expect(sequential.current).not.toEqual(diverging.current);
      expect(categorical.current).not.toEqual(diverging.current);
    });

    test("updates colors when palette prop changes", () => {
      // The hook re-reads CSS variables and updates state when palette changes
      // Since useState initializer runs on first render only, the effect handles updates

      vi.spyOn(window, "getComputedStyle").mockImplementation(() => {
        return {
          getPropertyValue: (prop: string) => {
            if (prop === "--chart-cat-1") return "#cat1";
            if (prop === "--chart-cat-2") return "#cat2";
            if (prop === "--chart-seq-1") return "#seq1";
            if (prop === "--chart-seq-2") return "#seq2";
            return "";
          },
        } as unknown as CSSStyleDeclaration;
      });

      const { result, rerender } = renderHook(
        ({ palette }: { palette: ChartColorPalette }) =>
          useThemeColors(palette),
        { initialProps: { palette: "categorical" as ChartColorPalette } },
      );

      expect(result.current).toEqual(withDefaults("#cat1", "#cat2"));

      // Note: The current implementation only updates colors via effect listeners,
      // not directly on palette change. The initial state is set from getThemeColors
      // but subsequent palette changes just re-subscribe to listeners.
      // This test documents that palette changes require a theme event to trigger update.
      rerender({ palette: "sequential" as ChartColorPalette });

      // The colors won't change immediately since no theme event was fired.
      // The hook re-subscribes listeners but doesn't immediately fetch new colors.
      // This is a potential improvement area in the implementation.
      expect(result.current).toEqual(withDefaults("#cat1", "#cat2"));
    });
  });

  describe("correct CSS variable names per palette", () => {
    test("reads --chart-cat-* variables for categorical palette", () => {
      const getPropertyValueSpy = vi.fn().mockReturnValue("");

      vi.spyOn(window, "getComputedStyle").mockImplementation(
        () =>
          ({
            getPropertyValue: getPropertyValueSpy,
          }) as unknown as CSSStyleDeclaration,
      );

      renderHook(() => useThemeColors("categorical"));

      // Should have called getPropertyValue with categorical CSS vars
      for (const varName of CHART_COLOR_VARS_CATEGORICAL) {
        expect(getPropertyValueSpy).toHaveBeenCalledWith(varName);
      }
    });

    test("reads --chart-seq-* variables for sequential palette", () => {
      const getPropertyValueSpy = vi.fn().mockReturnValue("");

      vi.spyOn(window, "getComputedStyle").mockImplementation(
        () =>
          ({
            getPropertyValue: getPropertyValueSpy,
          }) as unknown as CSSStyleDeclaration,
      );

      renderHook(() => useThemeColors("sequential"));

      // Should have called getPropertyValue with sequential CSS vars
      for (const varName of CHART_COLOR_VARS_SEQUENTIAL) {
        expect(getPropertyValueSpy).toHaveBeenCalledWith(varName);
      }
    });

    test("reads --chart-div-* variables for diverging palette", () => {
      const getPropertyValueSpy = vi.fn().mockReturnValue("");

      vi.spyOn(window, "getComputedStyle").mockImplementation(
        () =>
          ({
            getPropertyValue: getPropertyValueSpy,
          }) as unknown as CSSStyleDeclaration,
      );

      renderHook(() => useThemeColors("diverging"));

      // Should have called getPropertyValue with diverging CSS vars
      for (const varName of CHART_COLOR_VARS_DIVERGING) {
        expect(getPropertyValueSpy).toHaveBeenCalledWith(varName);
      }
    });
  });

  describe("theme change reactivity", () => {
    test("subscribes to matchMedia color scheme changes", () => {
      const addEventListenerSpy = vi.fn();
      const removeEventListenerSpy = vi.fn();

      window.matchMedia = vi.fn().mockImplementation((query) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: addEventListenerSpy,
        removeEventListener: removeEventListenerSpy,
        dispatchEvent: vi.fn(),
      }));

      const { unmount } = renderHook(() => useThemeColors());

      expect(window.matchMedia).toHaveBeenCalledWith(
        "(prefers-color-scheme: dark)",
      );
      expect(addEventListenerSpy).toHaveBeenCalledWith(
        "change",
        expect.any(Function),
      );

      unmount();

      expect(removeEventListenerSpy).toHaveBeenCalledWith(
        "change",
        expect.any(Function),
      );
    });

    test("subscribes to MutationObserver for theme attribute changes", () => {
      const observeSpy = vi.fn();
      const disconnectSpy = vi.fn();

      const MockMutationObserver = vi.fn().mockImplementation(function () {
        return {
          observe: observeSpy,
          disconnect: disconnectSpy,
        };
      });

      window.MutationObserver = MockMutationObserver;

      const { unmount } = renderHook(() => useThemeColors());

      expect(MockMutationObserver).toHaveBeenCalledWith(expect.any(Function));
      expect(observeSpy).toHaveBeenCalledWith(document.documentElement, {
        attributes: true,
        attributeFilter: ["class", "data-theme", "data-mode", "style"],
      });

      unmount();

      expect(disconnectSpy).toHaveBeenCalled();
    });

    test("updates colors when system color scheme changes", () => {
      let matchMediaCallback: () => void = () => {};

      window.matchMedia = vi.fn().mockImplementation((query) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: (_event: string, callback: () => void) => {
          matchMediaCallback = callback;
        },
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      }));

      // Also mock MutationObserver since the effect uses it
      window.MutationObserver = vi.fn().mockImplementation(function () {
        return {
          observe: vi.fn(),
          disconnect: vi.fn(),
        };
      });

      let callCount = 0;
      vi.spyOn(window, "getComputedStyle").mockImplementation(() => {
        return {
          getPropertyValue: (prop: string) => {
            if (prop === "--chart-cat-1") {
              // Return different color on subsequent calls
              return callCount++ === 0 ? "#initial" : "#updated";
            }
            return "";
          },
        } as unknown as CSSStyleDeclaration;
      });

      const { result } = renderHook(() => useThemeColors("categorical"));

      expect(result.current).toEqual(withDefaults("#initial"));

      // Simulate theme change
      act(() => {
        matchMediaCallback();
      });

      expect(result.current).toEqual(withDefaults("#updated"));
    });

    test("updates colors when theme attributes change via MutationObserver", () => {
      let mutationCallback: (mutations: MutationRecord[]) => void = () => {};

      const MockMutationObserver = vi
        .fn()
        .mockImplementation(function (callback) {
          mutationCallback = callback;
          return {
            observe: vi.fn(),
            disconnect: vi.fn(),
          };
        });

      window.MutationObserver = MockMutationObserver;

      let callCount = 0;
      vi.spyOn(window, "getComputedStyle").mockImplementation(() => {
        return {
          getPropertyValue: (prop: string) => {
            if (prop === "--chart-cat-1") {
              return callCount++ === 0 ? "#light" : "#dark";
            }
            return "";
          },
        } as unknown as CSSStyleDeclaration;
      });

      const { result } = renderHook(() => useThemeColors("categorical"));

      expect(result.current).toEqual(withDefaults("#light"));

      // Simulate class attribute change (e.g., adding "dark" class)
      act(() => {
        mutationCallback([{ attributeName: "class" } as MutationRecord]);
      });

      expect(result.current).toEqual(withDefaults("#dark"));
    });
  });

  describe("effect cleanup", () => {
    test("removes all listeners on unmount", () => {
      const removeEventListenerSpy = vi.fn();
      const disconnectSpy = vi.fn();

      window.matchMedia = vi.fn().mockImplementation((query) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: removeEventListenerSpy,
        dispatchEvent: vi.fn(),
      }));

      window.MutationObserver = vi.fn().mockImplementation(function () {
        return {
          observe: vi.fn(),
          disconnect: disconnectSpy,
        };
      });

      const { unmount } = renderHook(() => useThemeColors());

      unmount();

      expect(removeEventListenerSpy).toHaveBeenCalled();
      expect(disconnectSpy).toHaveBeenCalled();
    });

    test("does not churn listeners when palette changes", () => {
      const removeEventListenerSpy = vi.fn();
      const disconnectSpy = vi.fn();
      const addEventListenerSpy = vi.fn();
      const observeSpy = vi.fn();

      window.matchMedia = vi.fn().mockImplementation((query) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: addEventListenerSpy,
        removeEventListener: removeEventListenerSpy,
        dispatchEvent: vi.fn(),
      }));

      window.MutationObserver = vi.fn().mockImplementation(function () {
        return {
          observe: observeSpy,
          disconnect: disconnectSpy,
        };
      });

      const { rerender, unmount } = renderHook(
        ({ palette }: { palette: ChartColorPalette }) =>
          useThemeColors(palette),
        { initialProps: { palette: "categorical" as ChartColorPalette } },
      );

      // Initial setup: one shared listener + observer.
      expect(addEventListenerSpy).toHaveBeenCalledTimes(1);
      expect(observeSpy).toHaveBeenCalledTimes(1);

      // Changing the palette swaps the hook's callback but must NOT re-install
      // the shared listeners — this is the per-render subscription churn the
      // shared subscriber removes.
      rerender({ palette: "sequential" as ChartColorPalette });

      expect(removeEventListenerSpy).not.toHaveBeenCalled();
      expect(disconnectSpy).not.toHaveBeenCalled();
      expect(addEventListenerSpy).toHaveBeenCalledTimes(1);
      expect(observeSpy).toHaveBeenCalledTimes(1);

      // Listeners are torn down only when the hook unmounts.
      unmount();

      expect(removeEventListenerSpy).toHaveBeenCalledTimes(1);
      expect(disconnectSpy).toHaveBeenCalledTimes(1);
    });
  });
});

describe("useAllThemeColors", () => {
  const originalGetComputedStyle = window.getComputedStyle;
  const originalMatchMedia = window.matchMedia;
  const originalMutationObserver = window.MutationObserver;

  beforeEach(() => {
    // Reset the module-level cache before each test
    resetThemeCache();

    // Mock matchMedia
    window.matchMedia = createMockMatchMedia() as typeof window.matchMedia;

    // Mock MutationObserver
    window.MutationObserver = vi.fn().mockImplementation(function () {
      return {
        observe: vi.fn(),
        disconnect: vi.fn(),
      };
    });

    // Reset to empty CSS variables - will use fallbacks
    vi.spyOn(window, "getComputedStyle").mockImplementation(
      () =>
        ({
          getPropertyValue: () => "",
        }) as unknown as CSSStyleDeclaration,
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
    window.getComputedStyle = originalGetComputedStyle;
    window.matchMedia = originalMatchMedia;
    window.MutationObserver = originalMutationObserver;
  });

  test("returns all three color palettes", () => {
    const { result } = renderHook(() => useAllThemeColors());

    expect(result.current).toHaveProperty("categorical");
    expect(result.current).toHaveProperty("sequential");
    expect(result.current).toHaveProperty("diverging");
  });

  test("each palette has at least 8 colors", () => {
    const { result } = renderHook(() => useAllThemeColors());

    expect(result.current.categorical.length).toBeGreaterThanOrEqual(8);
    expect(result.current.sequential.length).toBeGreaterThanOrEqual(8);
    expect(result.current.diverging.length).toBeGreaterThanOrEqual(8);
  });

  test("returns fallback colors when CSS vars unavailable", () => {
    const { result } = renderHook(() => useAllThemeColors());

    expect(result.current.categorical).toEqual(FALLBACK_COLORS_CATEGORICAL);
    expect(result.current.sequential).toEqual(FALLBACK_COLORS_SEQUENTIAL);
    expect(result.current.diverging).toEqual(FALLBACK_COLORS_DIVERGING);
  });

  test("palettes are distinct from each other", () => {
    const { result } = renderHook(() => useAllThemeColors());

    expect(result.current.categorical).not.toEqual(result.current.sequential);
    expect(result.current.sequential).not.toEqual(result.current.diverging);
    expect(result.current.categorical).not.toEqual(result.current.diverging);
  });

  test("each palette contains only string values", () => {
    const { result } = renderHook(() => useAllThemeColors());

    for (const palette of Object.values(result.current)) {
      expect(Array.isArray(palette)).toBe(true);
      palette.forEach((color) => {
        expect(typeof color).toBe("string");
      });
    }
  });
});

describe("useChartUITokens", () => {
  const originalGetComputedStyle = window.getComputedStyle;
  const originalMatchMedia = window.matchMedia;
  const originalMutationObserver = window.MutationObserver;

  beforeEach(() => {
    resetThemeCache();
    window.matchMedia = createMockMatchMedia() as typeof window.matchMedia;
    window.MutationObserver = vi.fn().mockImplementation(function () {
      return {
        observe: vi.fn(),
        disconnect: vi.fn(),
      };
    });
    // Default: empty CSS variables → fallbacks
    vi.spyOn(window, "getComputedStyle").mockImplementation(
      () =>
        ({
          getPropertyValue: () => "",
        }) as unknown as CSSStyleDeclaration,
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
    window.getComputedStyle = originalGetComputedStyle;
    window.matchMedia = originalMatchMedia;
    window.MutationObserver = originalMutationObserver;
  });

  test("returns fallback UI tokens when CSS vars unavailable", () => {
    const { result } = renderHook(() => useChartUITokens());

    expect(result.current).toEqual(FALLBACK_UI_TOKENS);
  });

  test("reads UI tokens from CSS variables by name", () => {
    const values: Record<string, string> = {
      [CHART_UI_VARS.axisLabel]: "rgb(10, 10, 10)",
      [CHART_UI_VARS.axisTitle]: "rgb(20, 20, 20)",
      [CHART_UI_VARS.grid]: "rgb(30, 30, 30)",
      [CHART_UI_VARS.tooltipBg]: "rgb(40, 40, 40)",
    };
    vi.spyOn(window, "getComputedStyle").mockImplementation(
      () =>
        ({
          getPropertyValue: (prop: string) => values[prop] || "",
        }) as unknown as CSSStyleDeclaration,
    );

    const { result } = renderHook(() => useChartUITokens());

    expect(result.current).toEqual({
      axisLabel: "rgb(10, 10, 10)",
      axisTitle: "rgb(20, 20, 20)",
      grid: "rgb(30, 30, 30)",
      tooltipBg: "rgb(40, 40, 40)",
    });
  });

  test("falls back per field when only some UI vars resolve", () => {
    // axisTitle intentionally missing — must fall back without shifting the
    // others (the failure mode of the old positional-array resolution).
    const values: Record<string, string> = {
      [CHART_UI_VARS.axisLabel]: "rgb(10, 10, 10)",
      [CHART_UI_VARS.grid]: "rgb(30, 30, 30)",
    };
    vi.spyOn(window, "getComputedStyle").mockImplementation(
      () =>
        ({
          getPropertyValue: (prop: string) => values[prop] || "",
        }) as unknown as CSSStyleDeclaration,
    );

    const { result } = renderHook(() => useChartUITokens());

    expect(result.current).toEqual({
      axisLabel: "rgb(10, 10, 10)",
      axisTitle: FALLBACK_UI_TOKENS.axisTitle,
      grid: "rgb(30, 30, 30)",
      tooltipBg: FALLBACK_UI_TOKENS.tooltipBg,
    });
  });

  test("reads each UI CSS variable by name", () => {
    const getPropertyValueSpy = vi.fn().mockReturnValue("");
    vi.spyOn(window, "getComputedStyle").mockImplementation(
      () =>
        ({
          getPropertyValue: getPropertyValueSpy,
        }) as unknown as CSSStyleDeclaration,
    );

    renderHook(() => useChartUITokens());

    for (const varName of Object.values(CHART_UI_VARS)) {
      expect(getPropertyValueSpy).toHaveBeenCalledWith(varName);
    }
  });

  // Listener wiring (subscribe/cleanup/ref-counting) is shared via
  // useThemeChangeEffect and covered by useThemeColors + the "shared
  // theme-change subscription" block; here we only assert token values re-resolve.
  describe("theme change reactivity", () => {
    test("updates tokens when system color scheme changes", () => {
      let matchMediaCallback: () => void = () => {};

      window.matchMedia = vi.fn().mockImplementation((query) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: (_event: string, callback: () => void) => {
          matchMediaCallback = callback;
        },
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      }));
      window.MutationObserver = vi.fn().mockImplementation(function () {
        return {
          observe: vi.fn(),
          disconnect: vi.fn(),
        };
      });

      let callCount = 0;
      vi.spyOn(window, "getComputedStyle").mockImplementation(() => {
        return {
          getPropertyValue: (prop: string) => {
            if (prop === CHART_UI_VARS.axisLabel) {
              return callCount++ === 0 ? "rgb(1, 1, 1)" : "rgb(2, 2, 2)";
            }
            return "";
          },
        } as unknown as CSSStyleDeclaration;
      });

      const { result } = renderHook(() => useChartUITokens());

      expect(result.current.axisLabel).toBe("rgb(1, 1, 1)");

      act(() => {
        matchMediaCallback();
      });

      expect(result.current.axisLabel).toBe("rgb(2, 2, 2)");
    });

    test("updates tokens when theme attributes change via MutationObserver", () => {
      let mutationCallback: (mutations: MutationRecord[]) => void = () => {};

      window.MutationObserver = vi.fn().mockImplementation(function (callback) {
        mutationCallback = callback;
        return {
          observe: vi.fn(),
          disconnect: vi.fn(),
        };
      });

      let callCount = 0;
      vi.spyOn(window, "getComputedStyle").mockImplementation(() => {
        return {
          getPropertyValue: (prop: string) => {
            if (prop === CHART_UI_VARS.axisLabel) {
              return callCount++ === 0 ? "rgb(10, 10, 10)" : "rgb(20, 20, 20)";
            }
            return "";
          },
        } as unknown as CSSStyleDeclaration;
      });

      const { result } = renderHook(() => useChartUITokens());

      expect(result.current.axisLabel).toBe("rgb(10, 10, 10)");

      act(() => {
        mutationCallback([{ attributeName: "class" } as MutationRecord]);
      });

      expect(result.current.axisLabel).toBe("rgb(20, 20, 20)");
    });
  });
});

describe("shared theme-change subscription", () => {
  const originalGetComputedStyle = window.getComputedStyle;
  const originalMatchMedia = window.matchMedia;
  const originalMutationObserver = window.MutationObserver;

  beforeEach(() => {
    resetThemeCache();
    vi.spyOn(window, "getComputedStyle").mockImplementation(
      () =>
        ({
          getPropertyValue: () => "",
        }) as unknown as CSSStyleDeclaration,
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
    window.getComputedStyle = originalGetComputedStyle;
    window.matchMedia = originalMatchMedia;
    window.MutationObserver = originalMutationObserver;
  });

  test("installs one shared listener for many hooks and releases it only after the last unmounts", () => {
    const addEventListenerSpy = vi.fn();
    const removeEventListenerSpy = vi.fn();
    window.matchMedia = vi.fn().mockImplementation((query) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: addEventListenerSpy,
      removeEventListener: removeEventListenerSpy,
      dispatchEvent: vi.fn(),
    }));

    const observeSpy = vi.fn();
    const disconnectSpy = vi.fn();
    window.MutationObserver = vi.fn().mockImplementation(function () {
      return {
        observe: observeSpy,
        disconnect: disconnectSpy,
      };
    });

    // Three independent hook instances — what a dashboard with several charts
    // looks like. The old per-hook design installed three listeners + observers.
    const a = renderHook(() => useThemeColors("categorical"));
    const b = renderHook(() => useChartUITokens());
    const c = renderHook(() => useThemeColors("sequential"));

    expect(window.matchMedia).toHaveBeenCalledTimes(1);
    expect(addEventListenerSpy).toHaveBeenCalledTimes(1);
    expect(observeSpy).toHaveBeenCalledTimes(1);

    // Tearing down all but the last keeps the shared listener alive.
    a.unmount();
    b.unmount();
    expect(removeEventListenerSpy).not.toHaveBeenCalled();
    expect(disconnectSpy).not.toHaveBeenCalled();

    // The final unmount releases the shared listener exactly once.
    c.unmount();
    expect(removeEventListenerSpy).toHaveBeenCalledTimes(1);
    expect(disconnectSpy).toHaveBeenCalledTimes(1);
  });
});

describe("useResolvedColors", () => {
  const originalMatchMedia = window.matchMedia;
  beforeEach(() => {
    resetThemeCache();
    window.matchMedia = createMockMatchMedia() as typeof window.matchMedia;
  });
  afterEach(() => {
    resetThemeCache();
    window.matchMedia = originalMatchMedia;
  });

  test("resolves var() tokens against the root element", () => {
    document.documentElement.style.setProperty("--chart-cat-1", "#123456");
    const { result } = renderHook(() =>
      useResolvedColors([
        "var(--chart-cat-1)",
        "#abcdef",
        "var(--missing, #00ff00)",
      ]),
    );
    expect(result.current).toEqual(["#123456", "#abcdef", "#00ff00"]);
    document.documentElement.style.removeProperty("--chart-cat-1");
  });

  test("undefined stays undefined", () => {
    const { result } = renderHook(() => useResolvedColors(undefined));
    expect(result.current).toBeUndefined();
  });
});

describe("toEChartsColor", () => {
  // A fake 2D context: knows a few colors, ignores the rest like a canvas.
  const pixels: Record<string, number[]> = {
    "#ffffff": [255, 255, 255, 255],
    "#000000": [0, 0, 0, 255],
    "oklch(0.6 0.2 30)": [215, 70, 55, 255],
    "rgb(194 65 12 / 50%)": [194, 65, 12, 128],
    rebeccapurple: [102, 51, 153, 255],
  };
  const originalGetContext = HTMLCanvasElement.prototype.getContext;
  beforeEach(() => {
    resetThemeCache();
    let fill = "#000000";
    let painted = [0, 0, 0, 0];
    const context = {
      get fillStyle() {
        return fill;
      },
      set fillStyle(value: string) {
        if (value in pixels) fill = value;
      },
      clearRect: () => {
        painted = [0, 0, 0, 0];
      },
      fillRect: () => {
        painted = pixels[fill];
      },
      getImageData: () => ({ data: painted }),
    };
    HTMLCanvasElement.prototype.getContext = (() =>
      context) as unknown as typeof HTMLCanvasElement.prototype.getContext;
  });
  afterEach(() => {
    HTMLCanvasElement.prototype.getContext = originalGetContext;
    resetThemeCache();
  });

  test("keeps colors ECharts parses", () => {
    for (const color of [
      "#2563eb",
      "#abc",
      "rgba(1, 2, 3, 0.5)",
      "hsl(221, 83%, 53%)",
      "tomato",
    ]) {
      expect(toEChartsColor(color)).toBe(color);
    }
  });

  test("converts oklch, space-separated rgb and newer names to rgba", () => {
    expect(toEChartsColor("oklch(0.6 0.2 30)")).toBe("rgba(215, 70, 55, 1)");
    expect(toEChartsColor(" rgb(194 65 12 / 50%) ")).toBe(
      "rgba(194, 65, 12, 0.502)",
    );
    expect(toEChartsColor("rebeccapurple")).toBe("rgba(102, 51, 153, 1)");
  });

  test("resolves light-dark() and currentColor in the page first", () => {
    pixels["rgb(10, 20, 30)"] = [10, 20, 30, 255];
    const spy = vi
      .spyOn(window, "getComputedStyle")
      .mockImplementation(
        () => ({ color: "rgb(10, 20, 30)" }) as unknown as CSSStyleDeclaration,
      );
    expect(toEChartsColor("light-dark(#111111, #eeeeee)")).toBe(
      "rgba(10, 20, 30, 1)",
    );
    expect(toEChartsColor("currentColor")).toBe("rgba(10, 20, 30, 1)");
    expect(spy).toHaveBeenCalledTimes(2);
    expect(document.documentElement.querySelector("span")).toBeNull();
  });

  test("a theme change converts context colors again", () => {
    pixels["rgb(10, 20, 30)"] = [10, 20, 30, 255];
    pixels["rgb(200, 210, 220)"] = [200, 210, 220, 255];
    let computed = "rgb(10, 20, 30)";
    vi.spyOn(window, "getComputedStyle").mockImplementation(
      () =>
        ({
          color: computed,
          getPropertyValue: () => "",
        }) as unknown as CSSStyleDeclaration,
    );
    window.matchMedia = createMockMatchMedia() as typeof window.matchMedia;
    const custom = renderHook(() => useResolvedColors(["currentColor"]));
    expect(custom.result.current).toEqual(["rgba(10, 20, 30, 1)"]);
    computed = "rgb(200, 210, 220)";
    act(() => {
      document.documentElement.classList.add("dark");
    });
    return waitFor(() =>
      expect(custom.result.current).toEqual(["rgba(200, 210, 220, 1)"]),
    ).finally(() => document.documentElement.classList.remove("dark"));
  });

  test("returns the color unchanged without a canvas", () => {
    HTMLCanvasElement.prototype.getContext = (() =>
      null) as unknown as typeof HTMLCanvasElement.prototype.getContext;
    expect(toEChartsColor("oklch(0.6 0.2 30)")).toBe("oklch(0.6 0.2 30)");
  });

  test("theme variables and custom colors are converted", () => {
    vi.spyOn(window, "getComputedStyle").mockImplementation(
      () =>
        ({
          getPropertyValue: (prop: string) =>
            prop === "--chart-cat-1" ? "oklch(0.6 0.2 30)" : "",
        }) as unknown as CSSStyleDeclaration,
    );
    window.matchMedia = createMockMatchMedia() as typeof window.matchMedia;
    const theme = renderHook(() => useThemeColors("categorical"));
    expect(theme.result.current).toEqual(withDefaults("rgba(215, 70, 55, 1)"));
    const custom = renderHook(() =>
      useResolvedColors(["var(--chart-cat-1)", "rebeccapurple", "#123456"]),
    );
    expect(custom.result.current).toEqual([
      "rgba(215, 70, 55, 1)",
      "rgba(102, 51, 153, 1)",
      "#123456",
    ]);
    vi.restoreAllMocks();
  });
});

describe("invalid and empty colors", () => {
  const originalGetContext = HTMLCanvasElement.prototype.getContext;
  beforeEach(() => {
    resetThemeCache();
    window.matchMedia = createMockMatchMedia() as typeof window.matchMedia;
    // A canvas that knows hex colors only: anything else is invalid.
    let fill = "#000000";
    const context = {
      get fillStyle() {
        return fill;
      },
      set fillStyle(value: string) {
        if (/^#[0-9a-f]{6}$/i.test(value)) fill = value;
      },
      clearRect: () => {},
      fillRect: () => {},
      getImageData: () => ({ data: [1, 2, 3, 255] }),
    };
    HTMLCanvasElement.prototype.getContext = (() =>
      context) as unknown as typeof HTMLCanvasElement.prototype.getContext;
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    HTMLCanvasElement.prototype.getContext = originalGetContext;
    vi.restoreAllMocks();
    resetThemeCache();
  });

  test("an invalid color is undefined and warned about once", () => {
    expect(toEChartsColor("not-a-color")).toBeUndefined();
    expect(toEChartsColor("not-a-color")).toBeUndefined();
    expect(toEChartsColor("")).toBeUndefined();
    expect(console.warn).toHaveBeenCalledTimes(1);
  });

  test("an invalid theme variable takes the default color for its slot", () => {
    vi.spyOn(window, "getComputedStyle").mockImplementation(
      () =>
        ({
          getPropertyValue: (prop: string) =>
            ({ "--chart-cat-1": "#c2410c", "--chart-cat-2": "not-a-color" })[
              prop
            ] ?? "",
        }) as unknown as CSSStyleDeclaration,
    );
    const { result } = renderHook(() => useThemeColors("categorical"));
    expect(result.current).toEqual(withDefaults("#c2410c"));
  });

  test("a ramp keeps only its valid stops", () => {
    vi.spyOn(window, "getComputedStyle").mockImplementation(
      () =>
        ({
          getPropertyValue: (prop: string) =>
            ({
              "--chart-seq-1": "#f7fbff",
              "--chart-seq-2": "oops",
              "--chart-seq-3": "#08306b",
            })[prop] ?? "",
        }) as unknown as CSSStyleDeclaration,
    );
    const { result } = renderHook(() => useThemeColors("sequential"));
    expect(result.current).toEqual(["#f7fbff", "#08306b"]);
  });

  test("custom colors: unresolved var() and invalid entries are undefined", () => {
    const { result } = renderHook(() =>
      useResolvedColors(["var(--nope)", "nope", "#123456"]),
    );
    expect(result.current).toEqual([undefined, undefined, "#123456"]);
  });
});

describe("withThemeFallback", () => {
  const theme = ["#t1", "#t2", "#t3"];

  test("no custom colors, or none valid, uses the theme", () => {
    expect(withThemeFallback(undefined, theme, false)).toBe(theme);
    expect(withThemeFallback([], theme, false)).toBe(theme);
    expect(withThemeFallback([undefined], theme, true)).toBe(theme);
  });

  test("an invalid slot takes the theme color for that slot", () => {
    expect(withThemeFallback(["#a", undefined, "#c"], theme, false)).toEqual([
      "#a",
      "#t2",
      "#c",
    ]);
  });

  test("fewer colors than the theme are padded with the theme's", () => {
    expect(withThemeFallback(["#a"], theme, false)).toEqual([
      "#a",
      "#t2",
      "#t3",
    ]);
    expect(withThemeFallback(["#a"], theme, true)).toEqual(["#a"]);
  });

  test("a ramp drops its invalid stops", () => {
    expect(withThemeFallback(["#a", undefined, "#c"], theme, true)).toEqual([
      "#a",
      "#c",
    ]);
  });
});

describe("inline style theme changes", () => {
  const originalMatchMedia = window.matchMedia;
  beforeEach(() => {
    resetThemeCache();
    window.matchMedia = createMockMatchMedia() as typeof window.matchMedia;
  });
  afterEach(() => {
    document.documentElement.style.removeProperty("--chart-cat-1");
    window.matchMedia = originalMatchMedia;
    resetThemeCache();
  });

  test("setting a chart variable on <html> recolors mounted charts", async () => {
    document.documentElement.style.setProperty("--chart-cat-1", "#111111");
    const { result } = renderHook(() => useThemeColors("categorical"));
    expect(result.current[0]).toBe("#111111");

    act(() => {
      document.documentElement.style.setProperty("--chart-cat-1", "#ff0000");
    });
    await waitFor(() => expect(result.current[0]).toBe("#ff0000"));
  });

  test("setting color-scheme on <html> recolors mounted charts", async () => {
    renderHook(() => useThemeColors("categorical"));
    const spy = vi.spyOn(window, "getComputedStyle");
    act(() => {
      document.documentElement.style.colorScheme = "dark";
    });
    await waitFor(() => expect(spy).toHaveBeenCalled());
    document.documentElement.style.removeProperty("color-scheme");
    spy.mockRestore();
  });

  test("an unrelated style change does not re-read the theme", async () => {
    const { result } = renderHook(() => useThemeColors("categorical"));
    const spy = vi.spyOn(window, "getComputedStyle");
    act(() => {
      document.documentElement.style.setProperty("--scroll-y", "120px");
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(spy).not.toHaveBeenCalled();
    expect(result.current[0]).toBe(FALLBACK_COLORS_CATEGORICAL[0]);
    document.documentElement.style.removeProperty("--scroll-y");
    spy.mockRestore();
  });

  test("an unrelated style change keeps the same colors array", async () => {
    const { result } = renderHook(() => useThemeColors("categorical"));
    const before = result.current;
    act(() => {
      document.documentElement.style.setProperty("overflow", "hidden");
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(result.current).toBe(before);
    document.documentElement.style.removeProperty("overflow");
  });
});

describe("sampleRampForSeries", () => {
  const ramp = ["s1", "s2", "s3", "s4", "s5", "s6", "s7", "s8"];

  test("skips the two steps next to the background", () => {
    expect(sampleRampForSeries(ramp, 2)).toEqual(["s3", "s8"]);
    expect(sampleRampForSeries(ramp, 3)).toEqual(["s3", "s6", "s8"]);
  });

  test("one series takes a strong step", () => {
    expect(sampleRampForSeries(ramp, 1)).toEqual(["s7"]);
  });

  test("7 or 8 series skip fewer steps so colors don't repeat", () => {
    expect(sampleRampForSeries(ramp, 7)).toEqual(ramp.slice(1));
    expect(sampleRampForSeries(ramp, 8)).toEqual(ramp);
    expect(sampleRampForSeries(ramp, 10)).toEqual(ramp);
  });

  test("a short ramp is used as is", () => {
    expect(sampleRampForSeries(["a", "b"], 2)).toEqual(["a", "b"]);
  });
});
