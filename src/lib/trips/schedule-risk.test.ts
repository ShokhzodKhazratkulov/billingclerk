import { describe, expect, it } from "vitest";
import type { TripRouteReady } from "./route-plan";
import { projectTripScheduleRisk, scheduledStopsByRisk } from "./schedule-risk";
import type { TripStopSummary } from "./types";

function stop(overrides: Partial<TripStopSummary>): TripStopSummary {
  return {
    id: "s1",
    sequence: 1,
    name: "Stop",
    city: null,
    state: null,
    purpose: "Pickup",
    status: "Planned",
    appointmentStartAt: null,
    appointmentEndAt: "2026-08-24T10:00:00.000Z",
    plannedArrivalAt: null,
    actualArrivalAt: null,
    actualDepartureAt: null,
    ...overrides,
  };
}

function route(durations: number[]): TripRouteReady {
  const points = ["s1", "s2", "s3"].map((id, index) => ({
    id,
    kind: "stop" as const,
    sequence: index + 1,
    label: id,
    address: null,
    purpose: null,
    latitude: 32 + index,
    longitude: -96 - index,
    loadIds: [],
  }));
  return {
    status: "ready",
    tripId: "trip-1",
    tripVersion: 1,
    sourceFingerprint: "a".repeat(64),
    provider: "mapbox",
    profile: "mapbox/driving",
    generatedAt: "2026-08-24T08:00:00.000Z",
    points,
    missingPoints: [],
    legs: durations.map((durationSeconds, index) => ({
      index,
      from: points[index]!,
      to: points[index + 1]!,
      distanceMeters: 10_000,
      durationSeconds,
      geometry: [[-96 - index, 32 + index], [-97 - index, 33 + index]],
      kind: "inter-stop",
      onboardUnits: 1,
      loadState: "loaded",
    })),
    metrics: {
      totalDistanceMeters: durations.length * 10_000,
      totalMiles: 12,
      totalDurationSeconds: durations.reduce((sum, value) => sum + value, 0),
      deadheadDistanceMeters: 0,
      loadedDistanceMeters: durations.length * 10_000,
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
    map: { publicToken: null, styleUrl: "mapbox://styles/mapbox/streets-v12" },
  };
}

describe("Trip schedule-risk projection", () => {
  it("proves a best-case miss without inventing service time", () => {
    const rows = projectTripScheduleRisk({
      plannedStartAt: "2026-08-24T08:00:00.000Z",
      actualStartAt: null,
      route: route([7_200]),
      stops: [
        stop({ id: "s1", appointmentEndAt: "2026-08-24T09:00:00.000Z" }),
        stop({ id: "s2", sequence: 2, appointmentEndAt: "2026-08-24T09:30:00.000Z" }),
      ],
    });
    expect(rows[1]).toMatchObject({
      state: "late",
      reason: "best_case_misses_window",
      earliestArrivalAt: "2026-08-24T10:00:00.000Z",
      slackMinutes: -30,
    });
  });

  it("calls low best-case slack at risk but refuses false on-track when service is unknown", () => {
    const rows = projectTripScheduleRisk({
      plannedStartAt: "2026-08-24T08:00:00.000Z",
      actualStartAt: null,
      route: route([3_600, 1_800]),
      stops: [
        stop({ id: "s1", appointmentEndAt: "2026-08-24T11:00:00.000Z" }),
        stop({ id: "s2", sequence: 2, appointmentEndAt: "2026-08-24T09:20:00.000Z" }),
        stop({ id: "s3", sequence: 3, appointmentEndAt: "2026-08-24T12:00:00.000Z" }),
      ],
    });
    expect(rows[1]).toMatchObject({ state: "at_risk", reason: "best_case_low_slack", slackMinutes: 20 });
    expect(rows[2]).toMatchObject({ state: "unknown", reason: "service_time_unknown" });
  });

  it("uses actual departure as the next-stop clock and records arrived truth", () => {
    const rows = projectTripScheduleRisk({
      plannedStartAt: "2026-08-24T08:00:00.000Z",
      actualStartAt: "2026-08-24T08:10:00.000Z",
      route: route([1_800]),
      stops: [
        stop({ id: "s1", status: "Departed", actualArrivalAt: "2026-08-24T08:20:00.000Z", actualDepartureAt: "2026-08-24T08:40:00.000Z" }),
        stop({ id: "s2", sequence: 2, appointmentEndAt: "2026-08-24T10:00:00.000Z" }),
      ],
    });
    expect(rows[0]?.state).toBe("on_track");
    expect(rows[1]).toMatchObject({ state: "on_track", earliestArrivalAt: "2026-08-24T09:10:00.000Z" });
  });

  it("retains missing appointment windows so UI coverage cannot look complete", () => {
    const rows = scheduledStopsByRisk(projectTripScheduleRisk({
      plannedStartAt: "2026-08-24T08:00:00.000Z",
      actualStartAt: null,
      route: route([1_800]),
      stops: [
        stop({ id: "s1", appointmentEndAt: null }),
        stop({ id: "s2", sequence: 2, appointmentEndAt: "2026-08-24T10:00:00.000Z" }),
      ],
    }));

    expect(rows).toHaveLength(2);
    expect(rows).toContainEqual(expect.objectContaining({
      stopId: "s1",
      state: "unknown",
      reason: "appointment_missing",
    }));
  });
});
