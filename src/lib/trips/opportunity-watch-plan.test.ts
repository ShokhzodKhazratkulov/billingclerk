import { describe, expect, it } from "vitest";
import type { TripOpportunityCandidate } from "./opportunity-contract";
import { planTripOpportunityAlerts } from "./opportunity-watch-plan";

function covered<T>(value: T) {
  return { value, coverage: { state: "covered" as const, reason: null } };
}

function candidate(
  loadId: string,
  rank: number,
  overrides: Partial<TripOpportunityCandidate["metrics"]> = {}
): TripOpportunityCandidate {
  return {
    loadId,
    loadNumber: `L-${loadId}`,
    customerName: "Authenticated read projection only",
    origin: "Origin",
    destination: "Destination",
    pickupDate: "2026-08-24",
    promisedDeliveryDate: "2026-08-25",
    vehicleCount: 1,
    billingHref: `/billing?load=${loadId}`,
    rank,
    pickupInsertIndex: 1,
    deliveryInsertIndex: 2,
    metrics: {
      incrementalDistanceMeters: 100_000,
      incrementalMiles: 62,
      incrementalDurationSeconds: 7_200,
      deadheadReductionMeters: covered(20_000),
      emptySlotMeterUnitsReduction: covered(80_000),
      confirmedGrossCents: covered(80_000),
      incrementalContributionCents: covered(45_000),
      grossPerIncrementalMileCents: covered(1_290),
      contributionPerIncrementalMileCents: covered(725),
      ...overrides,
    },
    reasons: [],
  };
}

const thresholds = {
  maxIncrementalDistanceMeters: 200_000,
  minGrossPerIncrementalMileCents: 500,
  minConfirmedGrossCents: 50_000,
  minDeadheadReductionMeters: 10_000,
  maxAlertsPerRun: 2,
};

describe("proactive Trip alert planner", () => {
  it("selects stable ranked matches and stores integer-cent truth", () => {
    const result = planTripOpportunityAlerts(thresholds, [
      candidate("load-b", 2),
      candidate("load-a", 1),
      candidate("load-c", 3),
    ]);
    expect(result.matches.map(({ loadId }) => loadId)).toEqual(["load-a", "load-b"]);
    expect(result.matches[0].metrics.confirmedGrossCents).toBe(80_000);
    expect(Number.isInteger(result.matches[0].metrics.grossPerIncrementalMileCents))
      .toBe(true);
  });

  it("applies every watch threshold without inventing zero", () => {
    const result = planTripOpportunityAlerts(thresholds, [
      candidate("far", 1, { incrementalDistanceMeters: 200_001 }),
      candidate("cheap", 2, { grossPerIncrementalMileCents: covered(499) }),
      candidate("small", 3, { confirmedGrossCents: covered(49_999) }),
      candidate("deadhead", 4, { deadheadReductionMeters: covered(9_999) }),
    ]);
    expect(result.matches).toEqual([]);
    expect(result.invalidMetricCount).toBe(0);
  });

  it("fails a candidate closed when confirmed money is unknown", () => {
    const unknownMoney = {
      value: null,
      coverage: {
        state: "unknown" as const,
        reason: "confirmed_gross_missing" as const,
      },
    };
    const result = planTripOpportunityAlerts(thresholds, [
      candidate("unknown", 1, {
        confirmedGrossCents: unknownMoney,
        grossPerIncrementalMileCents: unknownMoney,
      }),
    ]);
    expect(result.matches).toEqual([]);
    expect(result.invalidMetricCount).toBe(1);
  });

  it("rejects malformed insertion and unsafe metric snapshots", () => {
    const invalid = candidate("invalid", 1, {
      incrementalDistanceMeters: Number.MAX_SAFE_INTEGER,
    });
    invalid.deliveryInsertIndex = invalid.pickupInsertIndex;
    expect(planTripOpportunityAlerts(thresholds, [invalid])).toMatchObject({
      matches: [],
      invalidMetricCount: 1,
    });
  });
});
