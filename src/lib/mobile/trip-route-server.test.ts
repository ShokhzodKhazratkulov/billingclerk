import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TripRoutePlan } from "@/lib/trips/route-plan";

const mocks = vi.hoisted(() => ({
  findFirst: vi.fn(),
  readTripRouteSourceTx: vi.fn(),
  withOrg: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/with-org", () => ({ withOrg: mocks.withOrg }));
vi.mock("@/lib/trips/route-plan-server", async () => {
  const actual = await vi.importActual<typeof import("@/lib/trips/route-plan-server")>(
    "@/lib/trips/route-plan-server"
  );
  return { ...actual, readTripRouteSourceTx: mocks.readTripRouteSourceTx };
});

import {
  mobileTripRouteAssignmentIsCurrent,
  projectMobileTripRoute,
  readAssignedMobileTripRouteSource,
} from "./trip-route-server";

const identity = {
  orgId: "org-a",
  driverId: "driver-a",
  tripId: "trip-a",
  expectedVersion: 7,
};

function routeReady(): Extract<TripRoutePlan, { status: "ready" }> {
  const point = (id: string, longitude: number) => ({
    id,
    kind: "stop" as const,
    sequence: longitude,
    label: id,
    address: null,
    purpose: null,
    latitude: 40,
    longitude,
    loadIds: [],
  });
  const from = point("stop-1", -90);
  const to = point("stop-2", -89);
  return {
    status: "ready",
    tripId: "trip-a",
    tripVersion: 7,
    sourceFingerprint: "a".repeat(64),
    provider: "mapbox",
    profile: "mapbox/driving",
    generatedAt: "2026-08-23T12:00:00.000Z",
    points: [from, to],
    missingPoints: [],
    legs: [{
      from,
      to,
      distanceMeters: 1000,
      durationSeconds: 60,
      geometry: [[-90, 40], [-89, 40]],
      index: 0,
      kind: "inter-stop",
      onboardUnits: 1,
      loadState: "loaded",
    }],
    metrics: {
      totalDistanceMeters: 1000,
      totalMiles: 1,
      totalDurationSeconds: 60,
      deadheadDistanceMeters: 0,
      loadedDistanceMeters: 1000,
      emptySlotMeterUnits: 0,
      capacityUtilizationBps: 10_000,
      nominalCapacity: 1,
    },
    economics: {
      grossCents: null,
      projectedDriverPayCents: null,
      projectedContributionCents: null,
      grossPerMileCents: null,
      contributionPerMileCents: null,
      payBasis: null,
      unavailableReason: null,
    },
    map: {
      publicToken: "pk.must-never-reach-native",
      styleUrl: "mapbox://styles/mapbox/streets-v12",
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.withOrg.mockImplementation(
    async (_orgId: string, fn: (tx: object) => Promise<unknown>) =>
      fn({ trip: { findFirst: mocks.findFirst } })
  );
  mocks.findFirst.mockResolvedValue({ version: 7, id: "trip-a" });
  mocks.readTripRouteSourceTx.mockResolvedValue({ tripId: "trip-a" });
});

describe("driver-scoped Trip route source", () => {
  it("requires exact organization, driver, current status, and version", async () => {
    await expect(readAssignedMobileTripRouteSource(identity)).resolves.toEqual({
      tripId: "trip-a",
    });
    expect(mocks.findFirst).toHaveBeenCalledWith({
      where: {
        id: "trip-a",
        orgId: "org-a",
        driverId: "driver-a",
        status: { in: ["Ready", "Released", "InProgress", "AllDelivered"] },
      },
      select: { version: true },
    });
    expect(mocks.readTripRouteSourceTx).toHaveBeenCalledWith(
      expect.anything(),
      "org-a",
      "trip-a",
      7
    );
  });

  it("returns no source for a wrong tenant, driver, or non-current Trip", async () => {
    mocks.findFirst.mockResolvedValue(null);
    await expect(readAssignedMobileTripRouteSource(identity)).resolves.toBeNull();
    expect(mocks.readTripRouteSourceTx).not.toHaveBeenCalled();
  });

  it("refuses a stale exact assignment before route calculation", async () => {
    mocks.findFirst.mockResolvedValue({ version: 8 });
    await expect(readAssignedMobileTripRouteSource(identity)).rejects.toMatchObject({
      code: "trip_route_stale",
    });
    expect(mocks.readTripRouteSourceTx).not.toHaveBeenCalled();
  });

  it("rechecks assignment, current status, and exact version after provider work", async () => {
    await expect(mobileTripRouteAssignmentIsCurrent(identity)).resolves.toBe(true);
    expect(mocks.findFirst).toHaveBeenCalledWith({
      where: {
        id: "trip-a",
        orgId: "org-a",
        driverId: "driver-a",
        status: { in: ["Ready", "Released", "InProgress", "AllDelivered"] },
        version: 7,
      },
      select: { id: true },
    });
  });
});

describe("mobile Trip route projection", () => {
  it("returns road LineStrings without office economics or a public token", () => {
    const result = projectMobileTripRoute(routeReady());
    expect(result).toEqual({
      status: "ready",
      tripId: "trip-a",
      tripVersion: 7,
      provider: "mapbox",
      generatedAt: "2026-08-23T12:00:00.000Z",
      lines: [{
        id: "stop-1:stop-2",
        fromPointId: "stop-1",
        toPointId: "stop-2",
        coordinates: [[-90, 40], [-89, 40]],
      }],
    });
    expect(JSON.stringify(result)).not.toMatch(/economics|publicToken|pk\./);
  });

  it("projects missing-coordinate state without leaking point load ids or map config", () => {
    const ready = routeReady();
    const plan: TripRoutePlan = {
      status: "incomplete",
      tripId: ready.tripId,
      tripVersion: ready.tripVersion,
      sourceFingerprint: ready.sourceFingerprint,
      points: ready.points,
      reason: "coordinates_missing",
      missingPoints: [{
        id: "stop-2",
        label: "Private stop",
        kind: "stop",
        loadIds: ["load-private"],
        reason: "coordinates_missing",
      }],
      map: ready.map,
    };
    expect(projectMobileTripRoute(plan)).toEqual({
      status: "incomplete",
      tripId: "trip-a",
      tripVersion: 7,
      reason: "coordinates_missing",
      missingPointIds: ["stop-2"],
    });
  });
});
