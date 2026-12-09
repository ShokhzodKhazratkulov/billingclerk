import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import type { PtiChecklistSectionDef } from "@/lib/mobile/pti-contract";
import {
  ptiTemplateItemKeys,
  projectPtiPriorInspection,
  ptiPriorGroundsRig,
  ptiReviewRequired,
  validatePtiPriorReview,
  type PtiPriorInspectionRow,
} from "./pti-prior-review";

const SECTIONS: PtiChecklistSectionDef[] = [
  {
    key: "walk_around",
    label: "Walk-around",
    walkOrder: 3,
    items: [
      { key: "tires", label: "Tires — every position", critical: false },
      {
        key: "coupling",
        label: "Coupling — fifth wheel, glad hands, hoses",
        critical: true,
        conditional: "trailer",
      },
    ],
  },
  {
    key: "securement_height",
    label: "Load securement & height",
    walkOrder: 5,
    items: [
      {
        key: "tiedown_gear",
        label: "Straps, chains, ratchets and anchor points",
        critical: true,
        conditional: "loaded",
      },
    ],
  },
];

/** TODAY's template keys. Same vocabulary as the prior report here, so the
 *  default fixture exercises the carry-forward-IS-possible branch. */
const TODAY_KEYS = ptiTemplateItemKeys(SECTIONS);

/** A driver reviewing a v1 report under the v2 checklist: today's template
 *  has NONE of the prior report's item keys. */
const FOREIGN_KEYS: ReadonlySet<string> = new Set(["cab_running:air_brakes"]);

function priorRow(overrides: Partial<PtiPriorInspectionRow> = {}): PtiPriorInspectionRow {
  return {
    id: "pti_prior",
    type: "PostTrip",
    truckId: "truck_1",
    trailerId: "trailer_7",
    shiftDate: new Date("2026-09-08T00:00:00.000Z"),
    completedAt: new Date("2026-09-08T22:41:00.000Z"),
    safeToOperate: true,
    driver: { name: "M. Reed" },
    template: { sections: SECTIONS },
    defects: [
      {
        id: "defect_tires",
        sectionKey: "walk_around",
        itemKey: "tires",
        severity: "NeedsRepair",
        status: "Open",
        note: "RR outside shoulder wear",
        resolvedAt: null,
        resolutionNote: null,
      },
      {
        id: "defect_coupling",
        sectionKey: "walk_around",
        itemKey: "coupling",
        severity: "OutOfService",
        status: "Repaired",
        note: "glad hand seal weeping",
        resolvedAt: new Date("2026-09-08T23:10:00.000Z"),
        resolutionNote: "replaced both seals",
      },
    ],
    ...overrides,
  };
}

describe("projectPtiPriorInspection — 49 CFR 396.13(c) towed-unit filter", () => {
  it("shows EVERY defect when the same trailer is still in the combination", () => {
    const prior = projectPtiPriorInspection(priorRow(), {
      truckId: "truck_1",
      trailerId: "trailer_7",
      todayItemKeys: TODAY_KEYS,
    });
    expect(prior.defects.map((d) => d.id)).toEqual(["defect_tires", "defect_coupling"]);
  });

  it("drops only the TRAILER-scoped defect when the towed unit changed", () => {
    const prior = projectPtiPriorInspection(priorRow(), {
      truckId: "truck_1",
      trailerId: "trailer_9",
      todayItemKeys: TODAY_KEYS,
    });
    expect(prior.defects.map((d) => d.id)).toEqual(["defect_tires"]);
  });

  it("drops the trailer-scoped defect when today is bobtail", () => {
    const prior = projectPtiPriorInspection(priorRow(), {
      truckId: "truck_1",
      trailerId: null,
      todayItemKeys: TODAY_KEYS,
    });
    expect(prior.defects.map((d) => d.id)).toEqual(["defect_tires"]);
  });

  /**
   * C-18: the deciding fact is on screen. A driver who cannot see that the
   * shop already certified the repair has no basis for confirming the row —
   * and a driver who cannot see that it is still Open might assume it was
   * fixed. Both halves ride on the wire.
   */
  it("carries the driver's note AND the carrier's certification onto the wire", () => {
    const prior = projectPtiPriorInspection(priorRow(), {
      truckId: "truck_1",
      trailerId: "trailer_7",
      todayItemKeys: TODAY_KEYS,
    });
    expect(prior.defects[1]).toMatchObject({
      label: "Coupling — fifth wheel, glad hands, hoses",
      status: "Repaired",
      note: "glad hand seal weeping",
      resolutionNote: "replaced both seals",
    });
    expect(prior.defects[1]?.resolvedAt).toBe("2026-09-08T23:10:00.000Z");
    expect(prior.driverName).toBe("M. Reed");
    expect(prior.shiftDate).toBe("2026-09-08");
  });

  /** A defect raised against a RETIRED generation's item key still has to
   *  read as a sentence — the label is resolved from the PRIOR report's own
   *  template, and falls back to the key rather than to an empty row. */
  it("falls back to the item key when the prior template no longer has the item", () => {
    const row = priorRow({ template: { sections: [] } });
    const prior = projectPtiPriorInspection(row, {
      truckId: "truck_1",
      trailerId: "trailer_7",
      todayItemKeys: TODAY_KEYS,
    });
    expect(prior.defects.map((d) => d.label)).toEqual(["tires", "coupling"]);
  });
});

