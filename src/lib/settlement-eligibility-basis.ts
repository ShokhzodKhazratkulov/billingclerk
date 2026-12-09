/**
 * Zero-server settlement eligibility vocabulary. Client code may import this
 * without dragging Prisma/db into the bundle (C-8).
 */
export const SETTLEMENT_ELIGIBILITY_BASES = ["deliveryDate", "pickupDate"] as const;

export type SettlementEligibilityBasis = (typeof SETTLEMENT_ELIGIBILITY_BASES)[number];

// JKX payroll is earned on pickup. Existing Settlement rows remain immutable
// because each Draft snapshots its basis and the migration's column default
// preserves historical delivery-date rows; this default applies only when an
// organization has not explicitly selected a basis yet.
export const DEFAULT_SETTLEMENT_ELIGIBILITY_BASIS: SettlementEligibilityBasis = "pickupDate";

export const SETTLEMENT_ELIGIBILITY_BASIS_CONFIG_KEY = "settlement.eligibilityBasis";

export const SETTLEMENT_ELIGIBILITY_BASIS_LABELS = {
  deliveryDate: "Delivery date",
  pickupDate: "Pickup date",
} satisfies Record<SettlementEligibilityBasis, string>;

export type SettlementBasisSource = "deliveryDate" | "pickupDate" | "createdAt";

export interface SettlementBasisDates {
  pickupDate: Date | null;
  deliveryDate: Date | null;
  createdAt: Date;
}

export interface SettlementBasisResolution {
  date: Date;
  source: SettlementBasisSource;
  usedFallback: boolean;
}

export function isSettlementEligibilityBasis(value: unknown): value is SettlementEligibilityBasis {
  return typeof value === "string" && SETTLEMENT_ELIGIBILITY_BASES.includes(value as SettlementEligibilityBasis);
}

export function parseSettlementEligibilityBasis(value: unknown): SettlementEligibilityBasis {
  return isSettlementEligibilityBasis(value) ? value : DEFAULT_SETTLEMENT_ELIGIBILITY_BASIS;
}

/**
 * One effective-date contract for both eligibility and chronology:
 *  - delivery basis: deliveryDate ?? createdAt
 *  - pickup basis: pickupDate ?? deliveryDate ?? createdAt
 */
export function settlementBasisResolution(
  dates: SettlementBasisDates,
  basis: SettlementEligibilityBasis
): SettlementBasisResolution {
  if (basis === "pickupDate" && dates.pickupDate) {
    return { date: dates.pickupDate, source: "pickupDate", usedFallback: false };
  }
  if (dates.deliveryDate) {
    return {
      date: dates.deliveryDate,
      source: "deliveryDate",
      usedFallback: basis === "pickupDate",
    };
  }
  return { date: dates.createdAt, source: "createdAt", usedFallback: true };
}

export function settlementBasisSourceLabel(source: SettlementBasisSource): string {
  if (source === "pickupDate") return "Pickup date";
  if (source === "deliveryDate") return "Delivery date";
  return "Created date";
}
