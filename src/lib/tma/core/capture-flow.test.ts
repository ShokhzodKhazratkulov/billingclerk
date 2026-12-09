import { describe, expect, it } from "vitest";
import { PHOTO_ANGLES } from "@/lib/inspection-shared";
import {
  canFinish,
  canProceedToSign,
  captureProgress,
  captureReducer,
  initialCaptureState,
  nextAngle,
  photoCount,
  preSignWarning,
  remainingAngles,
  stepIndex,
  type CaptureAction,
  type CaptureState,
} from "@/lib/tma/core/capture-flow";

function run(state: CaptureState, ...actions: CaptureAction[]): CaptureState {
  return actions.reduce(captureReducer, state);
}

const start = initialCaptureState();

function coverAll(): CaptureState {
  return run(
    start,
    ...PHOTO_ANGLES.map((angle) => ({
      type: "photoCaptured" as const,
      angle,
    }))
  );
}

describe("checklist coverage", () => {
  it("starts on photos with nothing captured", () => {
    expect(start.step).toBe("photos");
    expect(photoCount(start)).toBe(0);
    expect(nextAngle(start)).toBe(PHOTO_ANGLES[0]);
  });

  it("rehydrates exact durable coverage without duplicating extra photos", () => {
    const hydrated = run(start, {
      type: "hydrate",
      covered: ["rear", "front", "rear"],
      extraCount: 2,
      damageCount: 3,
      attested: false,
      conditionsRecorded: false,
    });
    expect(hydrated).toMatchObject({
      covered: ["front", "rear"],
      extraCount: 2,
      damageCount: 3,
    });
    expect(
      run(hydrated, {
        type: "hydrate",
        covered: ["rear", "front"],
        extraCount: 2,
        damageCount: 3,
        attested: false,
        conditionsRecorded: false,
      })
    ).toEqual(hydrated);
  });

  it("walks the evidence rail in field order", () => {
    const afterOdometer = run(start, { type: "photoCaptured", angle: "odometer" });
    expect(nextAngle(afterOdometer)).toBe("left");
  });

  it("prompts for keys after the vehicle frame views", () => {
    const framesComplete = run(
      start,
      ...PHOTO_ANGLES.slice(0, 6).map((angle) => ({
        type: "photoCaptured" as const,
        angle,
      }))
    );
    expect(nextAngle(framesComplete)).toBe("keys");
  });

  it("does not double-count a retaken angle", () => {
    const state = run(
      start,
      { type: "photoCaptured", angle: "front" },
      { type: "photoCaptured", angle: "front" }
    );
    expect(state.covered).toEqual(["front"]);
    expect(photoCount(state)).toBe(1);
  });

  it("counts extra photos separately from the checklist", () => {
    const state = run(
      start,
      { type: "photoCaptured", angle: "front" },
      { type: "photoCaptured", angle: null },
      { type: "photoCaptured", angle: null }
    );
    expect(state.extraCount).toBe(2);
    expect(photoCount(state)).toBe(3);
    // Extras do not fill checklist slots.
    expect(captureProgress(state).done).toBe(1);
  });

  it("uncovers an angle when its photo is removed", () => {
    const state = run(
      start,
      { type: "photoCaptured", angle: "rear" },
      { type: "photoRemoved", angle: "rear" }
    );
    expect(state.covered).toEqual([]);
    expect(nextAngle(state)).toBe(PHOTO_ANGLES[0]);
  });

  it("never drives the extra count below zero", () => {
    const state = run(start, { type: "photoRemoved", angle: null });
    expect(state.extraCount).toBe(0);
  });

  it("reports completion once every required evidence slot is covered", () => {
    const state = coverAll();
    expect(nextAngle(state)).toBeNull();
    expect(remainingAngles(state)).toEqual([]);
    expect(captureProgress(state)).toMatchObject({
      done: PHOTO_ANGLES.length,
      total: PHOTO_ANGLES.length,
      ratio: 1,
      label: "8 of 8 photos",
    });
  });

  it("counts every required evidence slot in checklist progress", () => {
    const state = run(start, { type: "photoCaptured", angle: "odometer" });
    expect(captureProgress(state)).toMatchObject({
      done: 1,
      total: PHOTO_ANGLES.length,
      label: "1 of 8 photos",
    });
    expect(photoCount(state)).toBe(1);
  });
});

