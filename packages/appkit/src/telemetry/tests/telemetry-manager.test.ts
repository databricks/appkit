import { context, metrics, trace } from "@opentelemetry/api";
import { logs } from "@opentelemetry/api-logs";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { TelemetryManager } from "../telemetry-manager";

// Mock only exporters to prevent network calls
vi.mock("@opentelemetry/exporter-trace-otlp-proto", () => ({
  // Function impl: vitest 4 requires it for mocks called with `new`.
  OTLPTraceExporter: vi.fn(function () {
    return {
      export: vi.fn((_spans, callback) => callback({ code: 0 })),
      shutdown: vi.fn().mockResolvedValue(undefined),
      forceFlush: vi.fn().mockResolvedValue(undefined),
    };
  }),
}));

vi.mock("@opentelemetry/exporter-metrics-otlp-proto", () => ({
  // Function impl: vitest 4 requires it for mocks called with `new`.
  OTLPMetricExporter: vi.fn(function () {
    return {
      export: vi.fn((_metrics, callback) => callback({ code: 0 })),
      shutdown: vi.fn().mockResolvedValue(undefined),
      forceFlush: vi.fn().mockResolvedValue(undefined),
    };
  }),
}));

vi.mock("@opentelemetry/exporter-logs-otlp-proto", () => ({
  // Function impl: vitest 4 requires it for mocks called with `new`.
  OTLPLogExporter: vi.fn(function () {
    return {
      export: vi.fn((_logs, callback) => callback({ code: 0 })),
      shutdown: vi.fn().mockResolvedValue(undefined),
      forceFlush: vi.fn().mockResolvedValue(undefined),
    };
  }),
}));

// Mock resource detection to avoid env complexity
vi.mock("@opentelemetry/resources", async () => {
  const actual = await vi.importActual<
    typeof import("@opentelemetry/resources")
  >("@opentelemetry/resources");
  return {
    ...actual,
    detectResources: vi.fn(() => {
      return actual.resourceFromAttributes({
        "host.name": "test-host",
      });
    }),
  };
});

// Mock auto-instrumentations to avoid side effects
vi.mock("@opentelemetry/auto-instrumentations-node", () => ({
  getNodeAutoInstrumentations: vi.fn(() => []),
}));

