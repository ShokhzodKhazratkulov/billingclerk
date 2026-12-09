import { describe, it, expect } from "vitest";
import {
  ptiPhotoFieldsSchema,
  ptiSubmitFieldsFromForm,
  ptiSubmitSchema,
  validatePtiItemsAgainstTemplate,
  type PtiItemInput,
} from "./pti-validation";
import type { PtiChecklistSectionDef } from "@/lib/mobile/pti-contract";

const SECTIONS: PtiChecklistSectionDef[] = [
  {
    key: "engine",
    label: "Engine",
    items: [
      { key: "oil_level", label: "Oil level", critical: false },
      { key: "belts", label: "Belts", critical: false },
    ],
  },
  {
    key: "brakes",
    label: "Brakes",
    items: [{ key: "chambers", label: "Brake chambers", critical: true }],
  },
];

/** All three template items, all Pass — the minimal complete-and-valid set. */
function fullAnswerSet(overrides: Partial<PtiItemInput>[] = []): PtiItemInput[] {
  const base: PtiItemInput[] = [
    { sectionKey: "engine", itemKey: "oil_level", result: "Pass" },
    { sectionKey: "engine", itemKey: "belts", result: "Pass" },
    { sectionKey: "brakes", itemKey: "chambers", result: "Pass" },
  ];
  for (const patch of overrides) {
    const idx = base.findIndex(
      (b) => b.sectionKey === patch.sectionKey && b.itemKey === patch.itemKey
    );
    if (idx >= 0) base[idx] = { ...base[idx], ...patch };
  }
  return base;
}

describe("validatePtiItemsAgainstTemplate — totality", () => {
  it("accepts a complete, valid answer set", () => {
    const result = validatePtiItemsAgainstTemplate(SECTIONS, fullAnswerSet());
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.items).toHaveLength(3);
  });

  it("rejects a missing item (400-worthy) — totality", () => {
    const incomplete = fullAnswerSet().filter((i) => i.itemKey !== "belts");
    const result = validatePtiItemsAgainstTemplate(SECTIONS, incomplete);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issues.some((issue) => issue.includes("engine:belts"))).toBe(true);
    }
  });

  it("rejects an unknown section/item key", () => {
    const withUnknown = [
      ...fullAnswerSet(),
      { sectionKey: "engine", itemKey: "made_up_item", result: "Pass" as const },
    ];
    const result = validatePtiItemsAgainstTemplate(SECTIONS, withUnknown);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issues.some((issue) => issue.includes("Unknown checklist item"))).toBe(true);
    }
  });

  it("rejects a duplicate answer for the same item", () => {
    const withDup = [...fullAnswerSet(), { sectionKey: "engine", itemKey: "oil_level", result: "Fail" as const, note: "leaking" }];
    const result = validatePtiItemsAgainstTemplate(SECTIONS, withDup);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issues.some((issue) => issue.includes("Duplicate answer"))).toBe(true);
    }
  });

  it("rejects a critical item marked Fail with no note", () => {
    const result = validatePtiItemsAgainstTemplate(
      SECTIONS,
      fullAnswerSet([{ sectionKey: "brakes", itemKey: "chambers", result: "Fail" }])
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issues.some((issue) => issue.includes("critical item"))).toBe(true);
    }
  });

  it("rejects a critical item marked Fail with a whitespace-only note", () => {
    const result = validatePtiItemsAgainstTemplate(
      SECTIONS,
      fullAnswerSet([{ sectionKey: "brakes", itemKey: "chambers", result: "Fail", note: "   " }])
    );
    expect(result.ok).toBe(false);
  });

  it("rejects a critical Fail with a note when OutOfService was not explicitly attested", () => {
    const result = validatePtiItemsAgainstTemplate(
      SECTIONS,
      fullAnswerSet([
        { sectionKey: "brakes", itemKey: "chambers", result: "Fail", note: "chamber leaking air" },
      ])
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.issues.join(" ")).toContain("OutOfService");
  });

  it("a NON-critical item marked Fail with no note is still accepted", () => {
    const result = validatePtiItemsAgainstTemplate(
      SECTIONS,
      fullAnswerSet([{ sectionKey: "engine", itemKey: "belts", result: "Fail" }])
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.items.find((item) => item.itemKey === "belts")?.severity).toBe(
        "NeedsRepair"
      );
    }
  });

  it("propagates an explicit severity for a Fail item", () => {
    const result = validatePtiItemsAgainstTemplate(
      SECTIONS,
      fullAnswerSet([
        {
          sectionKey: "brakes",
          itemKey: "chambers",
          result: "Fail",
          note: "chamber cracked",
          severity: "OutOfService",
        },
      ])
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.items.find((i) => i.itemKey === "chambers")?.severity).toBe("OutOfService");
    }
  });

  it("severity is null for a Pass/NA item even if the client sends one", () => {
    const result = validatePtiItemsAgainstTemplate(
      SECTIONS,
      fullAnswerSet([
        { sectionKey: "engine", itemKey: "oil_level", result: "NA", severity: "OutOfService" },
      ])
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.items.find((i) => i.itemKey === "oil_level")?.severity).toBeNull();
    }
  });

  it("trims a note and empty-string note is treated as no note", () => {
    const result = validatePtiItemsAgainstTemplate(
      SECTIONS,
      fullAnswerSet([{ sectionKey: "engine", itemKey: "oil_level", result: "Fail", note: "  low  " }])
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.items.find((i) => i.itemKey === "oil_level")?.note).toBe("low");
    }
  });
});

