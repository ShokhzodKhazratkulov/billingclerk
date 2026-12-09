/**
 * DB row → wire-contract projection for PTI reads. Defensive `as*` coercions
 * mirror expense-server.ts's asCategory/asStatus pattern: the app only ever
 * WRITES a value from the contract's enum, but a projection that trusts the
 * column's declared type without re-checking is one migration away from a
 * silent type lie if a future write path skips validation.
 */
import "server-only";
import { toDayStringUTC } from "@/lib/date-utils";
import { isPtiFlaggedQuick } from "@/lib/pti-day";
import {
  isPtiDefectSeverity,
  isPtiEquipmentType,
  type MobilePtiDefect,
  type MobilePtiInspection,
  type MobilePtiTemplate,
  type PtiDefectStatus,
  type PtiItemResultValue,
  type PtiStatus,
  type PtiType,
} from "@/lib/mobile/pti-contract";

function asPtiType(value: string): PtiType {
  return value === "PostTrip" ? "PostTrip" : "PreTrip";
}

function asPtiStatus(value: string): PtiStatus {
  return value === "Voided" ? "Voided" : "Completed";
}

function asPtiResult(value: string): PtiItemResultValue {
  if (value === "Fail") return "Fail";
  if (value === "NA") return "NA";
  return "Pass";
}

function asPtiDefectStatus(value: string): PtiDefectStatus {
  if (value === "Repaired") return "Repaired";
  if (value === "DeferredSafe") return "DeferredSafe";
  return "Open";
}

export const PTI_INSPECTION_DETAIL_SELECT = {
  id: true,
  type: true,
  truckId: true,
  trailerId: true,
  tripId: true,
  truckLabelSnapshot: true,
  trailerLabelSnapshot: true,
  equipmentLabel: true,
  shiftDate: true,
  odometer: true,
  startedAt: true,
  completedAt: true,
  durationSec: true,
  hasDefects: true,
  safeToOperate: true,
  status: true,
  // orderBy on BOTH nested relations: without it Postgres returns plan-order
  // rows — insert order on create, potentially index order on replay — so the
  // "byte-stable replay" contract silently broke on array ordering (review
  // #328 F3). Deterministic order also stabilizes the client's grid.
  // (Built via a helper OUTSIDE the `as const` cone below: Prisma's orderBy
  // input type requires a MUTABLE array, and `as const` would freeze it.)
  items: {
    select: { sectionKey: true, itemKey: true, result: true, note: true },
    orderBy: ptiGridOrder(),
  },
  defects: {
    select: { id: true, sectionKey: true, itemKey: true, severity: true, status: true, note: true },
    orderBy: ptiGridOrder(),
  },
} as const;

function ptiGridOrder(): { sectionKey?: "asc"; itemKey?: "asc" }[] {
  return [{ sectionKey: "asc" }, { itemKey: "asc" }];
}

export interface PtiInspectionDetailRow {
  id: string;
  type: string;
  truckId: string | null;
  trailerId: string | null;
  tripId: string | null;
  truckLabelSnapshot: string | null;
  trailerLabelSnapshot: string | null;
  equipmentLabel: string | null;
  shiftDate: Date;
  odometer: number | null;
  startedAt: Date;
  completedAt: Date;
  durationSec: number;
  hasDefects: boolean;
  safeToOperate: boolean;
  status: string;
  items: { sectionKey: string; itemKey: string; result: string; note: string | null }[];
  defects: {
    id: string;
    sectionKey: string;
    itemKey: string;
    severity: string;
    status: string;
    note: string | null;
  }[];
}

export function projectPtiInspectionDetail(row: PtiInspectionDetailRow): MobilePtiInspection {
  const defects: MobilePtiDefect[] = row.defects.map((defect) => ({
    id: defect.id,
    sectionKey: defect.sectionKey,
    itemKey: defect.itemKey,
    severity: isPtiDefectSeverity(defect.severity) ? defect.severity : "Minor",
    status: asPtiDefectStatus(defect.status),
    note: defect.note,
  }));

  return {
    id: row.id,
    type: asPtiType(row.type),
    truckId: row.truckId,
    trailerId: row.trailerId,
    tripId: row.tripId,
    truckLabelSnapshot: row.truckLabelSnapshot,
    trailerLabelSnapshot: row.trailerLabelSnapshot,
    equipmentLabel: row.equipmentLabel,
    shiftDate: toDayStringUTC(row.shiftDate),
    odometer: row.odometer,
    startedAt: row.startedAt.toISOString(),
    completedAt: row.completedAt.toISOString(),
    durationSec: row.durationSec,
    flaggedQuick: isPtiFlaggedQuick(row.durationSec),
    hasDefects: row.hasDefects,
    safeToOperate: row.safeToOperate,
    status: asPtiStatus(row.status),
    items: row.items.map((item) => ({
      sectionKey: item.sectionKey,
      itemKey: item.itemKey,
      result: asPtiResult(item.result),
      note: item.note,
    })),
    defects,
  };
}

export const PTI_TEMPLATE_SELECT = {
  id: true,
  equipmentType: true,
  name: true,
  version: true,
  contentVersion: true,
  sections: true,
} as const;

export interface PtiTemplateRow {
  id: string;
  equipmentType: string;
  name: string;
  version: number;
  /** Optional on the ROW type, not on the wire: a fixture or an older select
   *  that predates the column still projects, defaulting to generation 1 —
   *  which is what such a row actually holds. */
  contentVersion?: number | null;
  sections: unknown;
}

export function projectPtiTemplate(row: PtiTemplateRow): MobilePtiTemplate {
  return {
    id: row.id,
    equipmentType: isPtiEquipmentType(row.equipmentType) ? row.equipmentType : "CarHaulTruck",
    name: row.name,
    version: row.version,
    contentVersion: row.contentVersion ?? 1,
    // Sections are validated at WRITE time (pti-seed.ts writes only frozen
    // pti-templates.ts content); this is a structural cast, not re-validation.
    sections: row.sections as MobilePtiTemplate["sections"],
  };
}
