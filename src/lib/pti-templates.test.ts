import { describe, it, expect } from "vitest";
import {
  PTI_TEMPLATE_CONTENT_VERSION,
  inferPtiEquipmentType,
  ptiLegacyTemplateSections,
  ptiTemplateItemCount,
  ptiTemplateSeed,
} from "./pti-templates";
import { CARHAUL_V1_SECTIONS, CARHAUL_V2_SECTIONS } from "./pti-templates-carhaul";
import { HOTSHOT_V1_SECTIONS, HOTSHOT_V2_SECTIONS } from "./pti-templates-hotshot";
import { validatePtiItemsAgainstTemplate } from "./pti-validation";
import type { PtiChecklistSectionDef } from "@/lib/mobile/pti-contract";

describe("inferPtiEquipmentType — default CarHaulTruck when trailerType doesn't clearly imply hotshot", () => {
  it("defaults to CarHaulTruck for null/undefined", () => {
    expect(inferPtiEquipmentType(null)).toBe("CarHaulTruck");
    expect(inferPtiEquipmentType(undefined)).toBe("CarHaulTruck");
  });

  it("defaults to CarHaulTruck for the documented Open/Enclosed values", () => {
    expect(inferPtiEquipmentType("Open")).toBe("CarHaulTruck");
    expect(inferPtiEquipmentType("Enclosed")).toBe("CarHaulTruck");
  });

  it("infers HotshotTruck from a free-text value containing 'hotshot' (case-insensitive)", () => {
    expect(inferPtiEquipmentType("Hotshot")).toBe("HotshotTruck");
    expect(inferPtiEquipmentType("hotshot gooseneck")).toBe("HotshotTruck");
    expect(inferPtiEquipmentType("HOTSHOT")).toBe("HotshotTruck");
  });
});

describe("ptiTemplateSeed / ptiTemplateItemCount — every template item is well-formed", () => {
  it("CarHaulTruck v1 has every item key non-empty and unique within its section", () => {
    for (const section of CARHAUL_V1_SECTIONS) {
      const keys = section.items.map((i) => i.key);
      expect(new Set(keys).size).toBe(keys.length);
      for (const key of keys) expect(key.length).toBeGreaterThan(0);
    }
    expect(ptiTemplateItemCount(CARHAUL_V1_SECTIONS)).toBeGreaterThan(0);
  });

  it("HotshotTruck v1 has every item key non-empty and unique within its section", () => {
    for (const section of HOTSHOT_V1_SECTIONS) {
      const keys = section.items.map((i) => i.key);
      expect(new Set(keys).size).toBe(keys.length);
      for (const key of keys) expect(key.length).toBeGreaterThan(0);
    }
    expect(ptiTemplateItemCount(HOTSHOT_V1_SECTIONS)).toBeGreaterThan(0);
  });

  it("section keys are unique within each template", () => {
    for (const sections of [CARHAUL_V1_SECTIONS, HOTSHOT_V1_SECTIONS]) {
      const sectionKeys = sections.map((s) => s.key);
      expect(new Set(sectionKeys).size).toBe(sectionKeys.length);
    }
  });

  it("ptiTemplateSeed ships the CURRENT generation per equipment type", () => {
    expect(ptiTemplateSeed("CarHaulTruck").sections).toBe(CARHAUL_V2_SECTIONS);
    expect(ptiTemplateSeed("HotshotTruck").sections).toBe(HOTSHOT_V2_SECTIONS);
    expect(ptiTemplateSeed("CarHaulTruck").contentVersion).toBe(PTI_TEMPLATE_CONTENT_VERSION);
    expect(ptiTemplateSeed("HotshotTruck").contentVersion).toBe(PTI_TEMPLATE_CONTENT_VERSION);
  });

  it("the previous generation is still reachable for the orgs that hold it", () => {
    expect(ptiLegacyTemplateSections("CarHaulTruck")).toBe(CARHAUL_V1_SECTIONS);
    expect(ptiLegacyTemplateSections("HotshotTruck")).toBe(HOTSHOT_V1_SECTIONS);
  });
});

/** A whole-template submission with every item answered Pass, except that a
 *  critical item Fails — which is the ONE combination the server has extra
 *  rules for (note + OutOfService severity required). */
