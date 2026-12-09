import "server-only";
/**
 * Readers for preventive maintenance (FLT-4′): the org's latest odometer
 * reading per unit (work-order close, DVIR, fuel receipt, typed — newest wins), every
 * schedule with its DERIVED status, and the per-unit attention fold the
 * /fleet strip and list read. All inside the caller's withOrg tx; explicit
 * orgId predicates (RLS is the floor).
 */
import type { Prisma } from "@prisma/client";
import { toDayStringUTC } from "@/lib/date-utils";
import type { FleetUnitKind } from "@/lib/fleet/validation";
import { deriveScheduleStatus, needsAttention, pickLatestReading, type OdometerReading, type ScheduleStatus } from "./schedules-derive";
import type { ScheduleListQuery } from "./schedules-validation";

export const unitKey = (kind: FleetUnitKind, id: string) => `${kind}:${id}`;

/** One pass over the three odometer sources for the whole org. */
export async function latestOdometerReadings(tx: Prisma.TransactionClient, orgId: string): Promise<Map<string, OdometerReading>> {
  const candidates = new Map<string, OdometerReading[]>();
  const push = (key: string, r: OdometerReading) => candidates.set(key, [...(candidates.get(key) ?? []), r]);
  const [orders, inspections, trucks, fuel] = await Promise.all([
    tx.workOrder.findMany({
      where: { orgId, status: "Completed", OR: [
        // prisma-not-ok: a closed order with no reading typed contributes nothing; excluding NULL is the point.
        { odometerAtClose: { not: null } },
        // prisma-not-ok: same — the open reading is the fallback only when it exists.
        { odometerAtOpen: { not: null } },
      ] },
      select: { truckId: true, trailerId: true, completedOn: true, odometerAtClose: true, odometerAtOpen: true },
    }),
    tx.ptiInspection.findMany({
      // prisma-not-ok: a DVIR with no odometer typed cannot be a reading.
      where: { orgId, status: "Completed", odometer: { not: null } },
      select: { truckId: true, shiftDate: true, odometer: true },
    }),
    tx.truck.findMany({
      // prisma-not-ok: a truck with no typed odometer has no reading to offer.
      where: { orgId, odometer: { not: null } },
      select: { id: true, odometer: true, updatedAt: true },
    }),
    tx.fuelTransaction.findMany({
      // prisma-not-ok: a receipt without an odometer typed is not a reading.
      where: { orgId, voidedAt: null, odometer: { not: null } },
      select: { truckId: true, odometer: true, purchasedOn: true },
    }),
  ]);
  for (const f of fuel) {
    if (f.odometer === null) continue;
    push(unitKey("truck", f.truckId), { miles: f.odometer, asOf: toDayStringUTC(f.purchasedOn), source: "fuel" });
  }
  for (const o of orders) {
    const miles = o.odometerAtClose ?? o.odometerAtOpen;
    if (miles === null || !o.completedOn) continue;
    const key = o.truckId ? unitKey("truck", o.truckId) : o.trailerId ? unitKey("trailer", o.trailerId) : null;
    if (key) push(key, { miles, asOf: toDayStringUTC(o.completedOn), source: "work-order" });
  }
  for (const i of inspections) {
    if (i.odometer === null || !i.truckId) continue;
    push(unitKey("truck", i.truckId), { miles: i.odometer, asOf: toDayStringUTC(i.shiftDate), source: "dvir" });
  }
  for (const t of trucks) {
    if (t.odometer === null) continue;
    push(unitKey("truck", t.id), { miles: t.odometer, asOf: toDayStringUTC(t.updatedAt), source: "typed" });
  }
  const out = new Map<string, OdometerReading>();
  for (const [key, list] of candidates) {
    const best = pickLatestReading(list);
    if (best) out.set(key, best);
  }
  return out;
}

const unit = { select: { id: true, unitNumber: true } } as const;
export const SCHEDULE_INCLUDE = { truck: unit, trailer: unit, lastWorkOrder: { select: { id: true, number: true } } } satisfies Prisma.MaintenanceScheduleInclude;
export type ScheduleRow = Prisma.MaintenanceScheduleGetPayload<{ include: typeof SCHEDULE_INCLUDE }>;
export type ScheduleWithStatus = ScheduleRow & { status: ScheduleStatus };

export async function listSchedules(
  tx: Prisma.TransactionClient,
  orgId: string,
  query: ScheduleListQuery,
  now: Date = new Date()
): Promise<ScheduleWithStatus[]> {
  const [rows, readings] = await Promise.all([
    tx.maintenanceSchedule.findMany({
      where: {
        orgId,
        ...(query.includeInactive ? {} : { active: true }),
        ...(query.truckId ? { truckId: query.truckId } : {}),
        ...(query.trailerId ? { trailerId: query.trailerId } : {}),
      },
      include: SCHEDULE_INCLUDE,
      orderBy: [{ createdAt: "asc" }],
    }),
    latestOdometerReadings(tx, orgId),
  ]);
  const withStatus = rows.map((row) => {
    const key = row.truckId ? unitKey("truck", row.truckId) : unitKey("trailer", row.trailerId ?? "");
    return { ...row, status: deriveScheduleStatus(row, readings.get(key) ?? null, now) };
  });
  const filtered = query.state ? withStatus.filter((s) => s.status.state === query.state) : withStatus;
  // Worst first: overdue, due-soon, unknown, ok; then soonest.
  const rank = { overdue: 0, "due-soon": 1, unknown: 2, ok: 3 } as const;
  return filtered.sort((a, b) => rank[a.status.state] - rank[b.status.state] || (a.status.daysRemaining ?? 1e9) - (b.status.daysRemaining ?? 1e9));
}

export interface UnitMaintenanceAttention { overdue: number; dueSoon: number }

/** The fold the /fleet list and strip read: per-unit counts of schedules
 *  needing attention, from the SAME derivation the schedule list renders. */
export async function maintenanceAttentionByUnit(tx: Prisma.TransactionClient, orgId: string, now: Date = new Date()): Promise<Record<string, UnitMaintenanceAttention>> {
  const rows = await listSchedules(tx, orgId, { includeInactive: false }, now);
  const out: Record<string, UnitMaintenanceAttention> = {};
  for (const row of rows) {
    if (!needsAttention(row.status.state)) continue;
    const key = row.truckId ? `Truck:${row.truckId}` : `Trailer:${row.trailerId}`;
    const entry = out[key] ?? { overdue: 0, dueSoon: 0 };
    if (row.status.state === "overdue") entry.overdue += 1; else entry.dueSoon += 1;
    out[key] = entry;
  }
  return out;
}