describe("step navigation", () => {
  it("advances and goes back through the steps", () => {
    // photos → review → sign. There is no damage step: condition capture lives
    // inside the camera, so a clean vehicle never passes through a condition
    // surface on its way to the signature.
    const atReview = run(start, { type: "advance" });
    expect(atReview.step).toBe("review");
    expect(run(atReview, { type: "back" }).step).toBe("photos");
  });

  it("clamps at both ends", () => {
    expect(run(start, { type: "back" }).step).toBe("photos");
    const atSign = run(start, { type: "goToStep", step: "sign" }, { type: "advance" });
    expect(atSign.step).toBe("sign");
  });

  it("marks review as seen only when the driver actually reaches it", () => {
    expect(start.reviewed).toBe(false);
    expect(run(start, { type: "goToStep", step: "photos" }).reviewed).toBe(false);
    expect(run(start, { type: "goToStep", step: "review" }).reviewed).toBe(true);
  });

  it("keeps reviewed set once it is true", () => {
    const seen = run(start, { type: "goToStep", step: "review" });
    expect(run(seen, { type: "goToStep", step: "photos" }).reviewed).toBe(true);
  });

  it("orders steps for the shell", () => {
    expect(stepIndex("photos")).toBe(0);
    expect(stepIndex("review")).toBe(1);
    expect(stepIndex("sign")).toBe(2);
  });
});

describe("damage count", () => {
  it("tracks the current count and refuses negatives", () => {
    expect(run(start, { type: "damageChanged", count: 3 }).damageCount).toBe(3);
    expect(run(start, { type: "damageChanged", count: -2 }).damageCount).toBe(0);
  });
});

describe("signing rules", () => {
  it("mirrors the server rule — every required slot is necessary", () => {
    expect(canProceedToSign(start)).toBe(false);
    expect(canProceedToSign(run(start, { type: "photoCaptured", angle: "front" }))).toBe(false);
    expect(canProceedToSign(coverAll())).toBe(true);
  });

  it("demands the full evidence set before signing", () => {
    expect(preSignWarning(start)).toContain("Capture every required photo");
  });

  it("blocks while required evidence is missing", () => {
    const state = run(start, { type: "photoCaptured", angle: "front" });
    const warning = preSignWarning(state);
    expect(warning).toContain("Missing");
    expect(warning).toContain("Capture every required photo");
    expect(canProceedToSign(state)).toBe(false);
  });

  it("names two missing evidence slots with 'and'", () => {
    const state = run(
      start,
      ...PHOTO_ANGLES.slice(0, -2).map((angle) => ({
        type: "photoCaptured" as const,
        angle,
      }))
    );
    expect(preSignWarning(state)).toMatch(/Missing .+ and .+\./);
  });

  it("asks for the condition once the checklist is complete", () => {
    // The checklist alone is no longer silence. Eight photos and nothing said
    // about the vehicle's condition is exactly the state the owner asked about:
    // a clean car and a car nobody looked at were byte-identical here.
    expect(preSignWarning(coverAll())).toBe(
      "Record the vehicle's condition before signing."
    );
  });

  it("falls silent once the checklist is complete AND the condition is stated", () => {
    expect(
      preSignWarning(run(coverAll(), { type: "damageChanged", count: 1 }))
    ).toBeNull();
    expect(preSignWarning({ ...coverAll(), attested: true })).toBeNull();
  });

  it("names the missing PHOTOS first, never the condition", () => {
    // A driver told to record a condition they cannot yet attest to would be
    // sent to a control that refuses them: the clean claim needs all eight
    // angles. Photos are the larger job and they come first.
    const state = run(start, { type: "photoCaptured", angle: "front" });
    expect(preSignWarning(state)).toContain("Capture every required photo");
    expect(preSignWarning(state)).not.toContain("condition");
  });
});