describe("TelemetryManager", () => {
  let originalEnv: NodeJS.ProcessEnv;

  beforeEach(() => {
    originalEnv = { ...process.env };
    vi.clearAllMocks();
    // @ts-expect-error - accessing private static property for testing
    TelemetryManager.instance = undefined;
    // OTel's registerGlobal is allowOverride=false: a global registered by one
    // test would make the next test's registration a silent no-op. Reset all
    // global providers so each test starts clean.
    trace.disable();
    metrics.disable();
    logs.disable();
    context.disable();
  });

  afterEach(() => {
    process.env = originalEnv;
    trace.disable();
    metrics.disable();
    logs.disable();
    context.disable();
  });

  test("getInstance() should return singleton instance", () => {
    const instance1 = TelemetryManager.getInstance();
    const instance2 = TelemetryManager.getInstance();

    expect(instance1).toBe(instance2);
  });

  test("should call detectResources when initializing", async () => {
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "http://localhost:4318";

    const { detectResources } = await import("@opentelemetry/resources");
    vi.clearAllMocks();

    TelemetryManager.initialize({
      serviceName: "test-service-config",
    });

    expect(detectResources).toHaveBeenCalled();
  });

  test("should initialize providers and create telemetry instances", async () => {
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "http://localhost:4318";

    TelemetryManager.initialize({
      serviceName: "integration-test",
      serviceVersion: "1.0.0",
    });
    TelemetryManager.start();

    const telemetryProvider = TelemetryManager.getProvider("test-plugin");
    const tracer = telemetryProvider.getTracer();
    const meter = telemetryProvider.getMeter();
    const logger = telemetryProvider.getLogger();

    expect(tracer).toBeDefined();
    expect(meter).toBeDefined();
    expect(logger).toBeDefined();

    expect(() =>
      tracer.startActiveSpan("test.span", {}, async (span) => {
        span.setAttribute("test.attribute", "test-value");
        span.setAttribute("test.number", 42);
        span.addEvent("test.event", { eventData: "some-data" });
        span.end();
        return "test-result";
      }),
    ).not.toThrow();
    expect(() => meter.createCounter("integration.counter")).not.toThrow();
    expect(() => meter.createHistogram("integration.histogram")).not.toThrow();
    expect(() =>
      logger.emit({ body: "test-log", severityNumber: 9 }),
    ).not.toThrow();
  });

  test("should support disabled telemetry config", async () => {
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "";

    TelemetryManager.initialize({
      serviceName: "disabled-test",
      serviceVersion: "1.0.0",
    });

    const telemetryProvider = TelemetryManager.getProvider("disabled-plugin", {
      traces: false,
      metrics: false,
      logs: false,
    });

    const tracer = telemetryProvider.getTracer();
    const meter = telemetryProvider.getMeter();
    const logger = telemetryProvider.getLogger();

    expect(tracer).toBeDefined();
    expect(meter).toBeDefined();
    expect(logger).toBeDefined();

    expect(() =>
      tracer.startActiveSpan("test.span", {}, async (span) => {
        span.setAttribute("test.attribute", "test-value");
        span.setAttribute("test.number", 42);
        span.addEvent("test.event", { eventData: "some-data" });
        span.end();
        return "test-result";
      }),
    ).not.toThrow();
    expect(() => meter.createCounter("integration.counter")).not.toThrow();
    expect(() => meter.createHistogram("integration.histogram")).not.toThrow();
    expect(() =>
      logger.emit({ body: "test-log", severityNumber: 9 }),
    ).not.toThrow();
  });

  test("should pass headers to exporters", async () => {
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "http://localhost:4318";

    const { OTLPTraceExporter } =
      await import("@opentelemetry/exporter-trace-otlp-proto");
    vi.clearAllMocks();

    TelemetryManager.initialize({
      headers: {
        Authorization: "Bearer token",
        "Custom-Header": "value",
      },
    });

    expect(OTLPTraceExporter).toHaveBeenCalledWith(
      expect.objectContaining({
        headers: {
          Authorization: "Bearer token",
          "Custom-Header": "value",
        },
      }),
    );
  });

  describe("startActiveSpan", () => {
    test("should create and execute spans with real tracer", async () => {
      process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "http://localhost:4318";

      TelemetryManager.initialize({
        serviceName: "span-test",
        serviceVersion: "1.0.0",
      });
      TelemetryManager.start();

      const telemetryProvider =
        TelemetryManager.getProvider("span-test-plugin");
      const tracer = telemetryProvider.getTracer();

      let spanWasExecuted = false;
      await tracer.startActiveSpan("test.span", {}, async (span) => {
        span.setAttribute("test.attribute", "test-value");
        span.setAttribute("test.number", 42);
        span.addEvent("test.event", { eventData: "some-data" });
        span.end();
        spanWasExecuted = true;
        return "test-result";
      });

      expect(spanWasExecuted).toBe(true);
    });

    test("should handle span errors", async () => {
      process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "http://localhost:4318";

      TelemetryManager.initialize({
        serviceName: "error-test",
        serviceVersion: "1.0.0",
      });
      TelemetryManager.start();

      const telemetryProvider =
        TelemetryManager.getProvider("error-test-plugin");
      const testError = new Error("Test error in span");

      await expect(
        telemetryProvider.startActiveSpan("failing.span", {}, async (span) => {
          span.setAttribute("will.fail", true);
          throw testError;
        }),
      ).rejects.toThrow("Test error in span");
    });
  });

  describe("two-phase init (registerSpanProcessor + start)", () => {
    /** Minimal SpanProcessor that records the names of spans it sees start. */
    function recordingProcessor() {
      const startedSpans: string[] = [];
      return {
        startedSpans,
        onStart: (span: { name: string }) => {
          startedSpans.push(span.name);
        },
        onEnd: () => {},
        forceFlush: () => Promise.resolve(),
        shutdown: () => Promise.resolve(),
      };
    }

    test("routes spans to a contributed processor with no OTLP endpoint", async () => {
      process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "";
      const processor = recordingProcessor();

      TelemetryManager.initialize({ serviceName: "contrib-only" });
      TelemetryManager.registerSpanProcessor(processor as any);
      TelemetryManager.start();

      const tracer = TelemetryManager.getProvider("contrib-plugin").getTracer();
      await tracer.startActiveSpan("contributed.span", {}, async (span) => {
        span.end();
      });

      expect(processor.startedSpans).toContain("contributed.span");
    });

    test("start() is idempotent (no rebuild / double-attach)", async () => {
      process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "";
      const processor = recordingProcessor();

      TelemetryManager.initialize({ serviceName: "idempotent" });
      TelemetryManager.registerSpanProcessor(processor as any);
      TelemetryManager.start();
      TelemetryManager.start(); // second call must not rebuild or re-attach

      const tracer =
        TelemetryManager.getProvider("idempotent-plugin").getTracer();
      await tracer.startActiveSpan("once.span", {}, async (span) => {
        span.end();
      });

      // A provider rebuilt on the second start() would double-record the span.
      expect(processor.startedSpans).toEqual(["once.span"]);
    });

    test("registerSpanProcessor after start() is ignored (not attached)", async () => {
      process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "";
      const early = recordingProcessor();
      const late = recordingProcessor();

      TelemetryManager.initialize({ serviceName: "late-register" });
      TelemetryManager.registerSpanProcessor(early as any);
      TelemetryManager.start();
      TelemetryManager.registerSpanProcessor(late as any);

      const tracer = TelemetryManager.getProvider("late-plugin").getTracer();
      await tracer.startActiveSpan("post.start.span", {}, async (span) => {
        span.end();
      });

      expect(early.startedSpans).toContain("post.start.span");
      expect(late.startedSpans).toHaveLength(0);
    });

    test("start() with no OTLP endpoint and no processors is a no-op", () => {
      process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "";

      const before = trace.getTracerProvider();
      TelemetryManager.initialize({ serviceName: "no-telemetry" });
      TelemetryManager.start();

      // Nothing to export → the spanProcessors.length===0 early return means NO
      // global tracer provider was registered (the API still returns the proxy).
      expect(trace.getTracerProvider()).toBe(before);
    });

    test("metrics obtained after initialize() (before start()) still record", () => {
      // Guards the eager-metrics invariant: the meter provider is registered in
      // initialize(), not start(), because OTel's metrics API has no lazy proxy.
      process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "http://localhost:4318";

      const noop = metrics.getMeterProvider();
      TelemetryManager.initialize({ serviceName: "eager-metrics" });
      // A REAL meter provider is registered by initialize(), before start() —
      // not the NoOp. A `counter.add(...).not.toThrow()` assertion would pass
      // against the NoOp meter too, so it can't detect a regression that moved
      // registration into start(); this comparison can.
      expect(metrics.getMeterProvider()).not.toBe(noop);

      // Instrument bound BEFORE start() — mirrors connector/cache constructors.
      const meter = TelemetryManager.getProvider("metrics-plugin").getMeter();
      const counter = meter.createCounter("eager.counter");

      TelemetryManager.start();

      expect(() => counter.add(1, { label: "value" })).not.toThrow();
    });
  });
});
