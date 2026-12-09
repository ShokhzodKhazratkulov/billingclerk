/**
 * Deterministic appointment-risk projection.
 *
 * Mapbox's current `mapbox/driving` duration is not traffic-aware and TripStop
 * has no explicit planned service duration. We therefore publish a drive-only
 * earliest arrival and refuse false on-time precision whenever unfinished
 * service remains ahead of a stop.
 */
import type { TripRouteReady } from "./route-plan";
import type { TripStopSummary } from "./types";

export type TripScheduleRiskState = "late" | "at_risk" | "on_track" | "unknown";

export type TripScheduleRiskReason =
  | "arrived_late"
  | "best_case_misses_window"
  | "best_case_low_slack"
  | "drive_only_on_track"
  | "service_time_unknown"
  | "appointment_missing"
  | "trip_start_missing"
  | "route_leg_missing";

export interface TripStopScheduleRisk {
  stopId: string;
  state: TripScheduleRiskState;
  reason: TripScheduleRiskReason;
  earliestArrivalAt: string | null;
  appointmentStartAt: string | null;
  appointmentEndAt: string | null;
  slackMinutes: number | null;
}

const LOW_SLACK_SECONDS = 30 * 60;
const FINISHED_STOP_STATUSES = new Set(["Departed", "Skipped", "Cancelled"]);

function validTime(value: string | null): number | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function risk(
  stop: TripStopSummary,
  state: TripScheduleRiskState,
  reason: TripScheduleRiskReason,
  earliestMs: number | null,
  slackMinutes: number | null = null
): TripStopScheduleRisk {
  return {
    stopId: stop.id,
    state,
    reason,
    earliestArrivalAt: earliestMs == null ? null : new Date(earliestMs).toISOString(),
    appointmentStartAt: stop.appointmentStartAt,
    appointmentEndAt: stop.appointmentEndAt,
    slackMinutes,
  };
}

export function projectTripScheduleRisk(input: {
  plannedStartAt: string | null;
  actualStartAt: string | null;
  stops: readonly TripStopSummary[];
  route: TripRouteReady;
}): TripStopScheduleRisk[] {
  const orderedStops = [...input.stops].sort((left, right) => left.sequence - right.sequence);
  const startMs = validTime(input.actualStartAt) ?? validTime(input.plannedStartAt);
  const durationToPoint = new Map<string, number>();
  let elapsedSeconds = 0;
  const first = input.route.points[0];
  if (first) durationToPoint.set(first.id, 0);
  for (const leg of input.route.legs) {
    if (!durationToPoint.has(leg.from.id)) durationToPoint.set(leg.from.id, elapsedSeconds);
    elapsedSeconds += leg.durationSeconds;
    durationToPoint.set(leg.to.id, elapsedSeconds);
  }

  return orderedStops.map((stop, index) => {
    const appointmentEndMs = validTime(stop.appointmentEndAt);
    if (appointmentEndMs == null) {
      return risk(stop, "unknown", "appointment_missing", null);
    }
    const actualArrivalMs = validTime(stop.actualArrivalAt);
    if (actualArrivalMs != null) {
      const slackMinutes = Math.floor((appointmentEndMs - actualArrivalMs) / 60_000);
      return actualArrivalMs > appointmentEndMs
        ? risk(stop, "late", "arrived_late", actualArrivalMs, slackMinutes)
        : risk(stop, "on_track", "drive_only_on_track", actualArrivalMs, slackMinutes);
    }
    if (startMs == null) return risk(stop, "unknown", "trip_start_missing", null);
    const secondsFromStart = durationToPoint.get(stop.id);
    if (secondsFromStart == null) return risk(stop, "unknown", "route_leg_missing", null);

    // If a preceding stop has an actual departure, restart the drive-only clock
    // there and subtract the route duration already consumed before that point.
    let baseMs = startMs;
    let baseRouteSeconds = 0;
    let unfinishedServiceAhead = false;
    for (let previousIndex = 0; previousIndex < index; previousIndex += 1) {
      const previous = orderedStops[previousIndex];
      const departedAt = validTime(previous.actualDepartureAt);
      const previousRouteSeconds = durationToPoint.get(previous.id);
      if (departedAt != null && previousRouteSeconds != null) {
        baseMs = departedAt;
        baseRouteSeconds = previousRouteSeconds;
        unfinishedServiceAhead = false;
      } else if (!FINISHED_STOP_STATUSES.has(previous.status)) {
        unfinishedServiceAhead = true;
      }
    }
    const remainingSeconds = Math.max(0, secondsFromStart - baseRouteSeconds);
    const earliestMs = baseMs + remainingSeconds * 1_000;
    const slackSeconds = Math.floor((appointmentEndMs - earliestMs) / 1_000);
    const slackMinutes = Math.floor(slackSeconds / 60);
    if (slackSeconds < 0) {
      return risk(stop, "late", "best_case_misses_window", earliestMs, slackMinutes);
    }
    if (slackSeconds <= LOW_SLACK_SECONDS) {
      return risk(stop, "at_risk", "best_case_low_slack", earliestMs, slackMinutes);
    }
    if (unfinishedServiceAhead) {
      return risk(stop, "unknown", "service_time_unknown", earliestMs, slackMinutes);
    }
    return risk(stop, "on_track", "drive_only_on_track", earliestMs, slackMinutes);
  });
}

export function scheduledStopsByRisk(
  rows: readonly TripStopScheduleRisk[]
): TripStopScheduleRisk[] {
  const rank: Record<TripScheduleRiskState, number> = {
    late: 0,
    at_risk: 1,
    unknown: 2,
    on_track: 3,
  };
  return [...rows]
    .sort((left, right) => rank[left.state] - rank[right.state]);
}