describe("canFinish — the condition must be STATED, not merely absent", () => {
  it("is false with all eight angles, zero marks and no attestation", () => {
    // The whole point of the field. `canProceedToSign` is true here — the
    // server's evidence rule is satisfied — and finishing is still refused.
    const state = coverAll();
    expect(canProceedToSign(state)).toBe(true);
    expect(canFinish(state)).toBe(false);
  });

  it("is true with any of the THREE satisfiers", () => {
    expect(canFinish(run(coverAll(), { type: "damageChanged", count: 1 }))).toBe(true);
    expect(canFinish({ ...coverAll(), attested: true })).toBe(true);
    // The third, on the owner's ruling: a recorded visibility limitation is a
    // statement about the vehicle. Without it the driver who honestly ticked
    // "Dark" could not sign at all — the clean claim is refused while a chip
    // stands — so their only routes would be retracting the chip or inventing
    // a mark, and a gate paid for in falsified evidence is not a gate.
    expect(canFinish({ ...coverAll(), conditionsRecorded: true })).toBe(true);
  });

  it("does NOT let a chip stand in for the clean claim", () => {
    // The two fields are independent and must stay so. `conditionsRecorded`
    // opens Finish; only `attested` is the affirmative clean claim, and the
    // server refuses to record one on a row that has conditions.
    const chipped = { ...coverAll(), conditionsRecorded: true };
    expect(chipped.attested).toBe(false);
    expect(canFinish(chipped)).toBe(true);
  });

  it("still refuses the SILENT vehicle — the original invariant does not loosen", () => {
    // The case the whole field exists for. Widening Finish for chips must not
    // widen it for a driver who said nothing at all.
    const silent = { ...coverAll(), conditionsRecorded: false, attested: false };
    expect(silent.damageCount).toBe(0);
    expect(canFinish(silent)).toBe(false);
    expect(preSignWarning(silent)).toBe("Record the vehicle's condition before signing.");
  });

  it("drops the pre-sign warning once a limitation is recorded", () => {
    // `preSignWarning` and `canFinish` must agree. Split them and the driver
    // meets a banner saying they still owe something over a Finish button that
    // works — C-17, the fix that misses a caller.
    expect(preSignWarning({ ...coverAll(), conditionsRecorded: true })).toBeNull();
  });

  it("is never true without the eight angles, whatever the condition says", () => {
    // Strictly STRONGER than canProceedToSign. An attestation cannot buy a
    // missing photo: the server would refuse the signature anyway, and the
    // printed verb "inspected" would be unbacked.
    const partial = run(start, { type: "photoCaptured", angle: "front" });
    expect(canFinish({ ...partial, attested: true })).toBe(false);
    expect(canFinish(run(partial, { type: "damageChanged", count: 4 }))).toBe(false);
  });

  it("takes `attested` from the hydrate action and never merges it", () => {
    // The durable store is the authority. Adding a mark CLEARS the attestation
    // there, so a reducer that OR-ed the old value would go on offering Finish
    // over a claim the device has retracted.
    const attested = run(coverAll(), {
      type: "hydrate",
      covered: PHOTO_ANGLES,
      extraCount: 0,
      damageCount: 0,
      attested: true,
      conditionsRecorded: false,
    });
    expect(canFinish(attested)).toBe(true);
    const retracted = run(attested, {
      type: "hydrate",
      covered: PHOTO_ANGLES,
      extraCount: 0,
      damageCount: 0,
      attested: false,
      conditionsRecorded: false,
    });
    expect(retracted.attested).toBe(false);
    expect(canFinish(retracted)).toBe(false);
  });
});

describe("unknown actions", () => {
  it("leaves state untouched", () => {
    expect(captureReducer(start, { type: "nope" } as never)).toBe(start);
  });
});
