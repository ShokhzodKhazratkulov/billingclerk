import "server-only";
/**
 * Readers for the fuel ledger. Called inside the route's withOrg tx; explicit
 * orgId predicates (RLS is the floor). Human identifiers joined (C-63);
 * price per gallon and MPG DERIVED here through fuel/derive.ts, never stored.
 */
import type { Prisma } from "@prisma/client";
import { addDaysUTC, firstDayOfMonthUTC, parseDateDayStrict, startOfDayUTC, toDayStringUTC } from "@/lib/date-utils";
import { mpgHundredths, pricePerGallonCents, sumFuel } from "./derive";
import type { FuelListQuery } from "./validation";

export const FUEL_ROW_INCLUDE = {
  truck: { select: { id: true, unitNumber: true } },
  driver: { select: { id: true, name: true } },
} satisfies Prisma.FuelTransactionInclude;
export type FuelRow = Prisma.FuelTransactionGetPayload<{ include: typeof FUEL_ROW_INCLUDE }>;

function dayBound(value: string | undefined): Date | undefined {
  if (!value) return undefined;
  const parsed = parseDateDayStrict(value);
  if (!parsed) throw new Error(`fuel read: expected a validated YYYY-MM-DD day, got ${JSON.stringify(value)}`);
  return parsed;
}

export async function listFuel(
  tx: Prisma.TransactionClient,
  orgId: string,
  query: FuelListQuery
): Promise<{ items: FuelRow[]; nextCursor: string | null }> {
  const from = dayBound(query.from);
  const to = dayBound(query.to);
  const rows = await tx.fuelTransaction.findMany({
    where: {
      orgId,
      // Selection is `voidedAt: null`, never `{ not: }` (C-1).
      ...(query.includeVoided ? {} : { voidedAt: null }),
      ...(query.truckId ? { truckId: query.truckId } : {}),
      ...(query.driverId ? { driverId: query.driverId } : {}),
      ...(query.jurisdiction ? { jurisdiction: query.jurisdiction } : {}),
      ...(from || to ? { purchasedOn: { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) } } : {}),
    },
    include: FUEL_ROW_INCLUDE,
    orderBy: [{ purchasedOn: "desc" }, { createdAt: "desc" }],
    take: query.take + 1,
    ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
  });
  const items = rows.slice(0, query.take);
  return { items, nextCursor: rows.length > query.take ? items[items.length - 1]!.id : null };
}

export async function readFuel(tx: Prisma.TransactionClient, orgId: string, id: string): Promise<FuelRow | null> {
  return tx.fuelTransaction.findFirst({ where: { id, orgId }, include: FUEL_ROW_INCLUDE });
}

export interface UnitFuelSummary {
  months: number;
  purchases: number;
  gallonsThousandths: number;
  totalCents: number;
  /** Average paid, cents per gallon (derived, half-up). */
  avgPricePerGallonCents: number | null;
  /** Odometer span inside the window from every reading source (fuel receipts,
   *  DVIRs, work orders) — the honest denominator; null with < 2 readings. */
  milesSpan: number | null;
  readingsCount: number;
  mpgHundredths: number | null;
  byMonth: Array<{ month: string; purchases: number; gallonsThousandths: number; totalCents: number }>;
}

/** Miles driven inside the window = newest reading − oldest reading, across
 *  every source that carries an odometer. Fuel receipts alone under-count
 *  (a driver skips typing it); DVIRs fill the gaps. */
export async function odometerSpan(tx: Prisma.TransactionClient, orgId: string, truckId: string, since: Date, until?: Date): Promise<{ span: number | null; count: number }> {
  const window = until === undefined ? { gte: since } : { gte: since, lt: until };
  const [fuel, dvirs, orders] = await Promise.all([
    // prisma-not-ok: a receipt without an odometer is not a reading; excluding NULL is the point.
    tx.fuelTransaction.findMany({ where: { orgId, truckId, voidedAt: null, purchasedOn: window, odometer: { not: null } }, select: { odometer: true, purchasedOn: true } }),
    // prisma-not-ok: same — DVIRs without a typed odometer contribute nothing.
    tx.ptiInspection.findMany({ where: { orgId, truckId, status: "Completed", shiftDate: window, odometer: { not: null } }, select: { odometer: true, shiftDate: true } }),
    tx.workOrder.findMany({ where: { orgId, truckId, status: "Completed", completedOn: window }, select: { odometerAtClose: true, odometerAtOpen: true, completedOn: true } }),
  ]);
  const readings: Array<{ miles: number; on: Date }> = [];
  for (const f of fuel) if (f.odometer !== null) readings.push({ miles: f.odometer, on: f.purchasedOn });
  for (const d of dvirs) if (d.odometer !== null) readings.push({ miles: d.odometer, on: d.shiftDate });
  for (const o of orders) { const m = o.odometerAtClose ?? o.odometerAtOpen; if (m !== null && o.completedOn) readings.push({ miles: m, on: o.completedOn }); }
  if (readings.length < 2) return { span: null, count: readings.length };
  readings.sort((a, b) => a.on.getTime() - b.on.getTime() || a.miles - b.miles);
  const span = readings[readings.length - 1]!.miles - readings[0]!.miles;
  return { span: span > 0 ? span : null, count: readings.length };
}

export async function unitFuelSummary(tx: Prisma.TransactionClient, orgId: string, truckId: string, months: number): Promise<UnitFuelSummary> {
  const since = firstDayOfMonthUTC(addDaysUTC(startOfDayUTC(new Date()), -30 * (months - 1)));
  const [rows, span] = await Promise.all([
    tx.fuelTransaction.findMany({
      where: { orgId, truckId, voidedAt: null, purchasedOn: { gte: since }, productType: { in: ["Diesel", "Gasoline"] } },
      select: { purchasedOn: true, gallonsThousandths: true, totalCents: true },
    }),
    odometerSpan(tx, orgId, truckId, since),
  ]);
  const totals = sumFuel(rows);
  const byMonthMap = new Map<string, { month: string; purchases: number; gallonsThousandths: number; totalCents: number }>();
  for (const r of rows) {
    const month = toDayStringUTC(r.purchasedOn).slice(0, 7);
    const e = byMonthMap.get(month) ?? { month, purchases: 0, gallonsThousandths: 0, totalCents: 0 };
    e.purchases += 1; e.gallonsThousandths += r.gallonsThousandths; e.totalCents += r.totalCents;
    byMonthMap.set(month, e);
  }
  return {
    months,
    ...totals,
    avgPricePerGallonCents: totals.gallonsThousandths > 0 ? pricePerGallonCents(totals.totalCents, totals.gallonsThousandths) : null,
    milesSpan: span.span,
    readingsCount: span.count,
    mpgHundredths: mpgHundredths(span.span, totals.gallonsThousandths),
    byMonth: [...byMonthMap.values()].sort((a, b) => (a.month < b.month ? 1 : -1)),
  };
}
