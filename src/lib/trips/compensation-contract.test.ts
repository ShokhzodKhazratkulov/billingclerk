import { describe, expect, it } from "vitest";
import {
  tripCompensationConfirmSchema,
  tripCompensationPolicyRevisionSchema,
  tripCompensationPreviewSchema,
  tripCompensationVoidSchema,
} from "./compensation-contract";

describe("Trip compensation API contracts", () => {
  it("accepts exact shapes for each policy basis", () => {
    expect(tripCompensationPolicyRevisionSchema.safeParse({
      driverId: "driver-1",
      basis: "PercentGross",
      percentBps: 7_000,
    }).success).toBe(true);
    expect(tripCompensationPolicyRevisionSchema.safeParse({
      driverId: "driver-1",
      basis: "Hybrid",
      percentBps: 2_500,
      flatCents: 10_000,
    }).success).toBe(true);
    expect(tripCompensationPolicyRevisionSchema.safeParse({
      driverId: "driver-1",
      basis: "Manual",
    }).success).toBe(true);
  });

  it("rejects missing, cross-basis, negative, floating, and unknown money fields", () => {
    for (const input of [
      { driverId: "driver-1", basis: "PercentGross" },
      { driverId: "driver-1", basis: "PercentGross", percentBps: 7_000, flatCents: 1 },
      { driverId: "driver-1", basis: "FlatPerTrip", flatCents: -1 },
      { driverId: "driver-1", basis: "PerMile", perMileCents: 1.5 },
      { driverId: "driver-1", basis: "Hybrid" },
      { driverId: "driver-1", basis: "Manual", flatCents: 1 },
      { driverId: "driver-1", basis: "Manual", surprise: true },
    ]) {
      expect(tripCompensationPolicyRevisionSchema.safeParse(input).success).toBe(false);
    }
  });

  it("keeps preview, confirm, and void commands strict and integer-cents only", () => {
    expect(tripCompensationPreviewSchema.parse({ manualDriverPayCents: 123_45 }))
      .toEqual({ manualDriverPayCents: 123_45 });
    expect(tripCompensationConfirmSchema.parse({ requestId: "request-1" }))
      .toEqual({ requestId: "request-1" });
    expect(tripCompensationVoidSchema.parse({
      requestId: "request-2",
      reason: "Incorrect policy",
    })).toEqual({ requestId: "request-2", reason: "Incorrect policy" });
    expect(tripCompensationPreviewSchema.safeParse({ manualDriverPayCents: 1.5 }).success)
      .toBe(false);
    expect(tripCompensationConfirmSchema.safeParse({ requestId: "request-1", extra: 1 }).success)
      .toBe(false);
    expect(tripCompensationVoidSchema.safeParse({ requestId: "request-2", reason: "x" }).success)
      .toBe(false);
  });
});
