/**
 * jsdom setup for tests that mount real ECharts instances, plus a helper that
 * reads the option a mounted chart is rendering.
 */
import * as echarts from "echarts/core";
import { vi } from "vitest";

/** Stubs `matchMedia` and the canvas 2D context, which jsdom lacks. */
export function installEChartsEnv() {
  if (!window.matchMedia) {
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      value: (query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      }),
    });
  }
  const contextStub = new Proxy(
    {},
    {
      get(target: Record<string, unknown>, prop: string) {
        if (prop === "measureText") return () => ({ width: 10 });
        if (
          prop === "createLinearGradient" ||
          prop === "createRadialGradient"
        ) {
          return () => ({ addColorStop: () => {} });
        }
        if (!(prop in target)) target[prop] = vi.fn();
        return target[prop];
      },
      set() {
        return true;
      },
    },
  );
  Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
    writable: true,
    value: () => contextStub,
  });
}

/** The option the chart inside `container` renders, or undefined before mount. */
export function chartOption<T = Record<string, unknown>>(
  container: HTMLElement,
): T | undefined {
  const root = container.querySelector("[_echarts_instance_]");
  if (!(root instanceof HTMLElement)) return undefined;
  return echarts.getInstanceByDom(root)?.getOption() as T | undefined;
}
