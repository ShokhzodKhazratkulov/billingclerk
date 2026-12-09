import "server-only";
/**
 * THE single writer for WorkOrder / WorkOrderLine (FLT-2′; enforced by the
 * NO_DIRECT_WORK_ORDER_WRITE lint selector in eslint.config.mjs). Every
 * function takes the caller's withOrg `tx` (never opens its own
 * transaction) and an `orgId`, and returns `{ ok: true, … } | { ok: false,
 * refusal }`; routes map `refusal.status`.
 *
 * LOCK ORDER (C-57) — coarsest first, no conditional acquisition: the
 * WorkOrder row (`SELECT … FOR UPDATE`, the ONLY FOR UPDATE in this module)
 * -> WorkOrderLine rows -> the total UPDATE on the already-locked order ->
 * PtiDefect rows (plain guarded updateMany; the mobile defect writer takes
 * a per-defect advisory lock and never a WorkOrder lock, so no cycle).
 * Truck/Trailer are RESOLVED by plain findFirst (MVCC read; the composite
 * FK is the backstop and a unit deleted mid-flight surfaces as 23503 -> the
 * route's 409 subject-gone).
 *
 * C-2: `totalCents` is written ONLY from deriveWorkOrderTotal (recomputeTotal,
 * the one call site); `status` moves ONLY through transitionWorkOrder's
 * table (vocabulary.ts). C-5: overflow is refused BEFORE the write with a
 * typed 422 (wouldOverflow). F10: the ONE place a "YYYY-MM-DD" becomes a
 * Date is dayToDate below.
 */
import type { Prisma, WorkOrder, WorkOrderLine } from "@prisma/client";
import { parseDateDayStrict, startOfDayUTC } from "@/lib/date-utils";
import { repairDefectsOnWorkOrder } from "@/lib/pti-defects";
import { allocateSequenceNumber } from "@/lib/sequence-numbering";
import { advanceSchedulesForWorkOrder } from "./schedules-write";
import { deriveWorkOrderTotal, lineCents, wouldOverflow } from "./derive";
import { MAX_LINES_PER_ORDER } from "./validation";
import type {
  WorkOrderCreateInput, WorkOrderLineCreateInput, WorkOrderLineUpdateInput, WorkOrderStatusInput, WorkOrderUpdateInput,
} from "./validation";
import { formatWorkOrderNumber, nextWorkOrderStatus, workOrderMutable, type WorkOrderStatus } from "./vocabulary";

export const WORK_ORDER_REFUSAL_STATUS = {
  "not-found": 404,
  "line-not-found": 404,
  "truck-not-found": 404,
  "trailer-not-found": 404,
  "defect-not-found": 404,
  "defect-wrong-unit": 422,
  "defect-not-open": 409,
  "defect-on-other-order": 409,
  "frozen": 409,
  "illegal-transition": 409,
  "total-overflow": 422,
  "line-limit-reached": 422,
} as const;
export type WorkOrderRefusalCode = keyof typeof WORK_ORDER_REFUSAL_STATUS;
export interface WorkOrderRefusal { code: WorkOrderRefusalCode; status: number; detail?: Record<string, unknown> }
type Refused = { ok: false; refusal: WorkOrderRefusal };
export type OrderResult = { ok: true; order: WorkOrder } | Refused;
export type TransitionResult = { ok: true; order: WorkOrder; before: WorkOrderStatus; repairedDefectIds: string[]; advancedScheduleIds: string[] } | Refused;
export type LineResult = { ok: true; line: WorkOrderLine; before: WorkOrderLine | null; order: WorkOrder } | Refused;
export type RemoveLineResult = { ok: true; removed: WorkOrderLine; order: WorkOrder } | Refused;
export type DefectLinkResult = { ok: true; order: WorkOrder; defectId: string } | Refused;

export interface WorkOrderActor { userId: string; email: string }

