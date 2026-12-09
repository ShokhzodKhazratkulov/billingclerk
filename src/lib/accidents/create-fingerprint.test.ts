import { describe, expect, it } from "vitest";
import { accidentCreateFingerprint } from "./create-fingerprint";
import { accidentCreateSchema } from "./validation";

const base = {
  requestId: "123e4567-e89b-42d3-a456-426614174000",
  occurredOn: "2026-08-30",
  fatalities: 0,
  injuries: 0,
  towAway: false,
  hazmatRelease: false,
  driverCondition: "NoInjuries",
  driverReceivedMovingTrafficCitationWithin32Hours: false,
  operatedOnPublicRoadInCommerce: null,
  part382CoveredAndSafetySensitive: null,
  excludedActivityOnly: null,
} as const;

describe("accident create fingerprint", () => {
  it("is stable, excludes request identity, and covers content", () => {
    const a = accidentCreateSchema.parse(base);
    const b = accidentCreateSchema.parse({
      ...base,
      requestId: "123e4567-e89b-42d3-a456-426614174001",
    });
    expect(accidentCreateFingerprint(a)).toBe(accidentCreateFingerprint(a));
    expect(accidentCreateFingerprint(a)).toBe(accidentCreateFingerprint(b));
    expect(accidentCreateFingerprint(a)).not.toBe(
      accidentCreateFingerprint(
        accidentCreateSchema.parse({ ...base, narrative: "Changed" })
      )
    );
    expect(accidentCreateFingerprint(a)).not.toBe(
      accidentCreateFingerprint(
        accidentCreateSchema.parse({
          ...base,
          driverReceivedMovingTrafficCitationWithin32Hours: true,
        })
      )
    );
  });

  it("does not collapse omitted subjects into explicit bobtail nulls", () => {
    const omitted = accidentCreateSchema.parse({ ...base, loadId: "load_1" });
    const explicitNull = accidentCreateSchema.parse({
      ...base,
      loadId: "load_1",
      driverId: null,
      truckId: null,
      trailerId: null,
    });
    expect(accidentCreateFingerprint(omitted)).not.toBe(
      accidentCreateFingerprint(explicitNull)
    );
  });
});