describe("ptiReviewRequired / ptiPriorGroundsRig", () => {
  const base = projectPtiPriorInspection(priorRow(), {
    truckId: "truck_1",
    trailerId: "trailer_7",
    todayItemKeys: TODAY_KEYS,
  });

  it("requires no review when there is no prior report at all", () => {
    expect(ptiReviewRequired(null)).toBe(false);
    expect(ptiPriorGroundsRig(null)).toBe(false);
  });

  it("requires no review when the prior report was clean", () => {
    expect(ptiReviewRequired({ ...base, defects: [] })).toBe(false);
  });

  /** 396.13(b) read together with (c): a review is required only for defects
   *  that still apply, so a report whose ONLY defect was on a trailer that is
   *  gone must not gate the driver. */
  it("requires no review once the towed-unit filter has emptied the list", () => {
    const row = priorRow({ defects: [priorRow().defects[1]!] });
    const filtered = projectPtiPriorInspection(row, {
      truckId: "truck_1",
      trailerId: "trailer_9",
      todayItemKeys: TODAY_KEYS,
    });
    expect(filtered.defects).toHaveLength(0);
    expect(ptiReviewRequired(filtered)).toBe(false);
  });

  it("requires review when a defect survives the filter", () => {
    expect(ptiReviewRequired(base)).toBe(true);
  });

  it("does NOT ground the rig on an OutOfService defect the shop certified", () => {
    expect(ptiPriorGroundsRig(base)).toBe(false);
  });

  it("grounds the rig on an OPEN OutOfService defect", () => {
    const open = {
      ...base,
      defects: base.defects.map((d) =>
        d.id === "defect_coupling" ? { ...d, status: "Open" as const } : d
      ),
    };
    expect(ptiPriorGroundsRig(open)).toBe(true);
  });

  it("does NOT ground the rig on an open NON-OutOfService defect", () => {
    expect(ptiPriorGroundsRig({ ...base, defects: [base.defects[0]!] })).toBe(false);
  });
});

