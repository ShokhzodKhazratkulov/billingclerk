import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  MAPBOX_DIRECTIONS_CONCURRENCY,
  MAPBOX_ROUTE_TIMEOUT_MS,
  MAX_MAPBOX_ROUTE_POINTS,
  mapboxDirections,
  mapboxDirectionsRequestCount,
  mapboxDurationMatrix,
} from "./mapbox-navigation-server";
import type { RoutableTripRoutePoint } from "./route-plan";

const originalToken = process.env.MAPBOX_TOKEN;
const originalPublicToken = process.env.MAPBOX_PUBLIC_TOKEN;

const points: RoutableTripRoutePoint[] = [
  {
    id: "a",
    kind: "stop",
    sequence: 1,
    label: "A",
    address: "A",
    purpose: "Pickup",
    latitude: 35,
    longitude: -90,
    loadIds: [],
  },
  {
    id: "b",
    kind: "stop",
    sequence: 2,
    label: "B",
    address: "B",
    purpose: "Delivery",
    latitude: 36,
    longitude: -89,
    loadIds: [],
  },
];

function validDirections() {
  return {
    code: "Ok",
    routes: [{
      distance: 1_000,
      duration: 100,
      legs: [{
        distance: 1_000,
        duration: 100,
        steps: [{
          distance: 1_000,
          duration: 100,
          geometry: {
            type: "LineString",
            coordinates: [[-90, 35], [-89, 36]],
          },
        }],
      }],
    }],
  };
}

function validDirectionsForPointCount(pointCount: number) {
  return {
    code: "Ok",
    routes: [{
      distance: (pointCount - 1) * 1_000,
      duration: (pointCount - 1) * 100,
      legs: Array.from({ length: pointCount - 1 }, () => ({
        distance: 1_000,
        duration: 100,
        steps: [{
          distance: 1_000,
          duration: 100,
          geometry: {
            type: "LineString",
            coordinates: [[-90, 35], [-89, 36]],
          },
        }],
      })),
    }],
  };
}

function repeatedPoints(count: number): RoutableTripRoutePoint[] {
  return Array.from({ length: count }, (_, index) => ({
    ...points[index % points.length],
    id: `point-${index}`,
    sequence: index + 1,
  }));
}

beforeEach(() => {
  process.env.MAPBOX_TOKEN = "sk.mapbox-test";
  delete process.env.MAPBOX_PUBLIC_TOKEN;
});

afterEach(() => {
  if (originalToken == null) delete process.env.MAPBOX_TOKEN;
  else process.env.MAPBOX_TOKEN = originalToken;
  if (originalPublicToken == null) delete process.env.MAPBOX_PUBLIC_TOKEN;
  else process.env.MAPBOX_PUBLIC_TOKEN = originalPublicToken;
  vi.restoreAllMocks();
});

