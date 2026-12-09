import { describe, expect, it } from "vitest";
import {
  TRIP_COMPENSATION_DB_INT_MAX,
  TripCompensationError,
  calculateTripCompensation,
} from "./compensation";
import type {
  TripCompensationContext,
  TripCompensationPolicyInput,
} from "./types";

const context: TripCompensationContext = {
  grossBasisCents: 100_000,
  loadCount: 3,
  vehicleCount: 4,
  mileageBasisMiles: 250,
  stopCount: 6,
};

const policy = (
  basis: TripCompensationPolicyInput["basis"],
  fields: Omit<Partial<TripCompensationPolicyInput>, "id" | "basis">
): TripCompensationPolicyInput => ({ id: `policy-${basis}`, basis, ...fields });

describe("calculateTripCompensation", () => {
  it("treats PercentGross as the DRIVER share, not the legacy company cut", () => {
    const result = calculateTripCompensation(policy("PercentGross", { percentBps: 3_000 }), context);
    expect(result.driverPayCents).toBe(30_000);
    expect(result.contributionCents).toBe(70_000);
    expect(result.components).toEqual([
      { kind: "percentGross", amountCents: 30_000, percentBps: 3_000 },
    ]);
  });

  it("uses the canonical half-up rounding primitive for basis points", () => {
    const result = calculateTripCompensation(
      policy("PercentGross", { percentBps: 3_333 }),
      { ...context, grossBasisCents: 33_333 }
    );
    expect(result.driverPayCents).toBe(11_110);
  });

  it.each([
    ["FlatPerTrip", { flatCents: 20_000 }, 20_000],
    ["FlatPerLoad", { flatCents: 2_500 }, 7_500],
    ["PerVehicle", { perVehicleCents: 3_000 }, 12_000],
    ["PerMile", { perMileCents: 55 }, 13_750],
    ["PerStop", { perStopCents: 1_250 }, 7_500],
  ] as const)("computes %s without dollar/float coercion", (basis, fields, expected) => {
    expect(calculateTripCompensation(policy(basis, fields), context).driverPayCents).toBe(expected);
  });

  it("adds every configured Hybrid component and exposes the calculation", () => {
    const result = calculateTripCompensation(
      policy("Hybrid", {
        percentBps: 1_000,
        flatCents: 5_000,
        perVehicleCents: 1_000,
        perMileCents: 10,
        perStopCents: 500,
      }),
      context
    );
    expect(result.driverPayCents).toBe(24_500);
    expect(result.components.map((component) => component.kind)).toEqual([
      "percentGross",
      "flatTrip",
      "vehicle",
      "mile",
      "stop",
    ]);
  });

  it("allows explicit Manual pay with or without a stored Manual policy", () => {
    const manualContext = { ...context, manualDriverPayCents: 77_777 };
    expect(calculateTripCompensation(null, manualContext)).toMatchObject({
      policyId: null,
      basis: "Manual",
      driverPayCents: 77_777,
    });
    expect(
      calculateTripCompensation(policy("Manual", {}), manualContext)
    ).toMatchObject({ policyId: "policy-Manual", driverPayCents: 77_777 });
  });

  it("keeps contribution signed when a guaranteed rate exceeds gross", () => {
    const result = calculateTripCompensation(
      policy("FlatPerTrip", { flatCents: 120_000 }),
      { ...context, grossBasisCents: 90_000 }
    );
    expect(result.driverPayCents).toBe(120_000);
    expect(result.contributionCents).toBe(-30_000);
  });

  it("throws a typed error for an unresolvable non-Manual policy", () => {
    expect(() => calculateTripCompensation(null, context)).toThrowError(
      expect.objectContaining<Partial<TripCompensationError>>({ code: "policy_not_found" })
    );
    expect(() =>
      calculateTripCompensation(policy("PerVehicle", {}), context)
    ).toThrowError(
      expect.objectContaining<Partial<TripCompensationError>>({ code: "policy_shape_invalid" })
    );
  });

  it("refuses unknown mileage instead of silently paying zero", () => {
    expect(() =>
      calculateTripCompensation(
        policy("PerMile", { perMileCents: 50 }),
        { ...context, mileageBasisMiles: null }
      )
    ).toThrowError(
      expect.objectContaining<Partial<TripCompensationError>>({ code: "mileage_missing" })
    );
  });

  it("refuses an empty Hybrid policy, missing manual pay, and unsafe sums", () => {
    expect(() => calculateTripCompensation(policy("Hybrid", {}), context)).toThrow();
    expect(() => calculateTripCompensation(policy("Manual", {}), context)).toThrow();
    expect(() =>
      calculateTripCompensation(
        policy("Hybrid", {
          flatCents: Number.MAX_SAFE_INTEGER,
          perStopCents: 1,
        }),
        { ...context, stopCount: 1 }
      )
    ).toThrowError(
      expect.objectContaining<Partial<TripCompensationError>>({ code: "unsafe_amount" })
    );
    expect(() =>
      calculateTripCompensation(
        policy("PercentGross", { percentBps: 10_000 }),
        { ...context, grossBasisCents: Number.MAX_SAFE_INTEGER }
      )
    ).toThrowError(
      expect.objectContaining<Partial<TripCompensationError>>({ code: "unsafe_amount" })
    );
  });

  it("rejects values JavaScript can represent but PostgreSQL INTEGER cannot persist", () => {
    expect(() => calculateTripCompensation(
      policy("PercentGross", { percentBps: 1 }),
      { ...context, grossBasisCents: TRIP_COMPENSATION_DB_INT_MAX + 1 }
    )).toThrowError(expect.objectContaining<Partial<TripCompensationError>>({
      code: "unsafe_amount",
    }));
    expect(() => calculateTripCompensation(
      policy("Hybrid", {
        flatCents: TRIP_COMPENSATION_DB_INT_MAX,
        perVehicleCents: 1,
      }),
      { ...context, vehicleCount: 1 }
    )).toThrowError(expect.objectContaining<Partial<TripCompensationError>>({
      code: "unsafe_amount",
    }));
  });

  it.each([-1, 10_001, 1.5])("refuses invalid driver-share basis points %s", (percentBps) => {
    expect(() =>
      calculateTripCompensation(policy("PercentGross", { percentBps }), context)
    ).toThrowError(
      expect.objectContaining<Partial<TripCompensationError>>({ code: "policy_shape_invalid" })
    );
  });

  it.each([
    ["grossBasisCents", -1],
    ["loadCount", 1.5],
    ["vehicleCount", Number.MAX_VALUE],
    ["stopCount", -1],
    ["mileageBasisMiles", 1.5],
    ["manualDriverPayCents", -1],
  ] as const)("refuses invalid context field %s", (field, value) => {
    expect(() =>
      calculateTripCompensation(policy("FlatPerTrip", { flatCents: 1 }), {
        ...context,
        [field]: value,
      })
    ).toThrowError(
      expect.objectContaining<Partial<TripCompensationError>>({ code: "context_invalid" })
    );
  });
});
