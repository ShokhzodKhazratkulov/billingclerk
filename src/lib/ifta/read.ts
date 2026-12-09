import "server-only";
/**
 * IFTA readers (Wave D): the quarter's mileage entries (with truck numbers,
 * never cuids — C-63) and the worksheet fold over entries + the fuel ledger.
 */
import type { Prisma } from "@prisma/client";
import { addDaysUTC, parseDateDayStrict } from "@/lib/date-utils";
import { buildWorksheet, quarterRange, type Worksheet } from "./derive";
import type { QuarterKey } from "./vocabulary";

export const IFTA_ENTRY_INCLUDE = { truck: { select: { id: true, unitNumber: true } } } satisfies Prisma.IftaMileageEntryInclude;
export type IftaEntryRow = Prisma.IftaMileageEntryGetPayload<{ include: typeof IFTA_ENTRY_INCLUDE }>;

export async function listIftaEntries(tx: Prisma.TransactionClient, orgId: string, quarter: QuarterKey): Promise<IftaEntryRow[]> {
  return tx.iftaMileageEntry.findMany({ where: { orgId, quarter }, include: IFTA_ENTRY_INCLUDE, orderBy: [{ truck: { unitNumber: "asc" } }, { jurisdiction: "asc" }] });
}

export interface WorksheetWithTrucks extends Worksheet { trucks: Array<{ id: string; unitNumber: string }> }

export async function iftaWorksheet(tx: Prisma.TransactionClient, orgId: string, quarter: QuarterKey): Promise<WorksheetWithTrucks> {
  const range = quarterRange(quarter);
  const from = parseDateDayStrict(range.from);
  const to = parseDateDayStrict(range.to);
  if (!from || !to) throw new Error(`ifta: bad quarter range for ${quarter}`);
  const [entries, fuel, trucks] = await Promise.all([
    tx.iftaMileageEntry.findMany({ where: { orgId, quarter }, select: { truckId: true, jurisdiction: true, totalMiles: true } }),
    tx.fuelTransaction.findMany({
      where: { orgId, voidedAt: null, productType: { in: ["Diesel", "Gasoline"] }, purchasedOn: { gte: from, lt: addDaysUTC(to, 1) } },
      select: { truckId: true, jurisdiction: true, gallonsThousandths: true },
    }),
    tx.truck.findMany({ where: { orgId }, select: { id: true, unitNumber: true }, orderBy: { unitNumber: "asc" } }),
  ]);
  return { ...buildWorksheet(quarter, entries, fuel), trucks };
}
