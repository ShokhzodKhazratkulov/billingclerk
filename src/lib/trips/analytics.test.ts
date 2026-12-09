import { describe, expect, it } from "vitest";
import { MoneyError } from "@/lib/money";
import {
  summarizeTripAnalytics,
  TripAnalyticsDataError,
  type TripAnalyticsSource,
} from "./analytics";

function source(overrides: Partial<TripAnalyticsSource> = {}): TripAnalyticsSource {
  return {
    id: "trip-1",
    status: "Completed",
    settledOnSettlementId: null,
    truck: { id: "truck-1", label: "T-12" },
    trailer: { id: "trailer-1", label: "R-9" },
    loads: [
      {
        id: "load-1",
        vehicleCount: 1,
        compensation: { allocatedGrossCents: 100_000, allocationStatus: "Confirmed" },
      },
      {
        id: "load-2",
        vehicleCount: 1,
        compensation: { allocatedGrossCents: 150_625, allocationStatus: "Confirmed" },
      },
    ],
    movements: [
      { loadId: "load-1", vehicleId: "vehicle-1" },
      { loadId: "load-2", vehicleId: "vehicle-2" },
    ],
    stops: [
      {
        purpose: "Pickup",
        appointmentStart: new Date("2026-02-13T08:00:00.000Z"),
        appointmentEnd: new Date("2026-02-13T09:00:00.000Z"),
        actualArrivalAt: new Date("2026-02-13T08:55:00.000Z"),
        actualDepartureAt: new Date("2026-02-13T09:25:00.000Z"),
      },
      {
        purpose: "Pickup",
        appointmentStart: null,
        appointmentEnd: new Date("2026-02-13T10:00:00.000Z"),
        actualArrivalAt: null,
        actualDepartureAt: null,
      },
      {
        purpose: "Delivery",
        appointmentStart: new Date("2026-02-13T17:00:00.000Z"),
        appointmentEnd: null,
        actualArrivalAt: new Date("2026-02-13T17:10:00.000Z"),
        actualDepartureAt: new Date("2026-02-13T17:25:00.000Z"),
      },
    ],
    confirmedCompensation: {
      grossBasisCents: 250_625,
      driverPayCents: 175_438,
      contributionCents: 75_187,
    },
    ...overrides,
  };
}

