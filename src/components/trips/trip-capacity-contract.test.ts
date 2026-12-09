import { describe, expect, it } from "vitest";
import type {
  RoutableTripRoutePoint,
  TripRouteLeg,
  TripRouteReady,
} from "@/lib/trips/route-plan";
import type { CapacityAnalysis } from "@/lib/trips/types";
import {
  buildTripCapacityDecision,
  buildTripCapacityFallback,
  MAX_VISIBLE_TRAILER_SPOTS,
  TRIP_CAPACITY_STATUS_NOTICE,
  tripCapacityAnalysisNotice,
  tripCapacityPlanNotice,
} from "./trip-capacity-contract";

function point(id: string, label: string, sequence: number): RoutableTripRoutePoint {
  return {
    id,
    kind: "stop",
    sequence,
    label,
    address: `${label} address`,
    purpose: null,
    latitude: 32 + sequence,
    longitude: -96 - sequence,
    loadIds: [`load-${sequence}`],
  };
}

function leg(
  index: number,
  from: RoutableTripRoutePoint,
  to: RoutableTripRoutePoint,
  distanceMeters: number,
  onboardUnits: number | null
): TripRouteLeg {
  return {
    index,
    kind: "inter-stop",
    from,
    to,
    distanceMeters,
    durationSeconds: 3_600,
    geometry: [],
    onboardUnits,
    loadState: onboardUnits == null ? "unknown" : onboardUnits === 0 ? "empty" : "loaded",
  };
}

function measuredPlan(): TripRouteReady {
  const dallas = point("dallas", "Dallas", 1);
  const austin = point("austin", "Austin", 2);
  const houston = point("houston", "Houston", 3);
  return {
    status: "ready",
    tripId: "trip-1",
    tripVersion: 4,
    sourceFingerprint: "route-v4",
    provider: "mapbox",
    profile: "mapbox/driving",
    generatedAt: "2026-08-24T12:00:00.000Z",
    points: [dallas, austin, houston],
    missingPoints: [],
    legs: [
      leg(0, dallas, austin, 100_000, 1),
      leg(1, austin, houston, 200_000, 2),
    ],
    metrics: {
      totalDistanceMeters: 300_000,
      totalMiles: 186,
      totalDurationSeconds: 7_200,
      deadheadDistanceMeters: 0,
      loadedDistanceMeters: 300_000,
      emptySlotMeterUnits: 1_609_344,
      capacityUtilizationBps: 5_000,
      nominalCapacity: 3,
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
      publicToken: null,
      styleUrl: "mapbox://styles/mapbox/streets-v12",
    },
  };
}

