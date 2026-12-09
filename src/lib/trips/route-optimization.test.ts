import { describe, expect, it } from "vitest";
import type { RoutableTripRoutePoint } from "./route-plan";
import {
  optimizeRoutePointOrder,
  RouteOptimizationError,
} from "./route-optimization";

function points(count: number): RoutableTripRoutePoint[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `point-${index}`,
    kind: index === 0 ? "start-anchor" : index === count - 1 ? "end-anchor" : "stop",
    sequence: index,
    label: `Point ${index}`,
    address: null,
    purpose: null,
    latitude: 35 + index,
    longitude: -90 - index,
    loadIds: [],
  }));
}

function matrix(size: number, fallback = 100): number[][] {
  return Array.from({ length: size }, (_, from) =>
    Array.from({ length: size }, (_, to) => from === to ? 0 : fallback)
  );
}

describe("precedence-constrained route suggestions", () => {
  it("finds a faster order while keeping both pickups before their deliveries", () => {
    const routePoints = points(6);
    const durations = matrix(6);
    durations[0][1] = 10;
    durations[0][2] = 1;
    durations[2][1] = 1;
    durations[2][4] = 20;
    durations[1][3] = 1;
    durations[3][4] = 1;
    durations[4][5] = 1;
    const result = optimizeRoutePointOrder(routePoints, durations, [
      { beforePointId: "point-1", afterPointId: "point-3" },
      { beforePointId: "point-2", afterPointId: "point-4" },
    ]);

    expect(result.points.map(({ id }) => id)).toEqual([
      "point-0",
      "point-2",
      "point-1",
      "point-3",
      "point-4",
      "point-5",
    ]);
    expect(result.changed).toBe(true);
    expect(result.durationSecondsAfter).toBeLessThan(result.durationSecondsBefore);
  });

  it("keeps the current order when the heuristic does not improve it", () => {
    const routePoints = points(5);
    const durations = matrix(5, 50);
    for (let index = 1; index < 5; index += 1) {
      durations[index - 1][index] = 1;
    }
    const result = optimizeRoutePointOrder(routePoints, durations, []);

    expect(result.changed).toBe(false);
    expect(result.points).toEqual(routePoints);
    expect(result.durationSecondsAfter).toBe(result.durationSecondsBefore);
  });

  it("never moves the dispatcher's fixed first and final points", () => {
    const routePoints = points(4);
    const durations = matrix(4, 10);
    durations[0][2] = 1;
    durations[2][1] = 1;
    durations[1][3] = 1;
    const result = optimizeRoutePointOrder(routePoints, durations, []);

    expect(result.points[0].id).toBe("point-0");
    expect(result.points.at(-1)?.id).toBe("point-3");
  });

  it("fails closed when a matrix leg is unreachable", () => {
    const routePoints = points(3);
    const durations: Array<Array<number | null>> = matrix(3);
    durations[0][1] = null;

    expect(() => optimizeRoutePointOrder(routePoints, durations, [])).toThrow(
      RouteOptimizationError
    );
  });

  it("rejects a Matrix whose dimensions do not match the route", () => {
    expect(() => optimizeRoutePointOrder(points(3), matrix(2), [])).toThrow(
      RouteOptimizationError
    );
    expect(() => optimizeRoutePointOrder(points(3), [
      [0, 1, 1],
      [1, 0],
      [1, 1, 0],
    ], [])).toThrow(RouteOptimizationError);
  });

  it("returns a stable two-endpoint route without moving either endpoint", () => {
    const routePoints = points(2);
    const result = optimizeRoutePointOrder(routePoints, matrix(2, 15), []);

    expect(result).toMatchObject({
      changed: false,
      durationSecondsBefore: 15,
      durationSecondsAfter: 15,
    });
    expect(result.points).toEqual(routePoints);
  });

  it("rejects a current order that violates pickup-before-delivery", () => {
    expect(() => optimizeRoutePointOrder(points(4), matrix(4), [{
      beforePointId: "point-2",
      afterPointId: "point-1",
    }])).toThrow(RouteOptimizationError);
  });

  it("rejects when no reachable eligible stop can extend the suggestion", () => {
    const durations: Array<Array<number | null>> = matrix(4);
    durations[0][1] = 10;
    durations[1][2] = 10;
    durations[2][3] = 10;
    durations[0][2] = 1;
    durations[2][1] = null;

    expect(() => optimizeRoutePointOrder(points(4), durations, []))
      .toThrow(RouteOptimizationError);
  });
});
