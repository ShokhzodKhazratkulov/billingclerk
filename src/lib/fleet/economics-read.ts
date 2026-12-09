import "server-only";
/**
 * Per-unit economics reader (FLT-5). Four reads inside the route's withOrg
 * transaction, then the pure fold (economics-derive.ts):
 *   loads        — Delivered, deliveryDate inside the window, with Financials
 *   fuel         — live purchases by truck, purchasedOn inside the window
 *   work orders  — Completed, completedOn inside the window (voided excluded)
 *   odometer span per truck — fuel/read.ts, the same reader the Fuel tab uses,
 *                  so MPG here and there can never disagree (one authority)
 *
 * `deliveryDate` is the period predicate (the day the revenue was earned),
 * matching the cockpit's week credit rule. Cancelled loads never appear;
 * Pending/InTransit loads have not earned yet.
 */
import type { Prisma } from "@prisma/client";
import { addDaysUTC, parseDateDayStrict } from "@/lib/date-utils";
import { odometerSpan } from "@/lib/fuel/read";
import { foldEconomics, hasActivity, type EconomicsUnitInput, type FleetEconomics, type UnitEconomicsRow } from "./economics-derive";
import { unitDescription } from "./view";
import type { EconomicsQuery, FleetUnitKind } from "./validation";

interface Window { from: Date; until: Date }

function windowOf(query: EconomicsQuery): Window {
  const from = parseDateDayStrict(query.from);
  const to = parseDateDayStrict(query.to);
  if (!from || !to) throw new Error("economics: query dates were validated upstream");
  return { from, until: addDaysUTC(to, 1) };
}

async function unitInputs(tx: Prisma.TransactionClient, orgId: string, w: Window, only: { kind: FleetUnitKind; id: string } | null): Promise<EconomicsUnitInput[]> {
  const pick = { id: true, unitNumber: true, year: true, make: true, model: true, archivedAt: true } as const;
  const [trucks, trailers] = await Promise.all([
    only && only.kind !== "truck" ? [] : tx.truck.findMany({ where: { orgId, ...(only ? { id: only.id } : {}) }, select: pick, orderBy: { unitNumber: "asc" } }),
    only && only.kind !== "trailer" ? [] : tx.trailer.findMany({ where: { orgId, ...(only ? { id: only.id } : {}) }, select: pick, orderBy: { unitNumber: "asc" } }),
  ]);
  const spans = await Promise.all(trucks.map((t) => odometerSpan(tx, orgId, t.id, w.from, w.until)));
  const rows: EconomicsUnitInput[] = trucks.map((t, i) => ({
    kind: "truck", id: t.id, unitNumber: t.unitNumber, description: unitDescription(t), archivedAt: t.archivedAt?.toISOString() ?? null,
    milesSpan: spans[i]!.span, readingsCount: spans[i]!.count,
  }));
  for (const t of trailers) rows.push({ kind: "trailer", id: t.id, unitNumber: t.unitNumber, description: unitDescription(t), archivedAt: t.archivedAt?.toISOString() ?? null, milesSpan: null, readingsCount: 0 });
  return rows;
}

/** Whole-fleet economics for the window. Retired units appear only with activity. */
export async function fleetEconomics(tx: Prisma.TransactionClient, orgId: string, query: EconomicsQuery): Promise<FleetEconomics> {
  const w = windowOf(query);
  const [units, loads, fuel, workOrders] = await Promise.all([
    unitInputs(tx, orgId, w, null),
    tx.load.findMany({
      where: { orgId, status: "Delivered", deliveryDate: { gte: w.from, lt: w.until } },
      select: { id: true, truckId: true, distanceMiles: true, financials: { select: { grossRate: true, invoiceAccessorialCents: true, driverPay: true } } },
    }),
    tx.fuelTransaction.findMany({ where: { orgId, voidedAt: null, purchasedOn: { gte: w.from, lt: w.until } }, select: { truckId: true, totalCents: true, gallonsThousandths: true, productType: true } }),
    tx.workOrder.findMany({ where: { orgId, status: "Completed", completedOn: { gte: w.from, lt: w.until } }, select: { truckId: true, trailerId: true, totalCents: true } }),
  ]);
  const folded = foldEconomics({ range: { from: query.from, to: query.to }, units, loads, fuel, workOrders });
  return { ...folded, units: folded.units.filter((u) => u.archivedAt === null || hasActivity(u)) };
}

/** One unit's row for the window; null when the unit is not this org's. */
export async function unitEconomics(tx: Prisma.TransactionClient, orgId: string, kind: FleetUnitKind, id: string, query: EconomicsQuery): Promise<UnitEconomicsRow | null> {
  const w = windowOf(query);
  const units = await unitInputs(tx, orgId, w, { kind, id });
  if (units.length === 0) return null;
  const [loads, fuel, workOrders] = await Promise.all([
    kind === "truck"
      ? tx.load.findMany({
          where: { orgId, truckId: id, status: "Delivered", deliveryDate: { gte: w.from, lt: w.until } },
          select: { id: true, truckId: true, distanceMiles: true, financials: { select: { grossRate: true, invoiceAccessorialCents: true, driverPay: true } } },
        })
      : [],
    kind === "truck"
      ? tx.fuelTransaction.findMany({ where: { orgId, truckId: id, voidedAt: null, purchasedOn: { gte: w.from, lt: w.until } }, select: { truckId: true, totalCents: true, gallonsThousandths: true, productType: true } })
      : [],
    tx.workOrder.findMany({ where: { orgId, ...(kind === "truck" ? { truckId: id } : { trailerId: id }), status: "Completed", completedOn: { gte: w.from, lt: w.until } }, select: { truckId: true, trailerId: true, totalCents: true } }),
  ]);
  return foldEconomics({ range: { from: query.from, to: query.to }, units, loads, fuel, workOrders }).units[0] ?? null;
}