describe("ptiPhotoFieldsSchema — a whole-inspection photo (no sectionKey/itemKey) is the common case", () => {
  it("accepts formData.get()'s null for an entirely-absent sectionKey/itemKey part", () => {
    // FormData.get() returns null (not undefined) when a part was never sent
    // — this is the exact multipart shape the photo route builds when the
    // client omits sectionKey/itemKey for a whole-inspection photo.
    const result = ptiPhotoFieldsSchema.safeParse({
      inspectionId: "insp_1",
      sectionKey: null,
      itemKey: null,
      clientMutationId: undefined,
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.sectionKey).toBeUndefined();
      expect(result.data.itemKey).toBeUndefined();
    }
  });

  it("still accepts a present sectionKey/itemKey pair", () => {
    const result = ptiPhotoFieldsSchema.safeParse({
      inspectionId: "insp_1",
      sectionKey: "brakes",
      itemKey: "chambers",
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.sectionKey).toBe("brakes");
      expect(result.data.itemKey).toBe("chambers");
    }
  });
});

describe("ptiSubmitSchema / ptiSubmitFieldsFromForm — optional multipart fields absent entirely", () => {
  function submitForm(overrides: Record<string, string> = {}): FormData {
    const fd = new FormData();
    fd.set("clientMutationId", "cmid-abc12345");
    fd.set("templateId", "tmpl_1");
    fd.set("type", "PreTrip");
    fd.set("truckId", "truck_1");
    fd.set("timeZone", "America/New_York");
    fd.set("startedAt", "2026-08-05T08:00:00.000Z");
    fd.set("completedAt", "2026-08-05T08:10:00.000Z");
    fd.set(
      "items",
      JSON.stringify([{ sectionKey: "engine", itemKey: "oil_level", result: "Pass" }])
    );
    for (const [k, v] of Object.entries(overrides)) fd.set(k, v);
    return fd;
  }

  it("accepts a submission with optional trailer/trip/odometer/lat/lng/shiftDate omitted", () => {
    const parsed = ptiSubmitSchema.safeParse(ptiSubmitFieldsFromForm(submitForm()));
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.truckId).toBe("truck_1");
      expect(parsed.data.odometer).toBeNull();
      expect(parsed.data.lat).toBeNull();
      expect(parsed.data.lng).toBeNull();
      expect(parsed.data.shiftDate).toBeUndefined();
    }
  });

  it("still parses present optional fields", () => {
    const parsed = ptiSubmitSchema.safeParse(
      ptiSubmitFieldsFromForm(
        submitForm({ trailerId: "trailer_1", tripId: "trip_1", odometer: "100000", lat: "40.1", lng: "-74.2" })
      )
    );
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.trailerId).toBe("trailer_1");
      expect(parsed.data.tripId).toBe("trip_1");
      expect(parsed.data.odometer).toBe(100_000);
      expect(parsed.data.lat).toBeCloseTo(40.1);
      expect(parsed.data.lng).toBeCloseTo(-74.2);
    }
  });
});

