import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  mapboxDirections: vi.fn(),
  requestCount: vi.fn(),
  prepare: vi.fn(),
  finalize: vi.fn(),
}));

vi.mock("./mapbox-navigation-server", () => ({
  MAPBOX_DIRECTIONS_CONCURRENCY: 2,
  MAX_MAPBOX_ROUTE_POINTS: 250,
  mapboxDirections: mocks.mapboxDirections,
  mapboxDirectionsRequestCount: mocks.requestCount,
}));
vi.mock("./opportunity-ranker", () => ({
  prepareTripOpportunities: mocks.prepare,
  finalizeTripOpportunities: mocks.finalize,
}));
vi.mock("./route-plan-server", () => ({
  TripRoutePlanError: class TripRoutePlanError extends Error {
    constructor(readonly code: string, message: string) {
      super(message);
    }
  },
}));

import {
  calculateTripOpportunityEvaluation,
  prepareTripOpportunityEvaluation,
  type PreparedTripOpportunityEvaluation,
} from "./opportunity-server";
import type { TripOpportunitySource } from "./opportunity-source-server";

const points = [
  { id: "a", kind: "stop", sequence: 1, label: "A", address: null, purpose: null, latitude: 40, longitude: -75, loadIds: [] },
  { id: "b", kind: "stop", sequence: 2, label: "B", address: null, purpose: null, latitude: 40, longitude: -74, loadIds: [] },
] as const;

const source = {
  tripId: "trip-1",
  tripVersion: 7,
  sourceFingerprint: "a".repeat(64),
  blockers: [],
  routablePoints: [...points],
  tripStartDay: "2026-08-23",
  tripEndDay: "2026-08-24",
  loads: [],
  poolTruncated: false,
  route: {
    nominalCapacity: 2,
    capacity: { capacityStatus: "within" },
    movements: [],
    driverPayEnabled: false,
    policy: null,
    grossCents: null,
    compensationContext: { loadCount: 1, vehicleCount: 1, stopCount: 2 },
  },
} as unknown as TripOpportunitySource;

const candidate = {
  load: { loadId: "load-1" },
  points: [...points, { ...points[1], id: "c" }],
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requestCount.mockImplementation((pointCount: number) => pointCount < 2 ? 0 : 1);
  mocks.prepare.mockReturnValue({ eligibleCount: 1, excluded: [], prepared: [candidate] });
  mocks.mapboxDirections.mockResolvedValue([]);
  mocks.finalize.mockReturnValue({
    baseline: {},
    opportunities: [{ loadId: "load-1", rank: 1 }],
  });
});

describe("Trip opportunity provider envelope", () => {
  it("calculates the exact paid Directions cost before provider work", () => {
    mocks.prepare.mockReturnValue({
      eligibleCount: 2,
      excluded: [],
      prepared: [candidate, { ...candidate, load: { loadId: "load-2" } }],
    });
    mocks.requestCount.mockImplementation((pointCount: number) => pointCount === 2 ? 1 : 2);

    const prepared = prepareTripOpportunityEvaluation(source);

    expect(prepared).toMatchObject({ providerRequestCount: 5 });
    expect(mocks.mapboxDirections).not.toHaveBeenCalled();
  });

  it("passes one abortable deadline signal through baseline and candidate routes", async () => {
    const prepared = prepareTripOpportunityEvaluation(source) as PreparedTripOpportunityEvaluation;
    const controller = new AbortController();
    controller.abort();
    mocks.mapboxDirections.mockImplementation(
      async (_points: unknown, _fetcher: unknown, signal: AbortSignal) => {
        expect(signal.aborted).toBe(true);
        throw new Error("cancelled");
      }
    );

    await expect(calculateTripOpportunityEvaluation(
      prepared,
      fetch,
      controller.signal
    )).rejects.toThrow("cancelled");
    expect(mocks.mapboxDirections).toHaveBeenCalledTimes(1);
  });

  it("does not call Mapbox when no eligible Haulspan load survives", async () => {
    mocks.prepare.mockReturnValue({ eligibleCount: 0, excluded: [], prepared: [] });
    const prepared = prepareTripOpportunityEvaluation(source) as PreparedTripOpportunityEvaluation;
    const result = await calculateTripOpportunityEvaluation(prepared);

    expect(result).toMatchObject({
      status: "ready",
      provider: null,
      providerRequestCount: 0,
      opportunities: [],
    });
    expect(mocks.mapboxDirections).not.toHaveBeenCalled();
    expect(mocks.finalize).not.toHaveBeenCalled();
  });
});