function submissionFor(sections: PtiChecklistSectionDef[], failCritical: boolean) {
  return sections.flatMap((section) =>
    section.items.map((item) => {
      const fail = failCritical && item.critical;
      return {
        sectionKey: section.key,
        itemKey: item.key,
        result: fail ? ("Fail" as const) : ("Pass" as const),
        note: fail ? "found on the walk" : null,
        severity: fail ? ("OutOfService" as const) : null,
      };
    })
  );
}

/**
 * THE ROLLOUT GUARD (C-65 expand/contract window).
 *
 * v2 is seeded ACTIVE while v1 stays active for one release, and submitPti
 * accepts ANY active template — so a phone that went offline holding a v1
 * draft must still submit it, and a phone on v2 must submit v2. If either
 * generation stopped validating its own submissions, one of those two
 * populations would be bricked for the length of the window.
 */
describe("both template generations validate their own submissions", () => {
  const GENERATIONS: [string, PtiChecklistSectionDef[]][] = [
    ["carhaul v1", CARHAUL_V1_SECTIONS],
    ["carhaul v2", CARHAUL_V2_SECTIONS],
    ["hotshot v1", HOTSHOT_V1_SECTIONS],
    ["hotshot v2", HOTSHOT_V2_SECTIONS],
  ];

  for (const [name, sections] of GENERATIONS) {
    it(`${name} — an all-Pass submission validates`, () => {
      const result = validatePtiItemsAgainstTemplate(sections, submissionFor(sections, false));
      expect(result.ok).toBe(true);
    });

    it(`${name} — a critical Fail with note + OutOfService validates`, () => {
      const result = validatePtiItemsAgainstTemplate(sections, submissionFor(sections, true));
      expect(result.ok).toBe(true);
    });

    it(`${name} — the OTHER generation's answers are refused`, () => {
      const other = sections === CARHAUL_V1_SECTIONS ? CARHAUL_V2_SECTIONS : CARHAUL_V1_SECTIONS;
      const result = validatePtiItemsAgainstTemplate(sections, submissionFor(other, false));
      expect(result.ok).toBe(false);
    });
  }
});

describe("CARHAUL_V2_SECTIONS / HOTSHOT_V2_SECTIONS — the spec's shape", () => {
  const V2 = [CARHAUL_V2_SECTIONS, HOTSHOT_V2_SECTIONS];

  it("is 5 zones of 19 items, in walk order", () => {
    for (const sections of V2) {
      expect(sections).toHaveLength(5);
      expect(ptiTemplateItemCount(sections)).toBe(19);
      expect(sections.map((s) => s.walkOrder)).toEqual([1, 2, 3, 4, 5]);
    }
  });

  it("marks exactly 10 items critical — lights and tires deliberately not", () => {
    for (const sections of V2) {
      const critical = sections.flatMap((s) => s.items.filter((i) => i.critical));
      expect(critical).toHaveLength(10);
      const criticalKeys = new Set(critical.map((i) => i.key));
      expect(criticalKeys.has("lights_reflectors")).toBe(false);
      expect(criticalKeys.has("tires")).toBe(false);
    }
  });

  it("gives every item one line of help, and no zone more than 9 items", () => {
    for (const sections of V2) {
      for (const section of sections) {
        expect(section.items.length).toBeLessThanOrEqual(9);
        for (const item of section.items) {
          expect(item.help?.length ?? 0).toBeGreaterThan(0);
        }
      }
    }
  });

  it("keeps item keys unique across the WHOLE template, not only per zone", () => {
    for (const sections of V2) {
      const keys = sections.flatMap((s) => s.items.map((i) => i.key));
      expect(new Set(keys).size).toBe(keys.length);
    }
  });

  it("scopes the securement zone to a loaded rig and the coupling to a trailer", () => {
    for (const sections of V2) {
      const zoneE = sections.find((s) => s.key === "securement_height");
      expect(zoneE?.items.every((i) => i.conditional === "loaded")).toBe(true);
      const coupling = sections
        .flatMap((s) => s.items)
        .find((i) => i.key === "coupling");
      expect(coupling?.conditional).toBe("trailer");
    }
  });
});