describe("validatePtiPriorReview — the record may not contradict itself", () => {
  const PRIOR_DEFECTS = [
    { id: "defect_tires", sectionKey: "walk_around", itemKey: "tires" },
    { id: "defect_coupling", sectionKey: "walk_around", itemKey: "coupling" },
  ];

  it("accepts Confirmed dispositions with no matching Fail today", () => {
    const result = validatePtiPriorReview(
      {
        inspectionId: "pti_prior",
        dispositions: [
          { defectId: "defect_tires", disposition: "Confirmed" },
          { defectId: "defect_coupling", disposition: "Confirmed" },
        ],
      },
      PRIOR_DEFECTS,
      [{ sectionKey: "walk_around", itemKey: "tires", result: "Pass" }],
      TODAY_KEYS
    );
    expect(result).toEqual({
      ok: true,
      dispositions: [
        { defectId: "defect_tires", disposition: "Confirmed" },
        { defectId: "defect_coupling", disposition: "Confirmed" },
      ],
    });
  });

  it("accepts StillPresent when today's grid marks the SAME item Fail", () => {
    const result = validatePtiPriorReview(
      {
        inspectionId: "pti_prior",
        dispositions: [{ defectId: "defect_tires", disposition: "StillPresent" }],
      },
      PRIOR_DEFECTS,
      [{ sectionKey: "walk_around", itemKey: "tires", result: "Fail" }],
      TODAY_KEYS
    );
    expect(result.ok).toBe(true);
  });

  /** THE POINT OF THE GATE. A driver who says a defect is still present and
   *  then passes that same item has produced a DOT record that contradicts
   *  itself; the submission is refused rather than stored. */
  it("REFUSES StillPresent whose item is not Fail today", () => {
    const result = validatePtiPriorReview(
      {
        inspectionId: "pti_prior",
        dispositions: [{ defectId: "defect_tires", disposition: "StillPresent" }],
      },
      PRIOR_DEFECTS,
      [{ sectionKey: "walk_around", itemKey: "tires", result: "Pass" }],
      TODAY_KEYS
    );
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected refusal");
    expect(result.issues[0]).toContain("walk_around:tires");
  });

  it("REFUSES a StillPresent whose item is not answered at all today", () => {
    const result = validatePtiPriorReview(
      {
        inspectionId: "pti_prior",
        dispositions: [{ defectId: "defect_coupling", disposition: "StillPresent" }],
      },
      PRIOR_DEFECTS,
      [{ sectionKey: "walk_around", itemKey: "tires", result: "Fail" }],
      TODAY_KEYS
    );
    expect(result.ok).toBe(false);
  });

  /** A defect id that is not on the report being reviewed is either a
   *  wrong-report post or another tenant's id. Neither is stored. */
  it("REFUSES a defect id that is not on the reviewed report", () => {
    const result = validatePtiPriorReview(
      {
        inspectionId: "pti_prior",
        dispositions: [{ defectId: "defect_from_another_org", disposition: "Confirmed" }],
      },
      PRIOR_DEFECTS,
      [],
      TODAY_KEYS
    );
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected refusal");
    expect(result.issues[0]).toContain("defect_from_another_org");
  });

  it("REFUSES the same defect dispositioned twice", () => {
    const result = validatePtiPriorReview(
      {
        inspectionId: "pti_prior",
        dispositions: [
          { defectId: "defect_tires", disposition: "Confirmed" },
          { defectId: "defect_tires", disposition: "Confirmed" },
        ],
      },
      PRIOR_DEFECTS,
      [],
      TODAY_KEYS
    );
    expect(result.ok).toBe(false);
  });

  /** Totality is NOT required: an older client that dispositions only some
   *  defects still submits. A missing disposition reads as unreviewed, never
   *  as cleared — only the carrier can clear one (396.11(a)(3)). */
  it("accepts a partial disposition list", () => {
    const result = validatePtiPriorReview(
      { inspectionId: "pti_prior", dispositions: [] },
      PRIOR_DEFECTS,
      [],
      TODAY_KEYS
    );
    expect(result).toEqual({ ok: true, dispositions: [] });
  });
});

describe("F2 — a prior defect that today's template no longer has", () => {
  const PRIOR_DEFECTS = [
    { id: "defect_tires", sectionKey: "walk_around", itemKey: "tires" },
  ];

  /**
   * THE BUG THIS CLOSES. A v1 report reviewed under the v2 checklist (or a
   * car-haul report under a hotshot template) names items that do not exist
   * in today's walk. Demanding a Fail on an item the driver cannot even see
   * failed his ENTIRE submission — a signed inspection refused for a
   * mismatch he had no part in and no way to resolve.
   */
  it("accepts StillPresent as an acknowledgement when the item is not on today's list", () => {
    const result = validatePtiPriorReview(
      {
        inspectionId: "pti_prior",
        dispositions: [{ defectId: "defect_tires", disposition: "StillPresent" }],
      },
      PRIOR_DEFECTS,
      [{ sectionKey: "cab_running", itemKey: "air_brakes", result: "Pass" }],
      FOREIGN_KEYS
    );
    expect(result).toEqual({
      ok: true,
      dispositions: [{ defectId: "defect_tires", disposition: "StillPresent" }],
    });
  });

  /** The other branch is UNCHANGED: when today's template DOES carry the
   *  item, a StillPresent without a Fail is still a self-contradicting
   *  record and is still refused. */
  it("still demands the Fail when the item IS on today's list", () => {
    const result = validatePtiPriorReview(
      {
        inspectionId: "pti_prior",
        dispositions: [{ defectId: "defect_tires", disposition: "StillPresent" }],
      },
      PRIOR_DEFECTS,
      [{ sectionKey: "walk_around", itemKey: "tires", result: "Pass" }],
      TODAY_KEYS
    );
    expect(result.ok).toBe(false);
  });

  it("tells the client which prior defects can be carried forward", () => {
    const onToday = projectPtiPriorInspection(priorRow(), {
      truckId: "truck_1",
      trailerId: "trailer_7",
      todayItemKeys: TODAY_KEYS,
    });
    expect(onToday.defects.map((d) => d.onTodaysChecklist)).toEqual([true, true]);

    const foreign = projectPtiPriorInspection(priorRow(), {
      truckId: "truck_1",
      trailerId: "trailer_7",
      todayItemKeys: FOREIGN_KEYS,
    });
    expect(foreign.defects.map((d) => d.onTodaysChecklist)).toEqual([false, false]);
    // The gate STILL shows the row — 396.13 requires the review either way.
    expect(foreign.defects).toHaveLength(2);
  });
});
