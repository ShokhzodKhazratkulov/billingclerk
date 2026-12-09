import { describe, it, expect } from "vitest";
import {
  buildCleanUpdateData,
  normalizeFkClears,
  type FkClearFlags,
} from "./update-patch";

const NOTHING_CLEARED: FkClearFlags = { driverId: false };

describe("normalizeFkClears", () => {
  it('turns "" into null and reports the intent, per key', () => {
    const patch: { driverId?: string | null } = {
      driverId: "",
    };
    const flags = normalizeFkClears(patch);
    expect(flags).toEqual({ driverId: true });
    expect(patch.driverId).toBeNull();
  });

  it("does not treat an absent key or an explicit null as a clear", () => {
    const patch: { driverId?: string | null } = { driverId: null };
    expect(normalizeFkClears(patch)).toEqual(NOTHING_CLEARED);
  });

});

describe("buildCleanUpdateData", () => {
  it("drops nulls so an absent value never overwrites a stored one", () => {
    const clean = buildCleanUpdateData({ origin: "Dallas", destination: null }, NOTHING_CLEARED);
    expect(clean).toEqual({ origin: "Dallas" });
    expect("destination" in clean).toBe(false);
  });

  it("preserves explicit clears for nullable scalar fields but not required fields", () => {
    const clean = buildCleanUpdateData(
      { loadNumber: null, pickupDate: null, additionalNotes: null, destination: null },
      NOTHING_CLEARED
    );
    expect(clean).toMatchObject({
      loadNumber: null,
      pickupDate: null,
      additionalNotes: null,
    });
    expect("destination" in clean).toBe(false);
  });

  it("clears mileage provenance when mileage is explicitly cleared", () => {
    expect(buildCleanUpdateData({ distanceMiles: null }, NOTHING_CLEARED)).toMatchObject({
      distanceMiles: null,
      milesSource: null,
      milesCalculatedAt: null,
    });
  });

  // Without this re-inject, PUT answers 200 but silently keeps the old driver.
  it("re-injects a driver clear the same way (unchanged behaviour)", () => {
    const clean = buildCleanUpdateData({ driverId: null }, { ...NOTHING_CLEARED, driverId: true });
    expect(clean.driverId).toBeNull();
  });

  it("stamps manual miles provenance on a miles edit", () => {
    const clean = buildCleanUpdateData({ distanceMiles: 740 }, NOTHING_CLEARED);
    expect(clean.milesSource).toBe("manual");
    expect(clean.milesCalculatedAt).toBeNull();
  });

  it("leaves miles provenance alone when the patch carries no miles", () => {
    const clean = buildCleanUpdateData({ origin: "Dallas" }, NOTHING_CLEARED);
    expect("milesSource" in clean).toBe(false);
  });

  it("coerces date strings to Date", () => {
    const clean = buildCleanUpdateData({ pickupDate: "2026-08-12" }, NOTHING_CLEARED);
    expect(clean.pickupDate).toBeInstanceOf(Date);
    expect((clean.pickupDate as Date).toISOString().slice(0, 10)).toBe("2026-08-12");
  });

  it("DROPS an unparseable date rather than writing Invalid Date", () => {
    const clean = buildCleanUpdateData({ deliveryDate: "not-a-date" }, NOTHING_CLEARED);
    expect("deliveryDate" in clean).toBe(false);
  });

  it("does not mutate the input patch", () => {
    const input = { distanceMiles: 10 };
    buildCleanUpdateData(input, NOTHING_CLEARED);
    expect(input).toEqual({ distanceMiles: 10 });
  });
});