describe("Mapbox navigation failure contracts", () => {
  it.each([
    [0, 0],
    [1, 0],
    [2, 1],
    [25, 1],
    [26, 2],
    [250, 11],
  ])("prices %s route points as %s Directions requests", (count, expected) => {
    expect(mapboxDirectionsRequestCount(count)).toBe(expected);
  });

  it("reserves a bounded overall route deadline", () => {
    expect(MAPBOX_ROUTE_TIMEOUT_MS).toBe(30_000);
  });

  it("rejects an oversized Trip route before provider spend", async () => {
    const fetcher = vi.fn<typeof fetch>();

    await expect(
      mapboxDirections(repeatedPoints(MAX_MAPBOX_ROUTE_POINTS + 1), fetcher)
    ).rejects.toMatchObject({ code: "trip_route_too_large" });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("rejects a zero-leg Directions request instead of returning a ready route", async () => {
    const fetcher = vi.fn<typeof fetch>();

    await expect(mapboxDirections(points.slice(0, 1), fetcher))
      .rejects.toMatchObject({ code: "mapbox_invalid_response" });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("never fabricates a ready route from a pre-aborted request", async () => {
    const fetcher = vi.fn<typeof fetch>();
    const controller = new AbortController();
    controller.abort();

    await expect(mapboxDirections(points, fetcher, controller.signal))
      .rejects.toMatchObject({ code: "mapbox_failed" });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("bounds multi-chunk Directions fanout while preserving route order", async () => {
    let active = 0;
    let maximumActive = 0;
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      active += 1;
      maximumActive = Math.max(maximumActive, active);
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      active -= 1;
      const url = input instanceof URL ? input : new URL(String(input));
      const pointCount = decodeURIComponent(url.pathname.split("/").at(-1) ?? "")
        .split(";").length;
      return Response.json(validDirectionsForPointCount(pointCount));
    });

    const result = await mapboxDirections(repeatedPoints(74), fetcher);

    expect(fetcher).toHaveBeenCalledTimes(4);
    expect(maximumActive).toBeLessThanOrEqual(MAPBOX_DIRECTIONS_CONCURRENCY);
    expect(result).toHaveLength(73);
    expect(result.map(({ from, to }) => [from.sequence, to.sequence])).toEqual(
      Array.from({ length: 73 }, (_, index) => [index + 1, index + 2])
    );
  });

  it("aborts peer work and starts no later chunk after the first failure", async () => {
    let callCount = 0;
    const fetcher = vi.fn<typeof fetch>().mockImplementation((_input, init) => {
      callCount += 1;
      if (callCount === 1) return Promise.reject(new Error("first chunk failed"));
      return new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        const fail = () => reject(new DOMException("aborted", "AbortError"));
        if (signal?.aborted) fail();
        else signal?.addEventListener("abort", fail, { once: true });
      });
    });

    await expect(mapboxDirections(repeatedPoints(74), fetcher)).rejects.toMatchObject({
      code: "mapbox_failed",
    });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("fails closed before fetch when neither routing token is configured", async () => {
    delete process.env.MAPBOX_TOKEN;
    const fetcher = vi.fn<typeof fetch>();

    await expect(mapboxDirections(points, fetcher)).rejects.toMatchObject({
      code: "mapbox_not_configured",
    });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("maps Directions network and timeout failures to a retryable provider error", async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new Error("timeout"));

    await expect(mapboxDirections(points, fetcher)).rejects.toMatchObject({
      code: "mapbox_failed",
    });
  });

  it.each([401, 403])("identifies a rejected Directions token (%s)", async (status) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      new Response("denied", { status })
    );

    await expect(mapboxDirections(points, fetcher)).rejects.toMatchObject({
      code: "mapbox_token_rejected",
      message: "Mapbox rejected the configured routing token.",
    });
  });

  it.each([
    [400, "mapbox_invalid_response"],
    [500, "mapbox_failed"],
  ])("classifies Directions HTTP %s for safe retry policy", async (status, code) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      new Response("failed", { status })
    );

    await expect(mapboxDirections(points, fetcher)).rejects.toMatchObject({ code });
  });

  it.each([
    ["malformed JSON", new Response("not-json", { status: 200 })],
    ["non-Ok provider code", Response.json({ ...validDirections(), code: "NoRoute" })],
  ])("rejects %s instead of fabricating route geometry", async (_label, response) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response);

    await expect(mapboxDirections(points, fetcher)).rejects.toMatchObject({
      code: "mapbox_invalid_response",
    });
  });

  it.each([1, 26])("rejects a %s-point Matrix request before provider spend", async (count) => {
    const fetcher = vi.fn<typeof fetch>();
    const repeated = repeatedPoints(count);

    await expect(mapboxDurationMatrix(repeated, fetcher)).rejects.toMatchObject({
      code: "trip_route_optimization_too_large",
    });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("maps Matrix network failures without falling through to route fiction", async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new Error("offline"));

    await expect(mapboxDurationMatrix(points, fetcher)).rejects.toMatchObject({
      code: "mapbox_matrix_failed",
    });
  });

  it.each([401, 403])("identifies a rejected Matrix token (%s)", async (status) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      new Response("denied", { status })
    );

    await expect(mapboxDurationMatrix(points, fetcher)).rejects.toMatchObject({
      code: "mapbox_token_rejected",
    });
  });

  it.each([
    [400, "mapbox_matrix_invalid_response"],
    [500, "mapbox_matrix_failed"],
  ])("classifies Matrix HTTP %s for safe retry policy", async (status, code) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      new Response("failed", { status })
    );

    await expect(mapboxDurationMatrix(points, fetcher)).rejects.toMatchObject({ code });
  });

  it("rejects Matrix dimensions that do not match the requested points", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({ code: "Ok", durations: [[0, 10]] })
    );

    await expect(mapboxDurationMatrix(points, fetcher)).rejects.toMatchObject({
      code: "mapbox_matrix_invalid_response",
    });
  });

  it("preserves null Matrix legs so the optimizer can reject unreachable orders", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({ code: "Ok", durations: [[0, null], [10, 0]] })
    );

    await expect(mapboxDurationMatrix(points, fetcher)).resolves.toEqual([
      [0, null],
      [10, 0],
    ]);
  });
});
