import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

import type { WorkspaceClient } from "@databricks/appkit";
import { beforeEach, describe, expect, test, vi } from "vitest";

import { zonesOutput } from "./mcp/tools/top_pickup_zones";

// The tool's result, as the statement API delivers it: every value a string.
const fixtureResponse = {
  status: { state: "SUCCEEDED" },
  manifest: {
    schema: {
      columns: [{ name: "zip" }, { name: "trips" }, { name: "avgFare" }],
    },
  },
  result: {
    dataArray: [
      ["10001", "12", "13.5"],
      ["10003", "8", "9.25"],
    ],
  },
};

// Loosely typed: the tests hand back partial statement responses.
const executeStatement = vi.fn(
  async (_req?: unknown): Promise<object> => fixtureResponse,
);
const getStatementResult = vi.fn(
  async (_req?: unknown): Promise<object> => fixtureResponse,
);
const getResultData = vi.fn(async (_req?: unknown): Promise<object> => ({}));
const cancelStatement = vi.fn(async (_req?: unknown) => ({}));
const fakeClient = {
  statementExecution: {
    executeStatement,
    getStatementResult,
    getResultData,
    cancelStatement,
  },
} as unknown as WorkspaceClient;

// The tool runs as the App, so tool() hands it the service client.
vi.mock(
  "../../../packages/appkit/src/context/service-context",
  async (importOriginal) => {
    const actual = await importOriginal<Record<string, any>>();
    return {
      ...actual,
      ServiceContext: Object.assign(Object.create(actual.ServiceContext), {
        get: () => ({ client: fakeClient }),
      }),
    };
  },
);
// getWarehouseId needs an initialized app; the test binds a fixture warehouse instead.
vi.mock("@databricks/appkit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@databricks/appkit")>()),
  getWarehouseId: async () => "wh-test",
}));

const topPickupZones = (await import("./mcp/tools/top_pickup_zones")).default;

beforeEach(() => {
  executeStatement.mockClear();
  getStatementResult.mockClear();
  getResultData.mockClear();
  cancelStatement.mockClear();
});

describe("top_pickup_zones", () => {
  test("returns the query result in its output shape", async () => {
    const result = await topPickupZones.execute({ limit: 2 });

    expect(result).toEqual({
      zones: [
        { zip: "10001", trips: 12, avgFare: 13.5 },
        { zip: "10003", trips: 8, avgFare: 9.25 },
      ],
    });
    // The declared output schema accepts exactly this shape.
    expect(zonesOutput.parse(result)).toEqual(result);
    expect(executeStatement).toHaveBeenCalledWith(
      expect.objectContaining({
        warehouseId: "wh-test",
        rowLimit: 2n,
        parameters: [{ name: "limit", value: "2", type: "INT" }],
      }),
    );
  });

  test("returns every row of a multi-chunk result", async () => {
    executeStatement.mockResolvedValueOnce({
      statementId: "s3",
      status: { state: "SUCCEEDED" },
      manifest: {
        schema: {
          columns: [{ name: "zip" }, { name: "trips" }, { name: "avgFare" }],
        },
        totalChunkCount: 2,
      },
      result: { dataArray: [["10001", "12", "13.5"]], nextChunkIndex: 1 },
    });
    getResultData.mockResolvedValueOnce({
      dataArray: [["10003", "8", "9.25"]],
    });

    const result = await topPickupZones.execute({ limit: 2 });

    expect(getResultData).toHaveBeenCalledWith({
      statementId: "s3",
      chunkIndex: 1,
    });
    expect(result).toEqual({
      zones: [
        { zip: "10001", trips: 12, avgFare: 13.5 },
        { zip: "10003", trips: 8, avgFare: 9.25 },
      ],
    });
  });

  test("defaults the limit to 10", async () => {
    await topPickupZones.execute({});

    expect(executeStatement).toHaveBeenCalledWith(
      expect.objectContaining({
        rowLimit: 10n,
        parameters: [{ name: "limit", value: "10", type: "INT" }],
      }),
    );
  });

  test("publishes limit as optional, so a call with {} is valid", () => {
    expect(topPickupZones.parameters?.required).toBeUndefined();
  });

  test("reports a warehouse failure as an error", async () => {
    executeStatement.mockResolvedValueOnce({ status: { state: "FAILED" } });
    await expect(topPickupZones.execute({ limit: 5 })).rejects.toThrow(
      /FAILED/,
    );
  });

  test("polls a statement still running after the wait", async () => {
    vi.useFakeTimers();
    try {
      executeStatement.mockResolvedValueOnce({
        statementId: "s1",
        status: { state: "RUNNING" },
      });
      const running = topPickupZones.execute({ limit: 2 });
      await vi.advanceTimersByTimeAsync(1000);
      const result = (await running) as { zones: unknown[] };
      expect(getStatementResult).toHaveBeenCalledWith({ statementId: "s1" });
      expect(result.zones).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  test("cancels a statement that never finishes", async () => {
    vi.useFakeTimers();
    try {
      executeStatement.mockResolvedValueOnce({
        statementId: "s2",
        status: { state: "RUNNING" },
      });
      getStatementResult.mockResolvedValue({
        statementId: "s2",
        status: { state: "RUNNING" },
      });
      const running = topPickupZones.execute({ limit: 2 });
      const settled = expect(running).rejects.toThrow(/did not finish/);
      await vi.advanceTimersByTimeAsync(125_000);
      await settled;
      expect(cancelStatement).toHaveBeenCalledWith({ statementId: "s2" });
    } finally {
      vi.useRealTimers();
      getStatementResult.mockImplementation(async () => fixtureResponse);
    }
  });

  test("text() is a readable list", async () => {
    const result = (await topPickupZones.execute({ limit: 2 })) as {
      zones: { zip: string; trips: number; avgFare: number }[];
    };
    expect(topPickupZones.text?.(result)).toBe(
      "10001: 12 trips, $13.50 avg fare\n10003: 8 trips, $9.25 avg fare",
    );
  });

  test("declares the pickup-zones view, app identity and read-only effect", () => {
    expect(topPickupZones.view).toBe("pickup-zones");
    expect(topPickupZones.runAs).toBe("app");
    expect(topPickupZones.annotations).toEqual({ effect: "read" });
    expect(topPickupZones.outputSchema).toBeDefined();
  });

  test("the view source exists", () => {
    const view = fileURLToPath(
      new URL("../client/mcp/views/pickup-zones.tsx", import.meta.url),
    );
    expect(existsSync(view)).toBe(true);
  });
});
