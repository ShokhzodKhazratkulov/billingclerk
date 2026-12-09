import { MoneyError, settleManual, type Cents } from "./money";

export const COD_SETTLEMENT_POLICIES = ["off", "full", "companyShare"] as const;
export type CodSettlementPolicy = (typeof COD_SETTLEMENT_POLICIES)[number];
export type CodPolicySource = "org" | "driver" | "line";

export const COD_POLICY_CONFIG_KEY = "settlement.codPolicy.default";

export const COD_POLICY_LABELS: Record<CodSettlementPolicy, string> = {
  off: "Off",
  full: "Full recovery",
  companyShare: "Company share",
};

export function isCodSettlementPolicy(value: unknown): value is CodSettlementPolicy {
  return typeof value === "string" && COD_SETTLEMENT_POLICIES.includes(value as CodSettlementPolicy);
}

/** Corrupt/missing OrgConfig fails closed to today's behavior: no COD netting. */
export function parseOrgCodPolicy(value: string | null | undefined): CodSettlementPolicy {
  return isCodSettlementPolicy(value) ? value : "off";
}

export interface CodPolicyResolution {
  policy: CodSettlementPolicy;
  source: CodPolicySource;
}

/** Resolution order required by the spec: line > driver > organization. */
export function resolveCodPolicy(input: {
  linePolicy?: CodSettlementPolicy | null;
  driverPolicy?: CodSettlementPolicy | null;
  orgPolicy: CodSettlementPolicy;
}): CodPolicyResolution {
  if (input.linePolicy) return { policy: input.linePolicy, source: "line" };
  if (input.driverPolicy) return { policy: input.driverPolicy, source: "driver" };
  return { policy: input.orgPolicy, source: "org" };
}

export interface CodAllocation {
  allocatedGrossCents: Cents;
  driverPayCents: Cents;
}

/**
 * Proposed recovery for one confirmed P6 Load allocation. settleManual is the
 * money authority that validates and derives the company share; this module
 * never re-implements gross − driver pay or percentage math.
 */
export function codProposalCents(
  policy: CodSettlementPolicy,
  allocation: CodAllocation & { collectionAmountCents?: number | null }
): Cents {
  const settled = settleManual(allocation.allocatedGrossCents, allocation.driverPayCents);
  if (!Number.isInteger(settled.grossRate) || !Number.isInteger(settled.driverPay)) {
    throw new MoneyError("COD allocation must use integer cents");
  }
  if (policy === "off") return 0;
  return Math.min(policy === "full" ? settled.grossRate : settled.netProfit, codCollectedCeilingCents(allocation));
}

/**
 * The hard ceiling on a COD recovery: the full cash the driver actually
 * collected at delivery (the load's allocated gross).
 *
 * OWNER RULE (locked): at finalize the owner records what they ACTUALLY got
 * back from the driver, and that number wins over the policy. Policy still
 * computes the PREFILL (codProposalCents), but it is no longer the ceiling —
 * an org on "companyShare" whose driver hands back the whole envelope must be
 * able to record the whole envelope, or the difference silently leaves the
 * books. The one limit that survives is physical: you cannot recover more cash
 * than the customer ever paid.
 *
 * Deliberately NOT settleManual-derived beyond validation: this is a raw
 * ceiling, not a split. Kept here so assembly and the lines endpoint share one
 * authority rather than each re-deriving it (money.ts single-source rule).
 */
export function codCollectedCeilingCents(allocation: CodAllocation & { collectionAmountCents?: number | null }): Cents {
  const settled = settleManual(allocation.allocatedGrossCents, allocation.driverPayCents);
  if (!Number.isInteger(settled.grossRate)) {
    throw new MoneyError("COD allocation must use integer cents");
  }
  if (allocation.collectionAmountCents == null) return settled.grossRate;
  if (!Number.isSafeInteger(allocation.collectionAmountCents) || allocation.collectionAmountCents < 0) throw new MoneyError("Collection amount must use non-negative integer cents");
  return Math.min(settled.grossRate, allocation.collectionAmountCents);
}

export function codPolicySummaryLabel(policies: readonly CodSettlementPolicy[]): string {
  const unique = [...new Set(policies)];
  if (unique.length === 0) return COD_POLICY_LABELS.off;
  if (unique.length === 1) return COD_POLICY_LABELS[unique[0]];
  return "Mixed per-load policies";
}

