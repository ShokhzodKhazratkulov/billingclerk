import { describe, expect, it } from "vitest";
import {
  planTripAssignmentRecommendations,
  type TripAssignmentCandidateFacts,
} from "./assignment-recommendation-plan";

function candidate(overrides: Partial<TripAssignmentCandidateFacts> = {}): TripAssignmentCandidateFacts {
  return {
    driverId: "driver-1",
    driverName: "Alex Driver",
    availabilityStatus: "Available",
    truck: { id: "truck-1", label: "T-1", status: "Active" },
    trailer: { id: "trailer-1", label: "R-1", status: "Active", nominalVehicleCapacity: 7 },
    driverOverlap: false,
    truckOverlap: false,
    trailerOverlap: false,
    payBasis: "PercentGross",
    ...overrides,
  };
}

describe("deterministic Trip assignment recommendations", () => {
  it("hard-filters conflicts and recommends the tightest proven capacity fit", () => {
    const rows = planTripAssignmentRecommendations({
      requiredPeakCapacity: 6,
      driverPayEnabled: true,
      plannedMiles: 300,
      candidates: [
        candidate({ driverId: "wide", driverName: "Wide", trailer: { id: "r9", label: "R-9", status: "Active", nominalVehicleCapacity: 9 } }),
        candidate({ driverId: "fit", driverName: "Fit", trailer: { id: "r7", label: "R-7", status: "Active", nominalVehicleCapacity: 7 } }),
        candidate({ driverId: "busy", driverName: "Busy", driverOverlap: true }),
      ],
    });
    expect(rows.map(({ driverId }) => driverId)).toEqual(["fit", "wide", "busy"]);
    expect(rows[0]).toMatchObject({ recommended: true, eligibility: "eligible", capacitySlack: 1 });
    expect(rows[2]?.reasons).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "driver_overlap", severity: "blocker" }),
    ]));
  });

  it("keeps missing capacity/pay as explicit unknowns and never uses proximity", () => {
    const [row] = planTripAssignmentRecommendations({
      requiredPeakCapacity: 4,
      driverPayEnabled: true,
      plannedMiles: null,
      candidates: [candidate({ trailer: { id: "r", label: "R", status: "Active", nominalVehicleCapacity: null }, payBasis: null })],
    });
    expect(row).toMatchObject({ eligibility: "eligible_with_unknowns", capacitySlack: null });
    expect(row?.reasons.map(({ code }) => code)).toEqual([
      "capacity_missing",
      "pay_policy_missing",
      "proximity_unavailable",
    ]);
  });
});
