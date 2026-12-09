import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { analyzeTripCapacity } from "./capacity";
import { calculateTripRouteOptimization } from "./route-optimization-server";
import type { RoutableTripRoutePoint } from "./route-plan";
import type { TripRouteSource } from "./route-plan-server";

const originalToken = process.env.MAPBOX_TOKEN;

function point(
  id: string,
  kind: RoutableTripRoutePoint["kind"],
  sequence: number
): RoutableTripRoutePoint {
  return {
    id,
    kind,
    sequence,
    label: id,
    address: `${id} address`,
    purpose: kind === "stop" ? "Work" : "Yard",
    latitude: 35 + sequence / 10,
    longitude: -90 - sequence / 10,
    loadIds: [],
  };
}

function source(): TripRouteSource {
  const points = [
    point("start", "start-anchor", 0),
    point("pickup-1", "stop", 1),
    point("pickup-2", "stop", 2),
    point("delivery-1", "stop", 3),
    point("delivery-2", "stop", 4),
    point("end", "end-anchor", 5),
  ];
  const movements = [
    {
      id: "movement-1",
      vehicleId: "vehicle-1",
      pickupStopId: "pickup-1",
      deliveryStopId: "delivery-1",
      capacityUnits: 1,
    },
    {
      id: "movement-2",
      vehicleId: "vehicle-2",
      pickupStopId: "pickup-2",
      deliveryStopId: "delivery-2",
      capacityUnits: 1,
    },
  ];
  return {
    tripId: "trip-1",
    tripVersion: 3,
    sourceFingerprint: "a".repeat(64),
    status: "Planning",
    points,
    allStopIds: ["pickup-1", "pickup-2", "delivery-1", "delivery-2"],
    movements,
    nominalCapacity: 2,
    capacity: analyzeTripCapacity(
      points.filter(({ kind }) => kind === "stop").map(({ id, sequence }) => ({ id, sequence })),
      movements,
      2
    ),
    grossCents: 100_000,
    driverPayEnabled: false,
    policy: null,
    compensationContext: { loadCount: 2, vehicleCount: 2, stopCount: 4 },
  };
}

function directions(pointCount: number) {
  return {
    code: "Ok",
    routes: [{
      distance: (pointCount - 1) * 1_000,
      duration: (pointCount - 1) * 100,
      legs: Array.from({ length: pointCount - 1 }, (_, index) => ({
        distance: 1_000,
        duration: 100,
        steps: [{
          distance: 1_000,
          duration: 100,
          geometry: {
            type: "LineString",
            coordinates: [[-90 - index / 10, 35 + index / 10], [-90.1 - index / 10, 35.1 + index / 10]],
          },
        }],
      })),
    }],
  };
}

beforeEach(() => {
  process.env.MAPBOX_TOKEN = "sk.optimization-test";
});

afterEach(() => {
  if (originalToken == null) delete process.env.MAPBOX_TOKEN;
  else process.env.MAPBOX_TOKEN = originalToken;
  vi.restoreAllMocks();
});