function refuse(code: WorkOrderRefusalCode, detail?: Record<string, unknown>): Refused {
  return { ok: false, refusal: { code, status: WORK_ORDER_REFUSAL_STATUS[code], ...(detail ? { detail } : {}) } };
}

function dayToDate(value: string): Date {
  const parsed = parseDateDayStrict(value);
  if (!parsed) throw new Error(`work order write: expected a validated YYYY-MM-DD day, got ${JSON.stringify(value)}`);
  return parsed;
}

/** Lock order step 1 — the ONLY FOR UPDATE in this module. */
async function lockOrder(tx: Prisma.TransactionClient, orgId: string, id: string): Promise<WorkOrder | null> {
  const rows = await tx.$queryRaw<WorkOrder[]>`
    SELECT * FROM "WorkOrder" WHERE "orgId" = ${orgId} AND "id" = ${id} FOR UPDATE
  `;
  return rows[0] ?? null;
}

async function resolveUnit(
  tx: Prisma.TransactionClient,
  orgId: string,
  ids: { truckId?: string | null; trailerId?: string | null }
): Promise<Refused | null> {
  const one = { select: { id: true } } as const;
  // Liveness: `archivedAt: null` (fleet/route.ts — the ONLY liveness signal).
  if (ids.truckId && !(await tx.truck.findFirst({ where: { id: ids.truckId, orgId, archivedAt: null }, ...one }))) {
    return refuse("truck-not-found");
  }
  if (ids.trailerId && !(await tx.trailer.findFirst({ where: { id: ids.trailerId, orgId, archivedAt: null }, ...one }))) {
    return refuse("trailer-not-found");
  }
  return null;
}

/** Lock order step 3 — the ONE call site of deriveWorkOrderTotal (C-17).
 *  Lines are bounded (MAX_LINES_PER_ORDER), so the rows are read and summed
 *  in code: per-line half-up rounding is not a SQL aggregate. */
async function recomputeTotal(tx: Prisma.TransactionClient, orgId: string, id: string): Promise<WorkOrder> {
  const lines = await tx.workOrderLine.findMany({
    where: { orgId, workOrderId: id },
    select: { quantityHundredths: true, unitCents: true },
  });
  const totalCents = deriveWorkOrderTotal(lines);
  return tx.workOrder.update({ where: { orgId_id: { orgId, id } }, data: { totalCents, version: { increment: 1 } } });
}

/** A defect may be handed to an order only if it is open, filed against the
 *  SAME unit, and not already on another order (C-2 — the picker mirrors
 *  this, the writer enforces it). */
async function checkDefect(
  tx: Prisma.TransactionClient,
  orgId: string,
  order: Pick<WorkOrder, "id" | "truckId" | "trailerId">,
  defectId: string
): Promise<Refused | null> {
  const defect = await tx.ptiDefect.findFirst({
    where: { id: defectId, orgId },
    select: { status: true, workOrderId: true, inspection: { select: { truckId: true, trailerId: true } }, workOrder: { select: { number: true } } },
  });
  if (!defect) return refuse("defect-not-found");
  const sameUnit = order.truckId
    ? defect.inspection.truckId === order.truckId
    : defect.inspection.trailerId === order.trailerId;
  if (!sameUnit) return refuse("defect-wrong-unit");
  if (defect.workOrderId && defect.workOrderId !== order.id) {
    return refuse("defect-on-other-order", { number: defect.workOrder?.number ?? null });
  }
  if (defect.status !== "Open" && defect.status !== "DeferredSafe") return refuse("defect-not-open");
  return null;
}

