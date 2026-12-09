import "server-only";
import { takeAdvisoryXactLock } from "@/lib/advisory-lock";
import { logAction } from "@/lib/audit";
import { toDayStringUTC } from "@/lib/date-utils";
import { mobileCapabilitiesForRole } from "@/lib/mobile/capabilities";
import type { MobileContext } from "@/lib/mobile/context";
import {
  isPtiDefectSeverity,
  type MobilePtiDefectQueueEntry,
} from "@/lib/mobile/pti-contract";
import type { Db } from "@/lib/pti-db";

export async function listOpenPtiDefects(
  actor: MobileContext,
  tx: Db
): Promise<MobilePtiDefectQueueEntry[] | null> {
  if (!mobileCapabilitiesForRole(actor.role).includes("pti.defects.manage")) return null;
  const rows = await tx.ptiDefect.findMany({
    where: {
      orgId: actor.orgId,
      status: { in: ["Open", "DeferredSafe"] },
      inspection: { status: "Completed" },
    },
    select: {
      id: true,
      inspectionId: true,
      sectionKey: true,
      itemKey: true,
      severity: true,
      status: true,
      note: true,
      reportedAt: true,
      inspection: {
        select: {
          type: true,
          shiftDate: true,
          truckId: true,
          trailerId: true,
          truckLabelSnapshot: true,
          trailerLabelSnapshot: true,
          driver: { select: { name: true } },
        },
      },
    },
    orderBy: [{ reportedAt: "desc" }, { id: "asc" }],
    take: 200,
  });
  return rows
    .map((row): MobilePtiDefectQueueEntry => ({
      id: row.id,
      inspectionId: row.inspectionId,
      inspectionType: row.inspection.type === "PostTrip" ? "PostTrip" : "PreTrip",
      shiftDate: toDayStringUTC(row.inspection.shiftDate),
      driverName: row.inspection.driver.name,
      truckId: row.inspection.truckId,
      trailerId: row.inspection.trailerId,
      truckLabelSnapshot: row.inspection.truckLabelSnapshot,
      trailerLabelSnapshot: row.inspection.trailerLabelSnapshot,
      sectionKey: row.sectionKey,
      itemKey: row.itemKey,
      severity: isPtiDefectSeverity(row.severity) ? row.severity : "NeedsRepair",
      status: row.status === "DeferredSafe" ? "DeferredSafe" : "Open",
      note: row.note,
      reportedAt: row.reportedAt.toISOString(),
    }))
    .sort((a, b) => {
      const priority = { OutOfService: 0, NeedsRepair: 1, Minor: 2 } as const;
      return priority[a.severity] - priority[b.severity] || b.reportedAt.localeCompare(a.reportedAt);
    });
}

export type ResolvePtiDefectResult =
  | { ok: true; replayed: boolean }
  | { ok: false; reason: "forbidden" | "not_found" | "conflict" };

export async function markPtiDefectRepaired(
  actor: MobileContext,
  input: { defectId: string; resolutionNote: string },
  context: { ip?: string; userAgent?: string },
  tx: Db
): Promise<ResolvePtiDefectResult> {
  if (!mobileCapabilitiesForRole(actor.role).includes("pti.defects.manage")) {
    return { ok: false, reason: "forbidden" };
  }
  await takeAdvisoryXactLock(tx, `${actor.orgId}:pti-defect:${input.defectId}`);
  const defect = await tx.ptiDefect.findFirst({
    where: { id: input.defectId, orgId: actor.orgId, inspection: { status: "Completed" } },
    select: { id: true, status: true },
  });
  if (!defect) return { ok: false, reason: "not_found" };
  if (defect.status === "Repaired") return { ok: true, replayed: true };
  if (defect.status !== "Open" && defect.status !== "DeferredSafe") {
    return { ok: false, reason: "conflict" };
  }
  const updated = await tx.ptiDefect.updateMany({
    where: { id: defect.id, orgId: actor.orgId, status: defect.status },
    data: {
      status: "Repaired",
      resolvedAt: new Date(),
      resolvedByUserId: actor.userId,
      resolutionNote: input.resolutionNote,
    },
  });
  if (updated.count !== 1) return { ok: false, reason: "conflict" };
  await logAction(
    actor,
    {
      action: "pti.defect.repaired",
      entityType: "PtiDefect",
      entityId: defect.id,
      changes: {
        before: { status: defect.status },
        after: { status: "Repaired", resolutionNote: input.resolutionNote },
      },
      route: "PATCH /api/mobile/v1/pti/defects",
      ip: context.ip,
      userAgent: context.userAgent,
    },
    tx
  );
  return { ok: true, replayed: false };
}

/**
 * wave-d/flt-2 · THE second resolution path, kept in THIS module so PtiDefect
 * status has one home (C-40: "a second, older client reaches the same
 * transition through its own route, and the gates only ever landed on the
 * primary path"). Completing a work order repairs every defect handed to it
 * that is still open, with the same fields markPtiDefectRepaired writes.
 * Called under the work order's FOR UPDATE (maintenance/write.ts); takes no
 * advisory lock of its own — the mobile writer's per-defect advisory lock
 * orders only against itself, and a defect that the mobile side repairs
 * first simply falls out of the `status IN` predicate here (no conflict,
 * no second write). Returns the ids it repaired; the caller audits them.
 */
export async function repairDefectsOnWorkOrder(
  tx: Db,
  input: { orgId: string; workOrderId: string; resolvedByUserId: string; resolutionNote: string }
): Promise<string[]> {
  const open = await tx.ptiDefect.findMany({
    where: { orgId: input.orgId, workOrderId: input.workOrderId, status: { in: ["Open", "DeferredSafe"] } },
    select: { id: true },
  });
  if (open.length === 0) return [];
  const ids = open.map((d) => d.id);
  await tx.ptiDefect.updateMany({
    where: { orgId: input.orgId, id: { in: ids }, status: { in: ["Open", "DeferredSafe"] } },
    data: {
      status: "Repaired",
      resolvedAt: new Date(),
      resolvedByUserId: input.resolvedByUserId,
      resolutionNote: input.resolutionNote,
    },
  });
  return ids;
}