describe("Trip capacity decision contract", () => {
  it("projects exact peak, open-space, route-scale, and slot state facts", () => {
    const decision = buildTripCapacityDecision(measuredPlan());

    expect(decision).not.toBeNull();
    expect(decision).toMatchObject({
      nominalCapacity: 3,
      visibleCapacity: 3,
      hiddenCapacity: 0,
      peakUsed: 2,
      openAtPeak: 1,
      overCapacityBy: 0,
      routeUtilizationPercent: 50,
      emptySlotMiles: 1_000,
    });
    expect(decision?.slots.map(({ segments }) => segments.map(({ state }) => state))).toEqual([
      ["loaded", "loaded"],
      ["empty", "loaded"],
      ["empty", "empty"],
    ]);
    expect(decision?.slots[0].segments[0].distanceSharePercent).toBeCloseTo(100 / 3);
    expect(decision?.slots[0].segments[1].distanceSharePercent).toBeCloseTo(200 / 3);
    expect(decision?.slots[0].accessibleLabel).toContain("Trailer spot 1");
    expect(decision?.slots[0].accessibleLabel).toContain("Dallas to Austin");
  });

  it("keeps missing movement coverage typed as unknown instead of plausible zeroes", () => {
    const plan = measuredPlan();
    plan.legs[1] = { ...plan.legs[1], onboardUnits: null, loadState: "unknown" };
    plan.metrics = {
      ...plan.metrics,
      deadheadDistanceMeters: null,
      loadedDistanceMeters: null,
      emptySlotMeterUnits: null,
      capacityUtilizationBps: null,
    };

    const decision = buildTripCapacityDecision(plan);

    expect(decision?.peakUsed).toBeNull();
    expect(decision?.openAtPeak).toBeNull();
    expect(decision?.routeUtilizationPercent).toBeNull();
    expect(decision?.emptySlotMiles).toBeNull();
    expect(decision?.slots[0].segments[1].state).toBe("unknown");
    expect(decision?.legs[1]).toMatchObject({
      state: "unknown",
      onboardLabel: "Movement coverage missing",
    });
  });

  it("shows known overflow while withholding unsupported utilization", () => {
    const plan = measuredPlan();
    plan.metrics = {
      ...plan.metrics,
      nominalCapacity: 2,
      emptySlotMeterUnits: null,
      capacityUtilizationBps: null,
    };
    plan.legs = plan.legs.map((routeLeg) => ({
      ...routeLeg,
      onboardUnits: 3,
      loadState: "loaded",
    }));

    expect(buildTripCapacityDecision(plan)).toMatchObject({
      peakUsed: 3,
      openAtPeak: 0,
      overCapacityBy: 1,
      routeUtilizationPercent: null,
      emptySlotMiles: null,
    });
  });

  it("retains the established 12-row visual bound and render gates", () => {
    const large = measuredPlan();
    large.metrics = { ...large.metrics, nominalCapacity: 15 };
    expect(buildTripCapacityDecision(large)).toMatchObject({
      visibleCapacity: MAX_VISIBLE_TRAILER_SPOTS,
      hiddenCapacity: 3,
    });

    const unrated = measuredPlan();
    unrated.metrics = { ...unrated.metrics, nominalCapacity: null };
    expect(buildTripCapacityDecision(unrated)).toBeNull();

    const stationary = measuredPlan();
    stationary.metrics = { ...stationary.metrics, totalDistanceMeters: 0 };
    expect(buildTripCapacityDecision(stationary)).toBeNull();
  });

  it("preserves exact stop-sequence capacity while withholding road metrics", () => {
    const decision = buildTripCapacityFallback(
      {
        timeline: [
          {
            stopId: "pickup",
            sequence: 1,
            pickedUpUnits: 3,
            deliveredUnits: 0,
            onboardAfter: 3,
            exceedsNominalCapacity: false,
          },
          {
            stopId: "delivery",
            sequence: 2,
            pickedUpUnits: 0,
            deliveredUnits: 3,
            onboardAfter: 0,
            exceedsNominalCapacity: false,
          },
        ],
        activeMovementCount: 3,
        peakOnboard: 3,
        finalOnboard: 0,
        nominalCapacity: 5,
        capacityStatus: "within",
        issues: [],
      },
      [
        {
          id: "delivery",
          sequence: 2,
          name: "South Austin",
          city: "Austin",
          state: "TX",
          purpose: "Delivery",
          status: "Planned",
          appointmentStartAt: null,
          appointmentEndAt: null,
          plannedArrivalAt: null,
          actualArrivalAt: null,
          actualDepartureAt: null,
        },
        {
          id: "pickup",
          sequence: 1,
          name: "Dallas auction",
          city: "Dallas",
          state: "TX",
          purpose: "Pickup",
          status: "Planned",
          appointmentStartAt: null,
          appointmentEndAt: null,
          plannedArrivalAt: null,
          actualArrivalAt: null,
          actualDepartureAt: null,
        },
      ]
    );

    expect(decision).toMatchObject({
      presentationBasis: "stop_sequence",
      peakUsed: 3,
      openAtPeak: 2,
      routeUtilizationPercent: null,
      emptySlotMiles: null,
    });
    expect(decision?.slots.map(({ segments }) => segments[0].state)).toEqual([
      "loaded",
      "loaded",
      "loaded",
      "empty",
      "empty",
    ]);
    expect(decision?.legs[0]).toMatchObject({
      routeLabel: "Dallas auction → South Austin",
      distanceLabel: "Road miles unavailable",
      onboardLabel: "3 onboard",
    });
  });

  it("fails closed when fallback movement coverage is structurally invalid", () => {
    const decision = buildTripCapacityFallback(
      {
        timeline: [],
        activeMovementCount: 1,
        peakOnboard: 1,
        finalOnboard: 1,
        nominalCapacity: 2,
        capacityStatus: "invalid",
        issues: [{ code: "nonzero_final_onboard", message: "still onboard" }],
      },
      [
        {
          id: "a",
          sequence: 1,
          name: "A",
          city: null,
          state: null,
          purpose: null,
          status: "Planned",
          appointmentStartAt: null,
          appointmentEndAt: null,
          plannedArrivalAt: null,
          actualArrivalAt: null,
          actualDepartureAt: null,
        },
        {
          id: "b",
          sequence: 2,
          name: "B",
          city: null,
          state: null,
          purpose: null,
          status: "Planned",
          appointmentStartAt: null,
          appointmentEndAt: null,
          plannedArrivalAt: null,
          actualArrivalAt: null,
          actualDepartureAt: null,
        },
      ]
    );

    expect(decision).toMatchObject({
      peakUsed: null,
      openAtPeak: null,
      routeUtilizationPercent: null,
      emptySlotMiles: null,
    });
    expect(decision?.slots[0].segments[0].state).toBe("unknown");
  });
});

