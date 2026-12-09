import { describe, it, expect } from "vitest";
import {
  INSPECTION_PHASES,
  INSPECTION_STATUSES,
  INSPECTION_CONDITIONS,
  DAMAGE_CODES,
  DAMAGE_CODE_LIST,
  conditionsToArray,
  arrayToConditions,
  canSignPhase,
  isPhaseSigned,
  computeInspectLinkState,
  missingRequiredPhotoAngles,
  PHOTO_ANGLES,
} from "./inspection-shared";

describe("conditions CSV ↔ array (the stored pickupConditions/deliveryConditions shape)", () => {
  it("round-trips a clean token set", () => {
    expect(arrayToConditions(["Dark", "Rain"])).toBe("Dark,Rain");
    expect(conditionsToArray("Dark,Rain")).toEqual(["Dark", "Rain"]);
    expect(arrayToConditions(conditionsToArray("Dark,Rain"))).toBe("Dark,Rain");
  });

  it("drops unknown tokens and whitespace garbage (garbage never round-trips into the column)", () => {
    expect(conditionsToArray("Dark,Wet, Rain ,,Snowy")).toEqual(["Dark", "Rain"]);
    expect(arrayToConditions(["Dark", "EVIL", " Rain "])).toBe("Dark,Rain");
  });

  it("dedupes repeated tokens", () => {
    expect(conditionsToArray("Dark,Dark,Rain,Dark")).toEqual(["Dark", "Rain"]);
    expect(arrayToConditions(["Snow", "Snow"])).toBe("Snow");
  });

  it("null/undefined/empty → [] and \"\" (total, never throws)", () => {
    expect(conditionsToArray(null)).toEqual([]);
    expect(conditionsToArray(undefined)).toEqual([]);
    expect(conditionsToArray("")).toEqual([]);
    expect(arrayToConditions(null)).toBe("");
    expect(arrayToConditions([])).toBe("");
  });

  it("accepts every canonical condition token", () => {
    expect(conditionsToArray(INSPECTION_CONDITIONS.join(","))).toEqual([...INSPECTION_CONDITIONS]);
  });
});

describe("canSignPhase — the transition predicate (mirrors the server updateMany guards)", () => {
  it("Pickup is signable ONLY from Draft", () => {
    expect(canSignPhase("Draft", "Pickup")).toBe(true);
    expect(canSignPhase("PickupSigned", "Pickup")).toBe(false);
    expect(canSignPhase("Completed", "Pickup")).toBe(false);
    expect(canSignPhase("Voided", "Pickup")).toBe(false);
  });

  it("Delivery is signable only after pickup is signed", () => {
    expect(canSignPhase("Draft", "Delivery")).toBe(false);
    expect(canSignPhase("PickupSigned", "Delivery")).toBe(true);
    expect(canSignPhase("Completed", "Delivery")).toBe(false);
    expect(canSignPhase("Voided", "Delivery")).toBe(false);
  });

  it("an unknown/garbage status is never signable", () => {
    expect(canSignPhase("Bogus", "Pickup")).toBe(false);
    expect(canSignPhase("Bogus", "Delivery")).toBe(false);
    expect(canSignPhase("", "Delivery")).toBe(false);
  });
});

describe("isPhaseSigned — keyed on the signedAt stamps, not status", () => {
  it("reads the per-phase signedAt", () => {
    const insp = { pickupSignedAt: new Date(), deliverySignedAt: null };
    expect(isPhaseSigned(insp, "Pickup")).toBe(true);
    expect(isPhaseSigned(insp, "Delivery")).toBe(false);
  });

  it("a Completed-without-pickup inspection reports pickup UNsigned (the skipped-origin case)", () => {
    const insp = { pickupSignedAt: null, deliverySignedAt: "2026-07-06T12:00:00.000Z" };
    expect(isPhaseSigned(insp, "Pickup")).toBe(false);
    expect(isPhaseSigned(insp, "Delivery")).toBe(true);
  });

  it("missing stamps → false", () => {
    expect(isPhaseSigned({}, "Pickup")).toBe(false);
    expect(isPhaseSigned({}, "Delivery")).toBe(false);
  });
});

describe("computeInspectLinkState — the public page's read-only vs active decision (C-2)", () => {
  it("signed phase → done (existing behavior)", () => {
    const insp = { status: "PickupSigned", pickupSignedAt: new Date(), deliverySignedAt: null };
    expect(computeInspectLinkState(insp, "Pickup")).toBe("done");
  });

  it("Draft, unsigned, signable → active", () => {
    const insp = { status: "Draft", pickupSignedAt: null, deliverySignedAt: null };
    expect(computeInspectLinkState(insp, "Pickup")).toBe("active");
    expect(computeInspectLinkState(insp, "Delivery")).toBe("done");
  });

  it("Pickup link on a Completed inspection whose pickup was SKIPPED → done (read-only, not active)", () => {
    // The F2 bug: pickupSignedAt null on a Completed inspection made isPhaseSigned
    // report unsigned, so the page rendered an 'active' pickup form whose every
    // save/sign would 409. canSignPhase('Completed','Pickup') is false → done.
    const insp = { status: "Completed", pickupSignedAt: null, deliverySignedAt: new Date() };
    expect(isPhaseSigned(insp, "Pickup")).toBe(false); // the trap
    expect(computeInspectLinkState(insp, "Pickup")).toBe("done"); // the fix
  });

  it("Delivery link on a Completed inspection → done", () => {
    const insp = { status: "Completed", pickupSignedAt: new Date(), deliverySignedAt: new Date() };
    expect(computeInspectLinkState(insp, "Delivery")).toBe("done");
  });

  it("Pickup link on a PickupSigned inspection (already signed) → done", () => {
    const insp = { status: "PickupSigned", pickupSignedAt: new Date(), deliverySignedAt: null };
    expect(computeInspectLinkState(insp, "Pickup")).toBe("done");
  });

  it("Delivery link on a PickupSigned inspection → active (delivery still open)", () => {
    const insp = { status: "PickupSigned", pickupSignedAt: new Date(), deliverySignedAt: null };
    expect(computeInspectLinkState(insp, "Delivery")).toBe("active");
  });
});

describe("missingRequiredPhotoAngles", () => {
  it("requires all eight evidence slots, deduping retakes", () => {
    expect(missingRequiredPhotoAngles([...PHOTO_ANGLES, "front"])).toEqual([]);
    expect(
      missingRequiredPhotoAngles(
        PHOTO_ANGLES.filter((angle) => angle !== "vin")
      )
    ).toEqual(["vin"]);
    expect(missingRequiredPhotoAngles([null, "front"])).toHaveLength(
      PHOTO_ANGLES.length - 1
    );
  });
});

describe("value sets stay in lockstep with the schema's comment-documented unions", () => {
  it("phases and statuses are exactly the documented sets", () => {
    expect(INSPECTION_PHASES).toEqual(["Pickup", "Delivery"]);
    expect(INSPECTION_STATUSES).toEqual(["Draft", "PickupSigned", "Completed", "Voided"]);
  });

  it("the damage legend is the 19-code SD set with labels", () => {
    expect(DAMAGE_CODE_LIST).toHaveLength(19);
    expect(DAMAGE_CODES.BR).toBe("Broken");
    expect(DAMAGE_CODES.FF).toBe("Foreign Fluid");
    expect(DAMAGE_CODES.MS).toBe("Multiple Scratches");
    expect(DAMAGE_CODES.SC).toBe("Scuffed");
  });
});