describe("calculateTripRouteOptimization", () => {
  it("previews a faster manifest-safe order and then routes that exact order", async () => {
    const durations: number[][] = Array.from({ length: 6 }, (_, from) =>
      Array.from({ length: 6 }, (_, to) => from === to ? 0 : 100)
    );
    durations[0][1] = 10;
    durations[0][2] = 1;
    durations[2][1] = 1;
    durations[2][4] = 20;
    durations[1][3] = 1;
    durations[3][4] = 1;
    durations[4][5] = 1;
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = new URL(String(input));
      return url.pathname.includes("directions-matrix")
        ? Response.json({ code: "Ok", durations })
        : Response.json(directions(url.pathname.split("/").at(-1)!.split(";").length));
    });

    const result = await calculateTripRouteOptimization(source(), fetcher);

    expect(result.sourceFingerprint).toBe("a".repeat(64));
    expect(result.suggested.sourceFingerprint).toBe("a".repeat(64));
    expect(result.changed).toBe(true);
    expect(result.suggestedStopIds).toEqual([
      "pickup-2",
      "pickup-1",
      "delivery-1",
      "delivery-2",
    ]);
    expect(result.suggested.points.map(({ id }) => id)).toEqual([
      "start",
      "pickup-2",
      "pickup-1",
      "delivery-1",
      "delivery-2",
      "end",
    ]);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("shares one deadline across Matrix and the winning Directions preview", async () => {
    const sharedDeadline = new AbortController();
    const neverAbort = new AbortController().signal;
    let thirtySecondSignals = 0;
    vi.spyOn(AbortSignal, "timeout").mockImplementation((milliseconds) => {
      if (milliseconds === 30_000 && ++thirtySecondSignals === 1) {
        return sharedDeadline.signal;
      }
      return neverAbort;
    });
    const trip = source();
    const durations = Array.from({ length: trip.points.length }, (_, from) =>
      Array.from({ length: trip.points.length }, (_, to) => from === to ? 0 : 10)
    );
    let calls = 0;
    const fetcher = vi.fn<typeof fetch>().mockImplementation((input, init) => {
      calls += 1;
      if (String(input).includes("directions-matrix")) {
        return Promise.resolve(Response.json({ code: "Ok", durations }));
      }
      return new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        const fail = () => reject(new DOMException("deadline", "AbortError"));
        if (signal?.aborted) fail();
        else signal?.addEventListener("abort", fail, { once: true });
      });
    });

    const pending = calculateTripRouteOptimization(trip, fetcher);
    await vi.waitFor(() => expect(calls).toBe(2));
    sharedDeadline.abort();

    await expect(pending).rejects.toMatchObject({ code: "mapbox_failed" });
    expect(thirtySecondSignals).toBe(2);
  });

  it("refuses to optimize a Trip after planning", async () => {
    const trip = source();
    trip.status = "Released";
    await expect(calculateTripRouteOptimization(trip, vi.fn<typeof fetch>()))
      .rejects.toMatchObject({ code: "trip_route_not_planning" });
  });

  it("refuses missing coordinates before any Matrix request", async () => {
    const trip = source();
    trip.points[1] = { ...trip.points[1], latitude: null };
    const fetcher = vi.fn<typeof fetch>();

    await expect(calculateTripRouteOptimization(trip, fetcher))
      .rejects.toMatchObject({ code: "trip_route_optimization_impossible" });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("enforces the 25-point optimization limit before provider spend", async () => {
    const trip = source();
    trip.points = Array.from({ length: 26 }, (_, index) =>
      point(`point-${index}`, "stop", index + 1)
    );
    trip.allStopIds = trip.points.map(({ id }) => id);
    const fetcher = vi.fn<typeof fetch>();

    await expect(calculateTripRouteOptimization(trip, fetcher))
      .rejects.toMatchObject({ code: "trip_route_optimization_too_large" });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("refuses a planning source containing excluded stop IDs", async () => {
    const trip = source();
    trip.allStopIds = [...trip.allStopIds, "skipped-stop"];
    const fetcher = vi.fn<typeof fetch>();

    await expect(calculateTripRouteOptimization(trip, fetcher))
      .rejects.toMatchObject({ code: "trip_route_optimization_impossible" });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("refuses an invalid current movement plan before provider spend", async () => {
    const trip = source();
    trip.capacity = analyzeTripCapacity([], trip.movements, trip.nominalCapacity);
    const fetcher = vi.fn<typeof fetch>();

    await expect(calculateTripRouteOptimization(trip, fetcher))
      .rejects.toMatchObject({ code: "trip_route_optimization_impossible" });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("translates an unreachable current order into a safe planning error", async () => {
    const trip = source();
    const durations: Array<Array<number | null>> = Array.from(
      { length: trip.points.length },
      (_, from) => Array.from(
        { length: trip.points.length },
        (_, to) => from === to ? 0 : 10
      )
    );
    durations[0][1] = null;
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({ code: "Ok", durations })
    );

    await expect(calculateTripRouteOptimization(trip, fetcher))
      .rejects.toMatchObject({
        code: "trip_route_optimization_impossible",
        message: "No faster reachable stop order preserves every pickup and delivery.",
      });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
