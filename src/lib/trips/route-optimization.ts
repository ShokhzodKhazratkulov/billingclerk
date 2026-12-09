import type { RoutableTripRoutePoint } from "./route-plan";

export interface RoutePrecedenceConstraint {
  beforePointId: string;
  afterPointId: string;
}

export interface RouteOptimizationResult {
  points: RoutableTripRoutePoint[];
  changed: boolean;
  durationSecondsBefore: number;
  durationSecondsAfter: number;
}

export class RouteOptimizationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RouteOptimizationError";
  }
}

function durationForOrder(
  order: readonly number[],
  durations: readonly (readonly (number | null)[])[]
): number | null {
  let total = 0;
  for (let index = 1; index < order.length; index += 1) {
    const value = durations[order[index - 1]]?.[order[index]];
    if (!Number.isSafeInteger(value) || (value as number) < 0) return null;
    total += value as number;
    if (!Number.isSafeInteger(total)) return null;
  }
  return total;
}

function respectsPrecedence(
  order: readonly number[],
  dependencies: ReadonlyMap<number, ReadonlySet<number>>
): boolean {
  const positions = new Map(order.map((pointIndex, index) => [pointIndex, index]));
  for (const [after, beforeIndexes] of dependencies) {
    const afterPosition = positions.get(after);
    if (afterPosition == null) return false;
    for (const before of beforeIndexes) {
      const beforePosition = positions.get(before);
      if (beforePosition == null || beforePosition >= afterPosition) return false;
    }
  }
  return true;
}

function dependenciesFor(
  points: readonly RoutableTripRoutePoint[],
  constraints: readonly RoutePrecedenceConstraint[]
): Map<number, Set<number>> {
  const indexes = new Map(points.map((point, index) => [point.id, index]));
  const dependencies = new Map<number, Set<number>>();
  for (const constraint of constraints) {
    const before = indexes.get(constraint.beforePointId);
    const after = indexes.get(constraint.afterPointId);
    if (before == null || after == null || before === after) continue;
    const set = dependencies.get(after) ?? new Set<number>();
    set.add(before);
    dependencies.set(after, set);
  }
  return dependencies;
}

/**
 * Deterministic precedence-constrained route suggestion. The current first and
 * last route points stay fixed. A nearest-eligible seed is improved with safe
 * pair swaps, and the current order wins whenever the suggestion is not faster.
 */
export function optimizeRoutePointOrder(
  points: readonly RoutableTripRoutePoint[],
  durations: readonly (readonly (number | null)[])[],
  constraints: readonly RoutePrecedenceConstraint[]
): RouteOptimizationResult {
  if (points.length < 2 || durations.length !== points.length) {
    throw new RouteOptimizationError("Route matrix does not match the route points");
  }
  if (durations.some((row) => row.length !== points.length)) {
    throw new RouteOptimizationError("Route matrix must be square");
  }
  const currentOrder = points.map((_, index) => index);
  const currentDuration = durationForOrder(currentOrder, durations);
  if (currentDuration == null) {
    throw new RouteOptimizationError("The current route contains an unreachable leg");
  }
  if (points.length === 2) {
    return {
      points: [...points],
      changed: false,
      durationSecondsBefore: currentDuration,
      durationSecondsAfter: currentDuration,
    };
  }

  const dependencies = dependenciesFor(points, constraints);
  if (!respectsPrecedence(currentOrder, dependencies)) {
    throw new RouteOptimizationError("The current route violates pickup-before-delivery order");
  }
  const visited = new Set<number>([0]);
  const remaining = new Set(
    Array.from({ length: points.length - 2 }, (_, index) => index + 1)
  );
  const suggested = [0];
  while (remaining.size > 0) {
    const current = suggested.at(-1)!;
    const eligible = [...remaining]
      .filter((candidate) =>
        [...(dependencies.get(candidate) ?? [])].every((required) => visited.has(required))
      )
      .map((candidate) => ({ candidate, duration: durations[current][candidate] }))
      .filter((entry): entry is { candidate: number; duration: number } =>
        Number.isSafeInteger(entry.duration) && (entry.duration as number) >= 0
      )
      .sort((left, right) =>
        left.duration - right.duration || left.candidate - right.candidate
      );
    const next = eligible[0]?.candidate;
    if (next == null) {
      throw new RouteOptimizationError("No reachable stop order preserves every movement");
    }
    suggested.push(next);
    visited.add(next);
    remaining.delete(next);
  }
  suggested.push(points.length - 1);
  if (!respectsPrecedence(suggested, dependencies)) {
    throw new RouteOptimizationError("The fixed final stop breaks movement precedence");
  }

  let best = suggested;
  let bestDuration = durationForOrder(best, durations);
  if (bestDuration == null) {
    throw new RouteOptimizationError("The suggested route contains an unreachable leg");
  }
  for (let pass = 0; pass < points.length; pass += 1) {
    let improved = false;
    for (let left = 1; left < best.length - 2; left += 1) {
      for (let right = left + 1; right < best.length - 1; right += 1) {
        const candidate = [...best];
        [candidate[left], candidate[right]] = [candidate[right], candidate[left]];
        if (!respectsPrecedence(candidate, dependencies)) continue;
        const candidateDuration = durationForOrder(candidate, durations);
        if (candidateDuration != null && candidateDuration < bestDuration) {
          best = candidate;
          bestDuration = candidateDuration;
          improved = true;
        }
      }
    }
    if (!improved) break;
  }

  const winner = bestDuration < currentDuration ? best : currentOrder;
  const winnerDuration = Math.min(bestDuration, currentDuration);
  return {
    points: winner.map((index) => points[index]),
    changed: winner.some((pointIndex, index) => pointIndex !== currentOrder[index]),
    durationSecondsBefore: currentDuration,
    durationSecondsAfter: winnerDuration,
  };
}
