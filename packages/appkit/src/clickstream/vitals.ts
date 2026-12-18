import {
  onCLS,
  onFCP,
  onINP,
  onLCP,
  onTTFB,
  type MetricType,
} from "web-vitals";

import type { Vital } from "./events";

const thresholds = {
  cls: [0.1, 0.25],
  fcp: [1800, 3000],
  inp: [200, 500],
  lcp: [2500, 4000],
  ttfb: [800, 1800],
} satisfies Record<Vital["name"], [number, number]>;

type Subscriber = (event: Vital, path: string) => void;
function navigationPath() {
  try {
    const navigation = performance.getEntriesByType("navigation")[0];
    if (navigation) return new URL(navigation.name).pathname;
  } catch {
    // Without Navigation Timing, capture the route at init rather than at report time.
  }
  return location.pathname;
}

// web-vitals has no unregister API. Keep its callbacks for the document, not the client lifetime.
let registered = false;
let active: ((event: Vital) => void) | undefined;

function observe(
  name: Vital["name"],
  register: (callback: (metric: MetricType) => void) => void,
) {
  try {
    register(({ value, delta, id }) => {
      if (
        !Number.isFinite(value) ||
        value < 0 ||
        !Number.isFinite(delta) ||
        delta < 0 ||
        !id
      )
        return;
      const [good, poor] = thresholds[name];
      active?.({
        type: "web_vital",
        name,
        value,
        delta,
        sampleId: id,
        rating:
          value <= good ? "good" : value <= poor ? "needs_improvement" : "poor",
      });
    });
  } catch {
    // An unsupported performance API must not disable other metrics.
  }
}

export function subscribe(subscriber: Subscriber, includePath: boolean) {
  const path = includePath ? navigationPath() : "";
  active = (event) => subscriber(event, path);
  if (!registered) {
    registered = true;
    observe("cls", onCLS);
    observe("inp", onINP);
    observe("lcp", onLCP);
    observe("fcp", onFCP);
    observe("ttfb", onTTFB);
  }
  return () => {
    active = undefined;
  };
}
