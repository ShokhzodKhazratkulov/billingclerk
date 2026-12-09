import { describe, expect, it } from "vitest";
import { countPtiQuickZones, submitPti } from "./pti";
import { ACTOR, DRIVER, ORG, baseInput, fakeTx } from "./pti-fake-tx.fixture";

describe("submitPti — the 49 CFR 396.13 prior-report review", () => {
  const PRIOR = {
    id: "pti_prior",
    templateId: "tmpl_1",
    defects: [{ id: "defect_oil", sectionKey: "engine", itemKey: "oil_level" }],
  };

  it("writes the review in the SAME transaction, with today's signature key", async () => {
    const { tx, priorReviewCreate } = fakeTx({ prior: PRIOR });
    const result = await submitPti(
      ACTOR,
      baseInput({
        priorReview: {
          inspectionId: "pti_prior",
          dispositions: [{ defectId: "defect_oil", disposition: "Confirmed" }],
        },
      }),
      tx
    );
    expect(result.ok).toBe(true);
    expect(priorReviewCreate).toHaveBeenCalledTimes(1);
    const call = priorReviewCreate.mock.calls.at(0)?.at(0);
    expect(call).toMatchObject({
      data: {
        orgId: ORG,
        inspectionId: "pti_new",
        priorInspectionId: "pti_prior",
        driverId: DRIVER,
        // COPIED from today's inspection — never a client-supplied pointer.
        signatureKey: "documents/pti/org_a/2026/08/sig.png",
        dispositions: [{ defectId: "defect_oil", disposition: "Confirmed" }],
      },
    });
  });

  it("writes nothing when no review was posted", async () => {
    const { tx, priorReviewCreate } = fakeTx();
    const result = await submitPti(ACTOR, baseInput(), tx);
    expect(result.ok).toBe(true);
    expect(priorReviewCreate).not.toHaveBeenCalled();
  });

  it("REFUSES invalid_prior_review when the cited report is not on this truck", async () => {
    const { tx, create } = fakeTx({ prior: null });
    const result = await submitPti(
      ACTOR,
      baseInput({
        priorReview: {
          inspectionId: "pti_someone_elses",
          dispositions: [{ defectId: "defect_oil", disposition: "Confirmed" }],
        },
      }),
      tx
    );
    expect(result).toMatchObject({ ok: false, reason: "invalid_prior_review" });
    // Refused BEFORE anything was written.
    expect(create).not.toHaveBeenCalled();
  });

  /** The contradiction guard: StillPresent without a Fail on the same item
   *  would store a DOT record that disagrees with itself. */
  it("REFUSES StillPresent whose item is not Fail in today's grid", async () => {
    const { tx, create } = fakeTx({ prior: PRIOR });
    const result = await submitPti(
      ACTOR,
      baseInput({
        priorReview: {
          inspectionId: "pti_prior",
          dispositions: [{ defectId: "defect_oil", disposition: "StillPresent" }],
        },
      }),
      tx
    );
    expect(result).toMatchObject({ ok: false, reason: "invalid_prior_review" });
    expect(create).not.toHaveBeenCalled();
  });
});

describe("submitPti — zone timings are telemetry, never a gate", () => {
  const TIMINGS = [
    { zoneKey: "cab_running", enteredAt: "2026-09-09T12:00:00.000Z", clearedAt: "2026-09-09T12:00:03.000Z" },
    { zoneKey: "front_engine", enteredAt: "2026-09-09T12:00:03.000Z", clearedAt: "2026-09-09T12:00:40.000Z" },
  ];

  it("stores the timings and never refuses on them", async () => {
    const { tx, create } = fakeTx();
    const result = await submitPti(ACTOR, baseInput({ zoneTimings: TIMINGS }), tx);
    expect(result.ok).toBe(true);
    expect(create.mock.calls[0]?.[0]?.data).toMatchObject({ zoneTimings: TIMINGS });
  });

  it("omits the column entirely when the client sent none", async () => {
    const { tx, create } = fakeTx();
    await submitPti(ACTOR, baseInput(), tx);
    expect(create.mock.calls[0]?.[0]?.data).not.toHaveProperty("zoneTimings");
  });

  /** F4: an uncleared zone is not a FAST zone, it is an UNFINISHED one.
   *  Counting it as "under 8 s" would invent a pencil-whip signal out of an
   *  abandoned walk. */
  it("stores an uncleared zone and does not count it as fast", async () => {
    const { tx, create } = fakeTx();
    const uncleared = [
      { zoneKey: "securement_height", enteredAt: "2026-09-09T12:04:00.000Z", clearedAt: null },
    ];
    const result = await submitPti(ACTOR, baseInput({ zoneTimings: uncleared }), tx);
    expect(result.ok).toBe(true);
    expect(create.mock.calls[0]?.[0]?.data).toMatchObject({ zoneTimings: uncleared });
    expect(countPtiQuickZones(uncleared)).toBe(0);
  });

  it("counts sub-8s zones for the audit trail without blocking the submit", () => {
    expect(countPtiQuickZones(TIMINGS)).toBe(1);
    expect(countPtiQuickZones(null)).toBe(0);
    expect(
      countPtiQuickZones([{ zoneKey: "z", enteredAt: "nonsense", clearedAt: "also" }])
    ).toBe(0);
  });
});

/**
 * F2 end-to-end through submitPti: the prior report names an item TODAY's
 * template does not have (a v1 report reviewed under v2). Before the fix the
 * whole signed submission was refused `invalid_prior_review`.
 */
describe("submitPti — a prior defect that is not on today's checklist", () => {
  const RETIRED = {
    id: "pti_prior",
    templateId: "tmpl_v1",
    defects: [{ id: "defect_retired", sectionKey: "emergency", itemKey: "prior_dvir" }],
  };

  it("accepts StillPresent as an acknowledgement and still submits", async () => {
    const { tx, priorReviewCreate } = fakeTx({ prior: RETIRED });
    const result = await submitPti(
      ACTOR,
      baseInput({
        priorReview: {
          inspectionId: "pti_prior",
          dispositions: [{ defectId: "defect_retired", disposition: "StillPresent" }],
        },
      }),
      tx
    );
    expect(result.ok).toBe(true);
    const call = priorReviewCreate.mock.calls.at(0)?.at(0);
    expect(call).toMatchObject({
      data: {
        dispositions: [{ defectId: "defect_retired", disposition: "StillPresent" }],
      },
    });
  });
});
