/**
 * PTI/DVIR checklist template aggregator — the frozen v1 seed source of truth
 * (SEED TEMPLATES). pti-seed.ts inserts one of these into
 * PtiChecklistTemplate on first use per org (insert-on-first-use,
 * org-configurable later — no admin edit UI ships in this slice). ZERO
 * server imports: content lives in pti-templates-carhaul.ts /
 * pti-templates-hotshot.ts, both pure.
 */
import { CARHAUL_V1_SECTIONS, CARHAUL_V2_SECTIONS } from "./pti-templates-carhaul";
import { HOTSHOT_V1_SECTIONS, HOTSHOT_V2_SECTIONS } from "./pti-templates-hotshot";
import {
  type PtiChecklistSectionDef,
  type PtiEquipmentType,
} from "./mobile/pti-contract";

/**
 * DEPRECATED as a version number. PtiChecklistTemplate.version is a PER-ORG
 * sequence (max+1 at seed — see pti-seed.ts), never a content generation, and
 * this constant was only ever the v1 seed's starting value. Kept exported
 * because it is the documented default of the `version` column.
 */
export const PTI_TEMPLATE_VERSION = 1;

/**
 * Which generation of the FROZEN checklist content this build ships.
 *
 * This — not `version` — is the rollout key. `ensureActivePtiTemplate` seeds a
 * NEW active template when the org's newest row carries a LOWER
 * contentVersion, and deliberately leaves the older row ACTIVE for one
 * release (C-65 expand/contract): `submitPti` accepts ANY active template, so
 * an offline phone holding a v1 draft still submits while `getPtiToday` hands
 * new inspections the newest active row. Retiring v1 is the NEXT release.
 */
export const PTI_TEMPLATE_CONTENT_VERSION = 2;

export interface PtiTemplateSeed {
  equipmentType: PtiEquipmentType;
  name: string;
  /** Content generation (PTI_TEMPLATE_CONTENT_VERSION), NOT the per-org
   *  `version` sequence — pti-seed.ts computes that from max(version)+1. */
  contentVersion: number;
  sections: PtiChecklistSectionDef[];
}

const SEEDS: Record<PtiEquipmentType, PtiTemplateSeed> = {
  CarHaulTruck: {
    equipmentType: "CarHaulTruck",
    name: "Car Hauler Pre/Post-Trip",
    contentVersion: PTI_TEMPLATE_CONTENT_VERSION,
    sections: CARHAUL_V2_SECTIONS,
  },
  HotshotTruck: {
    equipmentType: "HotshotTruck",
    name: "Hotshot Pre/Post-Trip",
    contentVersion: PTI_TEMPLATE_CONTENT_VERSION,
    sections: HOTSHOT_V2_SECTIONS,
  },
};

/** The PREVIOUS generation's content, retained for the guard test that proves
 *  a v1 template still validates a v1 submission for its one-release window
 *  (pti-templates.test.ts). Never seeded by new code. */
const LEGACY_V1_SEEDS: Record<PtiEquipmentType, PtiChecklistSectionDef[]> = {
  CarHaulTruck: CARHAUL_V1_SECTIONS,
  HotshotTruck: HOTSHOT_V1_SECTIONS,
};

/** The frozen seed content this build would insert for one equipment type. */
export function ptiTemplateSeed(equipmentType: PtiEquipmentType): PtiTemplateSeed {
  return SEEDS[equipmentType];
}

/** The v1 content an org seeded before 2026-09-09 still holds. */
export function ptiLegacyTemplateSections(
  equipmentType: PtiEquipmentType
): PtiChecklistSectionDef[] {
  return LEGACY_V1_SEEDS[equipmentType];
}

/**
 * Default equipment type when the Driver record doesn't clearly imply
 * hotshot. Driver.trailerType is documented as free text ("Open"|"Enclosed"
 * tolerated, not an enum), so this is a soft heuristic, never a hard schema
 * dependency — anything that doesn't match "hotshot" falls back to the more
 * common CarHaulTruck template, per the task's explicit default.
 */
export function inferPtiEquipmentType(
  trailerType: string | null | undefined
): PtiEquipmentType {
  return trailerType && /hotshot/i.test(trailerType) ? "HotshotTruck" : "CarHaulTruck";
}

/** Total item count across a template's sections — used by tests and by the
 *  totality-check message context. */
export function ptiTemplateItemCount(sections: PtiChecklistSectionDef[]): number {
  return sections.reduce((sum, section) => sum + section.items.length, 0);
}
