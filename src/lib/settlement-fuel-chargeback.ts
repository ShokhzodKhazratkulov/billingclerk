import "server-only";
/**
 * Fuel chargeback as a settlement source (ACC-9′): every live fuel purchase
 * that names this driver, is flagged `chargeback`, is not yet on a statement
 * and was bought on or before the period end becomes ONE "deduction" line
 * (sourceType "fuel-chargeback") carrying the purchase in its snapshot.
 * Finalize stamps the purchase with the line (fuel/write.ts
 * stampChargebackLines, count-checked); void releases it.
 */
import type { Prisma } from "@prisma/client";
import { formatDateUTC } from "@/lib/date-utils";
import { formatGallons } from "@/lib/fuel/derive";
import { FUEL_CHARGEBACK_SOURCE } from "./escrow/vocabulary";
import type { AssembledSettlementLine } from "./settlement-assembly";

export interface FuelChargebackSnapshot {
  version: 1;
  fuelTransactionId: string;
  purchasedOn: string;
  jurisdiction: string;
  productType: string;
  gallonsThousandths: number;
  vendorName: string | null;
  location: string | null;
  truckUnitNumber: string | null;
}

export function parseFuelChargebackSnapshot(value: unknown): FuelChargebackSnapshot | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (v.version !== 1 || typeof v.fuelTransactionId !== "string" || v.fuelTransactionId.length === 0) return null;
  return v as unknown as FuelChargebackSnapshot;
}

export async function assembleFuelChargebackLines(tx: Prisma.TransactionClient, orgId: string, driverId: string, periodEnd: Date | null): Promise<AssembledSettlementLine[]> {
  const rows = await tx.fuelTransaction.findMany({
    where: { orgId, driverId, chargeback: true, chargebackLineId: null, voidedAt: null, ...(periodEnd ? { purchasedOn: { lte: periodEnd } } : {}) },
    select: { id: true, purchasedOn: true, jurisdiction: true, productType: true, gallonsThousandths: true, totalCents: true, vendorName: true, location: true, truck: { select: { unitNumber: true } } },
    orderBy: [{ purchasedOn: "asc" }, { id: "asc" }],
  });
  return rows.map((r) => {
    const snapshot: FuelChargebackSnapshot = { version: 1, fuelTransactionId: r.id, purchasedOn: r.purchasedOn.toISOString().slice(0, 10), jurisdiction: r.jurisdiction, productType: r.productType, gallonsThousandths: r.gallonsThousandths, vendorName: r.vendorName, location: r.location, truckUnitNumber: r.truck?.unitNumber ?? null };
    const where = [r.vendorName, r.location, r.jurisdiction].filter((s) => s && s.length > 0).join(" ");
    return {
      kind: "deduction", loadId: null, planId: null, recurringDeductionId: null, codPolicy: null, policySource: null, overrideReason: null,
      label: `Fuel · ${where || r.productType} · ${formatDateUTC(r.purchasedOn)} · ${formatGallons(r.gallonsThousandths)} gal`,
      amountCents: r.totalCents, sourceType: FUEL_CHARGEBACK_SOURCE, proposedAmountCents: r.totalCents,
      sourceSnapshot: snapshot as unknown as Prisma.InputJsonValue,
    };
  });
}