describe("ptiSubmitSchema — the ADDITIVE priorReview / zoneTimings parts", () => {
  const base = () => ({
    clientMutationId: "cmid-abc12345",
    templateId: "tmpl_1",
    type: "PreTrip",
    truckId: "truck_1",
    trailerId: null,
    tripId: null,
    odometer: null,
    startedAt: new Date().toISOString(),
    completedAt: new Date().toISOString(),
    shiftDate: null,
    timeZone: "UTC",
    lat: null,
    lng: null,
    items: JSON.stringify([
      { sectionKey: "engine", itemKey: "oil_level", result: "Pass" },
    ]),
  });

  /** THE COMPATIBILITY CASE. An app build that predates the redesign sends
   *  neither part, and formData.get() returns `null` for both — which only
   *  `.optional()` behind a null-stripping preprocess tolerates. */
  it("parses a submission that sends NEITHER part (an older client)", () => {
    const parsed = ptiSubmitSchema.safeParse({
      ...base(),
      priorReview: null,
      zoneTimings: null,
    });
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(parsed.data.priorReview).toBeUndefined();
    expect(parsed.data.zoneTimings).toBeUndefined();
  });

  it("parses both parts from their JSON-stringified multipart form", () => {
    const parsed = ptiSubmitSchema.safeParse({
      ...base(),
      priorReview: JSON.stringify({
        inspectionId: "pti_prior",
        dispositions: [{ defectId: "defect_1", disposition: "StillPresent" }],
      }),
      zoneTimings: JSON.stringify([
        {
          zoneKey: "cab_running",
          enteredAt: "2026-09-09T12:00:00.000Z",
          clearedAt: "2026-09-09T12:00:31.000Z",
        },
      ]),
    });
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(parsed.data.priorReview).toEqual({
      inspectionId: "pti_prior",
      dispositions: [{ defectId: "defect_1", disposition: "StillPresent" }],
    });
    expect(parsed.data.zoneTimings).toHaveLength(1);
  });

  /** The client sends `sectionKey`/`itemKey` alongside each disposition so
   *  its own gate can pre-fill the carry-forward Fail. The server derives
   *  BOTH from the defect row itself (C-2 — the client's copy is never the
   *  authority), so `z.object`'s default strip is the right behaviour: the
   *  extra keys are accepted and ignored, never a 400. */
  it("tolerates the client's extra disposition keys by stripping them", () => {
    const parsed = ptiSubmitSchema.safeParse({
      ...base(),
      priorReview: JSON.stringify({
        inspectionId: "pti_prior",
        dispositions: [
          {
            defectId: "defect_1",
            disposition: "Confirmed",
            sectionKey: "walk_around",
            itemKey: "tires",
          },
        ],
      }),
      zoneTimings: null,
    });
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(parsed.data.priorReview?.dispositions[0]).toEqual({
      defectId: "defect_1",
      disposition: "Confirmed",
    });
  });

  it("refuses a disposition outside the vocabulary", () => {
    const parsed = ptiSubmitSchema.safeParse({
      ...base(),
      priorReview: JSON.stringify({
        inspectionId: "pti_prior",
        dispositions: [{ defectId: "defect_1", disposition: "Cleared" }],
      }),
      zoneTimings: null,
    });
    expect(parsed.success).toBe(false);
  });

  /** JSON.parse would THROW on a truncated body; the preprocess hands the raw
   *  string through so the request fails validation as a clean 400 instead. */
  it("refuses malformed JSON without throwing", () => {
    expect(() =>
      ptiSubmitSchema.safeParse({ ...base(), priorReview: "{not json", zoneTimings: null })
    ).not.toThrow();
    expect(
      ptiSubmitSchema.safeParse({ ...base(), priorReview: "{not json", zoneTimings: null })
        .success
    ).toBe(false);
  });

  /** F4 (wave-3 review). A zone can be ENTERED and never CLEARED — a
   *  conditional zone marked N/A, or a walk abandoned and resumed. Refusing
   *  that shape would have 400'd a legitimate submission. */
  it("accepts a zone that was entered and never cleared", () => {
    const parsed = ptiSubmitSchema.safeParse({
      ...base(),
      priorReview: null,
      zoneTimings: JSON.stringify([
        {
          zoneKey: "securement_height",
          enteredAt: "2026-09-09T12:04:00.000Z",
          clearedAt: null,
        },
      ]),
    });
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(parsed.data.zoneTimings?.[0]?.clearedAt).toBeNull();
  });

  it("refuses a zone timing whose timestamps are not timestamps", () => {
    const parsed = ptiSubmitSchema.safeParse({
      ...base(),
      priorReview: null,
      zoneTimings: JSON.stringify([
        { zoneKey: "cab_running", enteredAt: "yesterday", clearedAt: "later" },
      ]),
    });
    expect(parsed.success).toBe(false);
  });

  it("carries both parts through ptiSubmitFieldsFromForm", () => {
    const form = new FormData();
    form.set("priorReview", "{}");
    form.set("zoneTimings", "[]");
    const fields = ptiSubmitFieldsFromForm(form);
    expect(fields.priorReview).toBe("{}");
    expect(fields.zoneTimings).toBe("[]");
  });
});