describe("summarizeTripAnalytics", () => {
  it("computes money, service, workflow, and equipment metrics on their honest grains", () => {
    const result = summarizeTripAnalytics([
      source(),
      source({
        id: "trip-2",
        status: "AllDelivered",
        truck: null,
        trailer: null,
        loads: [{
          id: "load-3",
          vehicleCount: 1,
          compensation: { allocatedGrossCents: 50_000, allocationStatus: "Confirmed" },
        }],
        movements: [
          { loadId: "load-3", vehicleId: "vehicle-3" },
          { loadId: "load-3", vehicleId: "vehicle-3" },
        ],
        stops: [{
          purpose: "Delivery",
          appointmentStart: null,
          appointmentEnd: null,
          actualArrivalAt: null,
          actualDepartureAt: new Date("2026-02-13T19:00:00.000Z"),
        }],
        confirmedCompensation: null,
      }),
    ]);

    expect(result.scope).toEqual({
      tripCount: 2,
      activeTripCount: 1,
      completedTripCount: 1,
      confirmedTripCount: 1,
      loadCount: 3,
      vehicleCount: 3,
      vehicleEligibleTripCount: 2,
      vehicleCoveredTripCount: 2,
    });
    expect(result.money).toEqual({
      tripGrossCents: 300_625,
      confirmedTripPayCents: 175_438,
      confirmedContributionCents: 75_187,
      grossPerLoadCents: 100_208,
      grossPerVehicleCents: 100_208,
    });
    expect(result.service).toMatchObject({
      averageDwellMinutes: 23,
      dwellMeasuredStopCount: 2,
      departedStopCount: 3,
      pickup: { onTimeCount: 1, measuredCount: 1, commitmentCount: 2, rateBps: 10_000 },
      delivery: { onTimeCount: 0, measuredCount: 1, commitmentCount: 1, rateBps: 0 },
    });
    expect(result.workflow).toEqual({ awaitingCloseCount: 1, awaitingSettlementCount: 1 });
    expect(result.equipment.trucks[0]).toEqual({
      id: "truck-1",
      label: "T-12",
      tripCount: 1,
      confirmedTripCount: 1,
      grossCents: 250_625,
      driverPayCents: 175_438,
      contributionCents: 75_187,
      contributionMarginBps: 3_000,
    });
    expect(result.equipment.trailers[0]).toMatchObject({ label: "R-9", grossCents: 250_625 });
    expect(result.equipment.trucks[1]).toMatchObject({
      label: "Unassigned truck",
      tripCount: 1,
      confirmedTripCount: 0,
      grossCents: 50_000,
      driverPayCents: null,
      contributionCents: null,
      contributionMarginBps: null,
    });
  });

  it("shows all equipment gross but withholds a partial group's contribution", () => {
    const result = summarizeTripAnalytics([
      source(),
      source({
        id: "trip-2",
        loads: [{
          id: "load-3",
          vehicleCount: 1,
          compensation: { allocatedGrossCents: 50_000, allocationStatus: "Confirmed" },
        }],
        movements: [{ loadId: "load-3", vehicleId: "vehicle-3" }],
        confirmedCompensation: null,
      }),
    ]);
    expect(result.equipment.trucks).toEqual([{
      id: "truck-1",
      label: "T-12",
      tripCount: 2,
      confirmedTripCount: 1,
      grossCents: 300_625,
      driverPayCents: null,
      contributionCents: null,
      contributionMarginBps: null,
    }]);
  });

  it("preserves a signed loss in contribution and equipment margin", () => {
    const result = summarizeTripAnalytics([source({
      loads: [{
        id: "load-loss",
        vehicleCount: 1,
        compensation: { allocatedGrossCents: 20_000, allocationStatus: "Confirmed" },
      }],
      confirmedCompensation: {
        grossBasisCents: 20_000,
        driverPayCents: 25_000,
        contributionCents: -5_000,
      },
    })]);
    expect(result.money.confirmedContributionCents).toBe(-5_000);
    expect(result.equipment.trucks[0].contributionMarginBps).toBe(-2_500);
  });

  it("returns null, not zero, when a divisor or service sample is unknown", () => {
    const result = summarizeTripAnalytics([]);
    expect(result.money.grossPerLoadCents).toBeNull();
    expect(result.money.grossPerVehicleCents).toBeNull();
    expect(result.money.confirmedTripPayCents).toBeNull();
    expect(result.money.confirmedContributionCents).toBeNull();
    expect(result.service.averageDwellMinutes).toBeNull();
    expect(result.service.pickup.rateBps).toBeNull();
  });

  it("withholds gross per vehicle when any loaded Trip lacks movement coverage", () => {
    const result = summarizeTripAnalytics([
      source(),
      source({
        id: "trip-without-movements",
        loads: [{
          id: "load-3",
          vehicleCount: 1,
          compensation: { allocatedGrossCents: 50_000, allocationStatus: "Confirmed" },
        }],
        movements: [],
        confirmedCompensation: null,
      }),
    ]);
    expect(result.scope).toMatchObject({
      vehicleEligibleTripCount: 2,
      vehicleCoveredTripCount: 1,
    });
    expect(result.money.grossPerVehicleCents).toBeNull();
  });

  it("withholds gross per vehicle when a loaded Trip has only partial movement coverage", () => {
    const result = summarizeTripAnalytics([source({
      loads: [
        {
          id: "load-1",
          vehicleCount: 1,
          compensation: { allocatedGrossCents: 100_000, allocationStatus: "Confirmed" },
        },
        {
          id: "load-2",
          vehicleCount: 2,
          compensation: { allocatedGrossCents: 150_625, allocationStatus: "Confirmed" },
        },
      ],
      movements: [
        { loadId: "load-1", vehicleId: "vehicle-1" },
        { loadId: "load-2", vehicleId: "vehicle-2" },
      ],
    })]);
    expect(result.scope).toMatchObject({
      vehicleCount: 2,
      vehicleEligibleTripCount: 1,
      vehicleCoveredTripCount: 0,
    });
    expect(result.money.grossPerVehicleCents).toBeNull();
  });

  it("fails closed on missing load money or a non-reconciling frozen compensation", () => {
    expect(() => summarizeTripAnalytics([source({
      loads: [{ id: "load-missing", vehicleCount: 1, compensation: null }],
      confirmedCompensation: null,
    })])).toThrow(MoneyError);
    expect(() => summarizeTripAnalytics([source({
      confirmedCompensation: {
        grossBasisCents: 250_625,
        driverPayCents: 175_438,
        contributionCents: 1,
      },
    })])).toThrow(/does not reconcile/);
  });

  it("rejects a negative dwell interval instead of hiding it in the average", () => {
    expect(() => summarizeTripAnalytics([source({
      stops: [{
        purpose: "Pickup",
        appointmentStart: null,
        appointmentEnd: null,
        actualArrivalAt: new Date("2026-02-13T10:00:00.000Z"),
        actualDepartureAt: new Date("2026-02-13T09:00:00.000Z"),
      }],
    })])).toThrow(TripAnalyticsDataError);
  });
});
