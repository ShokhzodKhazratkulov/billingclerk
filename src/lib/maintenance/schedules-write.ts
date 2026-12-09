import "server-only";
/**
 * THE writer for MaintenanceSchedule (FLT-4′). Every function takes the
 * caller's withOrg `tx` and returns `{ ok, … } | { ok: false, refusal }`.
 * C-7: the partial-unique race (two tabs adding the same service to one
 * unit) sits under a SAVEPOINT. C-2: the derived due state is never
 * written; only the baseline a human or a completed work order established.
 */
import type { MaintenanceSchedule, Prisma, WorkOrder } from "@prisma/client";
import { parseDateDayStrict } from "@/lib/date-utils";
import { isUniqueViolation } from "@/lib/prisma-errors";
import type { ScheduleCreateInput, ScheduleServiceInput, ScheduleUpdateInput } from "./schedules-validation";

export const SCHEDULE_REFUSAL_STATUS = {
  "not-found": 404,
  "truck-not-found": 404,
  "trailer-not-found": 404,
  "schedule-exists": 409,
  "inactive": 409,
} as const;
export type ScheduleRefusalCode = keyof typeof SCHEDULE_REFUSAL_STATUS;
export interface ScheduleRefusal { code: ScheduleRefusalCode; status: number; detail?: Record<string, unknown> }
type Refused = { ok: false; refusal: ScheduleRefusal };
export type ScheduleResult = { ok: true; schedule: MaintenanceSchedule; before?: Record<string, unknown> } | Refused;

function refuse(code: ScheduleRefusalCode, detail?: Record<string, unknown>): Refused {
  return { ok: false, refusal: { code, status: SCHEDULE_REFUSAL_STATUS[code], ...(detail ? { detail } : {}) } };
}
function dayToDate(value: string): Date {
  const parsed = parseDateDayStrict(value);
  if (!parsed) throw new Error(`schedule write: expected a validated YYYY-MM-DD day, got ${JSON.stringify(value)}`);
  return parsed;
}
function optionalDay(value: string | null | undefined): Date | null | undefined {
  if (value === undefined) return undefined;
  return value === null ? null : dayToDate(value);
}

export async function createSchedule(tx: Prisma.TransactionClient, orgId: string, input: ScheduleCreateInput): Promise<ScheduleResult> {
  const one = { select: { id: true } } as const;
  if (input.truckId && !(await tx.truck.findFirst({ where: { id: input.truckId, orgId, archivedAt: null }, ...one }))) return refuse("truck-not-found");
  if (input.trailerId && !(await tx.trailer.findFirst({ where: { id: input.trailerId, orgId, archivedAt: null }, ...one }))) return refuse("trailer-not-found");
  const { lastServiceOn, truckId, trailerId, ...rest } = input;
  await tx.$executeRaw`SAVEPOINT schedule_create`;
  try {
    const schedule = await tx.maintenanceSchedule.create({
      data: { ...rest, orgId, truckId: truckId ?? null, trailerId: trailerId ?? null, lastServiceOn: optionalDay(lastServiceOn) ?? null },
    });
    await tx.$executeRaw`RELEASE SAVEPOINT schedule_create`;
    return { ok: true, schedule };
  } catch (error) {
    if (isUniqueViolation(error)) {
      await tx.$executeRaw`ROLLBACK TO SAVEPOINT schedule_create`;
      return refuse("schedule-exists", { serviceKey: input.serviceKey });
    }
    throw error;
  }
}

export async function updateSchedule(tx: Prisma.TransactionClient, orgId: string, id: string, patch: ScheduleUpdateInput): Promise<ScheduleResult> {
  const current = await tx.maintenanceSchedule.findFirst({ where: { id, orgId } });
  if (!current) return refuse("not-found");
  const { lastServiceOn, ...rest } = patch;
  await tx.$executeRaw`SAVEPOINT schedule_update`;
  try {
    const schedule = await tx.maintenanceSchedule.update({
      where: { orgId_id: { orgId, id } },
      data: { ...rest, lastServiceOn: optionalDay(lastServiceOn) },
    });
    await tx.$executeRaw`RELEASE SAVEPOINT schedule_update`;
    const before = Object.fromEntries(Object.keys(patch).map((k) => [k, (current as Record<string, unknown>)[k]]));
    return { ok: true, schedule, before };
  } catch (error) {
    if (isUniqueViolation(error)) {
      await tx.$executeRaw`ROLLBACK TO SAVEPOINT schedule_update`;
      return refuse("schedule-exists", { serviceKey: patch.serviceKey ?? current.serviceKey });
    }
    throw error;
  }
}

/** "Mark serviced" by hand: the new baseline, no work order behind it. */
export async function markScheduleServiced(tx: Prisma.TransactionClient, orgId: string, id: string, input: ScheduleServiceInput): Promise<ScheduleResult> {
  const current = await tx.maintenanceSchedule.findFirst({ where: { id, orgId } });
  if (!current) return refuse("not-found");
  if (!current.active) return refuse("inactive");
  const schedule = await tx.maintenanceSchedule.update({
    where: { orgId_id: { orgId, id } },
    data: {
      lastServiceOn: dayToDate(input.servicedOn),
      lastServiceOdometer: input.odometer === undefined ? current.lastServiceOdometer : input.odometer,
      lastWorkOrderId: null,
    },
  });
  return { ok: true, schedule, before: { lastServiceOn: current.lastServiceOn, lastServiceOdometer: current.lastServiceOdometer, lastWorkOrderId: current.lastWorkOrderId } };
}

/** Called by the work-order writer on `complete` (same transaction, after the
 *  order row update): every ACTIVE schedule of the order's unit whose service
 *  one of the order's lines names gets the order's completion as its new
 *  baseline. Returns the advanced schedule ids for the audit row. */
export async function advanceSchedulesForWorkOrder(
  tx: Prisma.TransactionClient,
  orgId: string,
  order: Pick<WorkOrder, "id" | "truckId" | "trailerId" | "completedOn" | "odometerAtClose" | "odometerAtOpen">
): Promise<string[]> {
  if (!order.completedOn) return [];
  const lines = await tx.workOrderLine.findMany({ where: { orgId, workOrderId: order.id }, select: { serviceKey: true } });
  const keys = [...new Set(lines.map((l) => l.serviceKey).filter((k): k is string => Boolean(k)))];
  if (keys.length === 0) return [];
  const unitWhere = order.truckId ? { truckId: order.truckId } : { trailerId: order.trailerId ?? "" };
  const matches = await tx.maintenanceSchedule.findMany({ where: { orgId, active: true, serviceKey: { in: keys }, ...unitWhere }, select: { id: true } });
  if (matches.length === 0) return [];
  const ids = matches.map((m) => m.id);
  const odometer = order.odometerAtClose ?? order.odometerAtOpen;
  await tx.maintenanceSchedule.updateMany({
    where: { orgId, id: { in: ids } },
    data: { lastServiceOn: order.completedOn, ...(odometer !== null ? { lastServiceOdometer: odometer } : {}), lastWorkOrderId: order.id },
  });
  return ids;
}