describe("Trip capacity notice vocabulary", () => {
  // The record is typed Record<CapacityAnalysis["capacityStatus"], ...>, so its
  // keys ARE the union — a new status without words fails tsc before this test.
  it("gives every capacity status non-empty words", () => {
    const entries = Object.entries(TRIP_CAPACITY_STATUS_NOTICE);
    expect(entries.map(([status]) => status).sort()).toEqual([
      "exceeded",
      "invalid",
      "skipped",
      "within",
    ]);
    for (const [status, notice] of entries) {
      expect(notice.headline.trim(), `${status} headline`).not.toBe("");
      expect(notice.detail.trim(), `${status} detail`).not.toBe("");
    }
  });

  it("explains every plan path that cannot produce a decision", () => {
    const trailerless = measuredPlan();
    trailerless.metrics = { ...trailerless.metrics, nominalCapacity: null };
    expect(buildTripCapacityDecision(trailerless)).toBeNull();
    expect(tripCapacityPlanNotice(trailerless)).toEqual(TRIP_CAPACITY_STATUS_NOTICE.skipped);

    const unrated = measuredPlan();
    unrated.metrics = { ...unrated.metrics, nominalCapacity: 0 };
    expect(buildTripCapacityDecision(unrated)).toBeNull();
    expect(tripCapacityPlanNotice(unrated)).toEqual(TRIP_CAPACITY_STATUS_NOTICE.invalid);

    const stationary = measuredPlan();
    stationary.metrics = { ...stationary.metrics, totalDistanceMeters: 0 };
    expect(buildTripCapacityDecision(stationary)).toBeNull();
    expect(tripCapacityPlanNotice(stationary).detail.trim()).not.toBe("");
  });

  it("explains an analysis with no trailer rating and every remaining status", () => {
    const base = {
      timeline: [] as CapacityAnalysis["timeline"],
      activeMovementCount: 0,
      peakOnboard: 0,
      finalOnboard: 0,
      issues: [] as CapacityAnalysis["issues"],
    };

    expect(
      tripCapacityAnalysisNotice({ ...base, nominalCapacity: null, capacityStatus: "skipped" })
    ).toEqual(TRIP_CAPACITY_STATUS_NOTICE.skipped);
    expect(
      tripCapacityAnalysisNotice({ ...base, nominalCapacity: 4, capacityStatus: "exceeded" })
    ).toEqual(TRIP_CAPACITY_STATUS_NOTICE.exceeded);
    expect(
      tripCapacityAnalysisNotice({ ...base, nominalCapacity: 4, capacityStatus: "within" })
    ).toEqual(TRIP_CAPACITY_STATUS_NOTICE.within);
  });
});
