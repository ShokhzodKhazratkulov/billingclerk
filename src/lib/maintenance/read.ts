import "server-only";
/**
 * Readers for work orders (FLT-2′). Called inside the route's withOrg
 * transaction; the explicit `orgId` predicate is the defense-in-depth
 * with-org.ts requires (RLS is the floor). Human identifiers (unit numbers,
 * driver names) are joined here so no surface renders a cuid (C-63). The
 * stored `totalCents` is read AS STORED (server-derived, C-2).
 */
import type { Prisma } from "@prisma/client";
import { addDaysUTC, firstDayOfMonthUTC, parseDateDayStrict, startOfDayUTC, toDayStringUTC } from "@/lib/date-utils";
import type { FleetUnitKind } from "@/lib/fleet/validation";
import type { WorkOrderListQuery } from "./validation";

const unit = { select: { id: true, unitNumber: true } } as const;

export const WORK_ORDER_ROW_INCLUDE = {
  truck: unit,
  trailer: unit,
  _count: { select: { lines: true, defects: true } },
} satisfies Prisma.WorkOrderInclude;

export const WORK_ORDER_DETAIL_INCLUDE = {
  truck: unit,
  trailer: unit,
  lines: { orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }] },
  defects: {
    orderBy: { reportedAt: "asc" },
    select: {
      id: true, sectionKey: true, itemKey: true, severity: true, status: true, note: true, reportedAt: true, resolvedAt: true,
      inspection: { select: { id: true, shiftDate: true, type: true, driver: { select: { name: true } } } },
    },
  },
} satisfies Prisma.WorkOrderInclude;

export type WorkOrderRow = Prisma.WorkOrderGetPayload<{ include: typeof WORK_ORDER_ROW_INCLUDE }>;
export type WorkOrderDetail = Prisma.WorkOrderGetPayload<{ include: typeof WORK_ORDER_DETAIL_INCLUDE }>;

function dayBound(value: string | undefined): Date | undefined {
  if (!value) return undefined;
  const parsed = parseDateDayStrict(value);
  if (!parsed) throw new Error(`work order read: expected a validated YYYY-MM-DD day, got ${JSON.stringify(value)}`);
  return parsed;
}

export async function listWorkOrders(
  tx: Prisma.TransactionClient,
  orgId: string,
  query: WorkOrderListQuery
): Promise<{ items: WorkOrderRow[]; nextCursor: string | null }> {
  const from = dayBound(query.from);
  const to = dayBound(query.to);
  const where: Prisma.WorkOrderWhereInput = {
    orgId,
    ...(query.status ? { status: query.status } : query.includeVoided ? {} : { status: { in: ["Open", "InProgress", "Completed"] } }),
    ...(query.truckId ? { truckId: query.truckId } : {}),
    ...(query.trailerId ? { trailerId: query.trailerId } : {}),
    ...(from || to ? { openedOn: { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) } } : {}),
  };
  const rows = await tx.workOrder.findMany({
    where,
    include: WORK_ORDER_ROW_INCLUDE,
    orderBy: [{ openedOn: "desc" }, { number: "desc" }],
    take: query.take + 1,
    ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
  });
  const items = rows.slice(0, query.take);
  return { items, nextCursor: rows.length > query.take ? items[items.length - 1]!.id : null };
}

export async function readWorkOrder(tx: Prisma.TransactionClient, orgId: string, id: string): Promise<WorkOrderDetail | null> {
  return tx.workOrder.findFirst({ where: { id, orgId }, include: WORK_ORDER_DETAIL_INCLUDE });
}

export interface UnitCostMonth { month: string; count: number; totalCents: number }
export interface UnitCostHistory {
  months: UnitCostMonth[];
  /** Completed orders inside the window, summed. */
  windowCents: number;
  windowCount: number;
  /** Every completed order ever, summed (the unit's lifetime shop cost). */
  lifetimeCents: number;
  lifetimeCount: number;
  openCount: number;
}

/** Per-unit shop cost by month of COMPLETION (the cost gate FLT-5 will use —
 *  revenue and cost must sit on the same kind of gate, REF §8 BEAT 8).
 *  Voided orders never count; open orders are reported as a count only. */
export async function unitCostHistory(
  tx: Prisma.TransactionClient,
  orgId: string,
  kind: FleetUnitKind,
  unitId: string,
  months: number
): Promise<UnitCostHistory> {
  const unitWhere = kind === "truck" ? { truckId: unitId } : { trailerId: unitId };
  const start = firstDayOfMonthUTC(addDaysUTC(startOfDayUTC(new Date()), -30 * (months - 1)));
  const [completed, lifetime, openCount] = await Promise.all([
    tx.workOrder.findMany({
      where: { orgId, status: "Completed", completedOn: { gte: start }, ...unitWhere },
      select: { completedOn: true, totalCents: true },
    }),
    tx.workOrder.aggregate({ where: { orgId, status: "Completed", ...unitWhere }, _sum: { totalCents: true }, _count: { _all: true } }),
    tx.workOrder.count({ where: { orgId, status: { in: ["Open", "InProgress"] }, ...unitWhere } }),
  ]);
  const byMonth = new Map<string, UnitCostMonth>();
  let windowCents = 0;
  for (const row of completed) {
    if (!row.completedOn) continue;
    const month = toDayStringUTC(row.completedOn).slice(0, 7);
    const entry = byMonth.get(month) ?? { month, count: 0, totalCents: 0 };
    entry.count += 1;
    entry.totalCents += row.totalCents;
    windowCents += row.totalCents;
    byMonth.set(month, entry);
  }
  return {
    months: [...byMonth.values()].sort((a, b) => (a.month < b.month ? 1 : -1)),
    windowCents,
    windowCount: completed.length,
    lifetimeCents: lifetime._sum.totalCents ?? 0,
    lifetimeCount: lifetime._count._all,
    openCount,
  };
}

export interface OpenDefectOption {
  id: string;
  sectionKey: string;
  itemKey: string;
  severity: string;
  status: string;
  note: string | null;
  reportedAt: string;
  shiftDate: string;
  driverName: string;
}

/** The defect picker: open defects on completed DVIRs for the unit that are
 *  not yet on any order (the writer re-checks every one, C-2). */
export async function listOpenDefectsForUnit(
  tx: Prisma.TransactionClient,
  orgId: string,
  kind: FleetUnitKind,
  unitId: string
): Promise<OpenDefectOption[]> {
  const rows = await tx.ptiDefect.findMany({
    where: {
      orgId,
      workOrderId: null,
      status: { in: ["Open", "DeferredSafe"] },
      inspection: { status: "Completed", ...(kind === "truck" ? { truckId: unitId } : { trailerId: unitId }) },
    },
    select: {
      id: true, sectionKey: true, itemKey: true, severity: true, status: true, note: true, reportedAt: true,
      inspection: { select: { shiftDate: true, driver: { select: { name: true } } } },
    },
    orderBy: [{ reportedAt: "desc" }],
    take: 100,
  });
  return rows.map((r) => ({
    id: r.id, sectionKey: r.sectionKey, itemKey: r.itemKey, severity: r.severity, status: r.status, note: r.note,
    reportedAt: r.reportedAt.toISOString(), shiftDate: toDayStringUTC(r.inspection.shiftDate), driverName: r.inspection.driver.name,
  }));
}