export async function createWorkOrder(
  tx: Prisma.TransactionClient,
  orgId: string,
  actor: WorkOrderActor,
  input: WorkOrderCreateInput
): Promise<OrderResult> {
  const missing = await resolveUnit(tx, orgId, input);
  if (missing) return missing;
  const { openedOn, lines = [], defectIds = [], truckId, trailerId, ...header } = input;
  const totalCents = deriveWorkOrderTotal(lines);
  const number = formatWorkOrderNumber(await allocateSequenceNumber(tx, `workorder_seq:${orgId}`));
  const order = await tx.workOrder.create({
    data: {
      ...header,
      orgId,
      number,
      truckId: truckId ?? null,
      trailerId: trailerId ?? null,
      openedOn: dayToDate(openedOn),
      status: "Open",
      totalCents,
      createdByEmail: actor.email,
    },
  });
  // Lines are created in a second statement rather than nested: the line's
  // composite relation shares `orgId` with the order, and Prisma's nested
  // "WithoutWorkOrder" input refuses the shared column (measured: "Unknown
  // argument `orgId`"). Same transaction, same lock scope.
  if (lines.length > 0) {
    await tx.workOrderLine.createMany({
      data: lines.map((line, i) => ({ ...line, orgId, workOrderId: order.id, sortOrder: i })),
    });
  }
  for (const defectId of defectIds) {
    const bad = await checkDefect(tx, orgId, order, defectId);
    if (bad) return bad;
    await tx.ptiDefect.updateMany({ where: { orgId, id: defectId, workOrderId: null }, data: { workOrderId: order.id } });
  }
  return { ok: true, order };
}

export async function updateWorkOrderHeader(
  tx: Prisma.TransactionClient,
  orgId: string,
  id: string,
  patch: WorkOrderUpdateInput
): Promise<OrderResult> {
  const row = await lockOrder(tx, orgId, id);
  if (!row) return refuse("not-found");
  if (!workOrderMutable(row.status as WorkOrderStatus)) return refuse("frozen", { status: row.status });
  const { openedOn, ...rest } = patch;
  const order = await tx.workOrder.update({
    where: { orgId_id: { orgId, id } },
    data: { ...rest, openedOn: openedOn === undefined ? undefined : dayToDate(openedOn), version: { increment: 1 } },
  });
  return { ok: true, order };
}

export async function addLine(
  tx: Prisma.TransactionClient,
  orgId: string,
  id: string,
  input: WorkOrderLineCreateInput
): Promise<LineResult> {
  const row = await lockOrder(tx, orgId, id);
  if (!row) return refuse("not-found");
  if (!workOrderMutable(row.status as WorkOrderStatus)) return refuse("frozen", { status: row.status });
  const count = await tx.workOrderLine.count({ where: { orgId, workOrderId: id } });
  if (count >= MAX_LINES_PER_ORDER) return refuse("line-limit-reached");
  if (wouldOverflow(row.totalCents, 0, lineCents(input))) return refuse("total-overflow");
  const line = await tx.workOrderLine.create({ data: { ...input, orgId, workOrderId: id, sortOrder: count } });
  const order = await recomputeTotal(tx, orgId, id);
  return { ok: true, line, before: null, order };
}

export async function updateLine(
  tx: Prisma.TransactionClient,
  orgId: string,
  id: string,
  lineId: string,
  patch: WorkOrderLineUpdateInput
): Promise<LineResult> {
  const row = await lockOrder(tx, orgId, id);
  if (!row) return refuse("not-found");
  if (!workOrderMutable(row.status as WorkOrderStatus)) return refuse("frozen", { status: row.status });
  const before = await tx.workOrderLine.findFirst({ where: { id: lineId, orgId, workOrderId: id } });
  if (!before) return refuse("line-not-found");
  const next = { quantityHundredths: patch.quantityHundredths ?? before.quantityHundredths, unitCents: patch.unitCents ?? before.unitCents };
  if (wouldOverflow(row.totalCents, lineCents(before), lineCents(next))) return refuse("total-overflow");
  const line = await tx.workOrderLine.update({ where: { orgId_id: { orgId, id: lineId } }, data: patch });
  const order = await recomputeTotal(tx, orgId, id);
  return { ok: true, line, before, order };
}

export async function removeLine(
  tx: Prisma.TransactionClient,
  orgId: string,
  id: string,
  lineId: string
): Promise<RemoveLineResult> {
  const row = await lockOrder(tx, orgId, id);
  if (!row) return refuse("not-found");
  if (!workOrderMutable(row.status as WorkOrderStatus)) return refuse("frozen", { status: row.status });
  const removed = await tx.workOrderLine.findFirst({ where: { id: lineId, orgId, workOrderId: id } });
  if (!removed) return refuse("line-not-found");
  await tx.workOrderLine.delete({ where: { orgId_id: { orgId, id: lineId } } });
  const order = await recomputeTotal(tx, orgId, id);
  return { ok: true, removed, order };
}

/** The ONE status writer. `complete` stamps completedOn (the given day or
 *  today, UTC day-grain), records the closing readings, and repairs every
 *  open defect handed to the order (pti-defects.ts, the defect module's own
 *  writer). `reopen` (admin) clears the stamp and keeps the readings.
 *  `void` is the tombstone: the number is never reused. */
export async function transitionWorkOrder(
  tx: Prisma.TransactionClient,
  orgId: string,
  actor: WorkOrderActor,
  id: string,
  input: WorkOrderStatusInput
): Promise<TransitionResult> {
  const row = await lockOrder(tx, orgId, id);
  if (!row) return refuse("not-found");
  const before = row.status as WorkOrderStatus;
  const to = nextWorkOrderStatus(before, input.action);
  if (!to) return refuse("illegal-transition", { status: before, action: input.action });
  const data: Prisma.WorkOrderUpdateInput = { status: to, version: { increment: 1 } };
  let repairedDefectIds: string[] = [];
  if (input.action === "complete") {
    data.completedOn = input.completedOn ? dayToDate(input.completedOn) : startOfDayUTC(new Date());
    if (input.odometerAtClose !== undefined) data.odometerAtClose = input.odometerAtClose;
    if (input.engineHoursAtClose !== undefined) data.engineHoursAtClose = input.engineHoursAtClose;
    repairedDefectIds = await repairDefectsOnWorkOrder(tx, {
      orgId, workOrderId: id, resolvedByUserId: actor.userId, resolutionNote: `Repaired on work order ${row.number}`,
    });
  } else if (input.action === "reopen") {
    data.completedOn = null;
  } else if (input.action === "void") {
    data.voidedAt = new Date();
    data.voidReason = input.voidReason ?? null;
  }
  const order = await tx.workOrder.update({ where: { orgId_id: { orgId, id } }, data });
  // FLT-4′: a completed order whose lines name a catalog service is that
  // service's new baseline on every active schedule of the unit.
  const advancedScheduleIds = input.action === "complete" ? await advanceSchedulesForWorkOrder(tx, orgId, order) : [];
  return { ok: true, order, before, repairedDefectIds, advancedScheduleIds };
}

export async function linkDefect(
  tx: Prisma.TransactionClient,
  orgId: string,
  id: string,
  defectId: string
): Promise<DefectLinkResult> {
  const row = await lockOrder(tx, orgId, id);
  if (!row) return refuse("not-found");
  if (!workOrderMutable(row.status as WorkOrderStatus)) return refuse("frozen", { status: row.status });
  const bad = await checkDefect(tx, orgId, row, defectId);
  if (bad) return bad;
  await tx.ptiDefect.updateMany({ where: { orgId, id: defectId }, data: { workOrderId: id } });
  return { ok: true, order: row, defectId };
}

export async function unlinkDefect(
  tx: Prisma.TransactionClient,
  orgId: string,
  id: string,
  defectId: string
): Promise<DefectLinkResult> {
  const row = await lockOrder(tx, orgId, id);
  if (!row) return refuse("not-found");
  if (!workOrderMutable(row.status as WorkOrderStatus)) return refuse("frozen", { status: row.status });
  const updated = await tx.ptiDefect.updateMany({ where: { orgId, id: defectId, workOrderId: id }, data: { workOrderId: null } });
  if (updated.count !== 1) return refuse("defect-not-found");
  return { ok: true, order: row, defectId };
}
