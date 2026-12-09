/**
 * Claim vocabularies and the ONE place a ClaimCost sign is decided.
 *
 * ZERO-IMPORT MODULE. Imported by "use client" screens (claims list, assess
 * screen), by the server writer (claims/claim.ts), by the migration lockstep
 * test and by the packet PDF. It must never pull in db/with-org/pg/storage or
 * any Node builtin (C-8, docs/DEFECT_LOG.md heading "C-8 · Client/server or
 * bundle boundary drift").
 *
 * ── Lockstep ────────────────────────────────────────────────────────────────
 * Every vocabulary here mirrors a CHECK in
 * prisma/migrations/20260830100000_claims_spine/migration.sql:
 *   CLAIM_TYPES            ↔ Claim_claimType_check
 *   CLAIM_STATUSES         ↔ Claim_status_check
 *   CLAIM_COST_CATEGORIES  ↔ ClaimCost_category_check
 *   CLAIM_COST_DIRECTIONS  ↔ ClaimCost_direction_check
 *   CLAIM_LINK_PHASES      ↔ ClaimDamageLink_phase_check
 * claim-kinds-lockstep.test.ts parses the LATEST migration that DEFINES each
 * constraint (comment-stripped) and asserts set equality (C-24). Widen a set
 * here only together with a NEW migration that DROP + re-ADDs the CHECK.
 *
 * ── Why direction has TWO explicit sets ─────────────────────────────────────
 * The settlement-kinds.ts lesson ($4,816 swing, src/lib/settlement-kinds.ts
 * header): a member added to the vocabulary but forgotten in the sign set
 * lands on the wrong branch of a two-branch computation. A derived complement
 * (`!ADDS.has(x)`) makes the exhaustiveness test a tautology. With two
 * hand-maintained sets the test can assert union == vocabulary and
 * intersection == ∅, and a half-added direction fails loudly.
 *
 * ── Why claimType and category are LABELS ───────────────────────────────────
 * Neither decides a sign. A "Deductible" cost is money the carrier PAID
 * (direction "Cost"); an insurer's deductible reimbursement is a "Recovery".
 * The category says what it was for; the direction says which way it went.
 */

export const CLAIM_TYPES = [
  "CargoDamage",
  "PhysicalDamage",
  "Liability",
  "WorkersComp",
  "Other",
] as const;
export type ClaimType = (typeof CLAIM_TYPES)[number];

export const CLAIM_TYPE_LABELS: Record<ClaimType, string> = {
  CargoDamage: "Cargo damage",
  PhysicalDamage: "Physical damage",
  Liability: "Liability",
  WorkersComp: "Workers' comp",
  Other: "Other",
};

export const CLAIM_STATUSES = [
  "Open",
  "Submitted",
  "Approved",
  "Denied",
  "Closed",
  "Voided",
] as const;
export type ClaimStatus = (typeof CLAIM_STATUSES)[number];

export const CLAIM_STATUS_LABELS: Record<ClaimStatus, string> = {
  Open: "Open",
  Submitted: "Submitted",
  Approved: "Approved",
  Denied: "Denied",
  Closed: "Closed",
  Voided: "Voided",
};

/**
 * THE transition table, enforced server-side in claims/claim.ts under the row
 * lock (C-2). Keys are the current status; values are the statuses a PATCH
 * may move to. Terminal statuses map to an empty list. "void" is a transition
 * like any other so it cannot be reached by a second path.
 */
export const CLAIM_TRANSITIONS: Record<ClaimStatus, readonly ClaimStatus[]> = {
  Open: ["Submitted", "Voided"],
  Submitted: ["Approved", "Denied", "Open", "Voided"],
  Approved: ["Closed", "Voided"],
  Denied: ["Closed", "Voided"],
  Closed: [],
  Voided: [],
};

export function canTransitionClaim(from: string, to: string): boolean {
  const next = (CLAIM_TRANSITIONS as Record<string, readonly string[] | undefined>)[from];
  return Array.isArray(next) && next.includes(to);
}

/** Statuses whose rows may still be EDITED (fields, evidence links, costs). */
export const CLAIM_EDITABLE_STATUSES: ReadonlySet<string> = new Set<string>(["Open", "Submitted"]);

/** Statuses that count as a live claim for evidence protection and rollups. */
export const CLAIM_LIVE_STATUSES: ReadonlySet<string> = new Set<string>([
  "Open",
  "Submitted",
  "Approved",
  "Denied",
  "Closed",
]);

/** Statuses in which approvedAmountCents MUST be non-null (mirrors
 *  Claim_adjudication_check's second arm). */
export const CLAIM_ADJUDICATED_STATUSES: ReadonlySet<string> = new Set<string>([
  "Approved",
  "Denied",
  "Closed",
]);

export const CLAIM_COST_CATEGORIES = [
  "Repair",
  "Diminution",
  "Tow",
  "Storage",
  "Legal",
  "Deductible",
  "Other",
] as const;
export type ClaimCostCategory = (typeof CLAIM_COST_CATEGORIES)[number];

export const CLAIM_COST_CATEGORY_LABELS: Record<ClaimCostCategory, string> = {
  Repair: "Repair",
  Diminution: "Diminished value",
  Tow: "Tow",
  Storage: "Storage",
  Legal: "Legal",
  Deductible: "Deductible",
  Other: "Other",
};

/** Every value ClaimCost.direction may hold. Mirrors ClaimCost_direction_check. */
export const CLAIM_COST_DIRECTIONS = ["Cost", "Recovery"] as const;
export type ClaimCostDirection = (typeof CLAIM_COST_DIRECTIONS)[number];

/** Directions that ADD to the claim's net cost to the carrier. */
export const COST_DIRECTIONS_THAT_ADD: ReadonlySet<string> = new Set<string>(["Cost"]);

/**
 * Directions that SUBTRACT. Declared as its own literal list, never as the
 * complement of COST_DIRECTIONS_THAT_ADD — see the header.
 */
export const COST_DIRECTIONS_THAT_SUBTRACT: ReadonlySet<string> = new Set<string>(["Recovery"]);

export function isAddingDirection(direction: string): boolean {
  return COST_DIRECTIONS_THAT_ADD.has(direction);
}

export function isSubtractingDirection(direction: string): boolean {
  return COST_DIRECTIONS_THAT_SUBTRACT.has(direction);
}

export const CLAIM_COST_DIRECTION_LABELS: Record<ClaimCostDirection, string> = {
  Cost: "Cost",
  Recovery: "Recovery",
};

/** The phases a ClaimDamageLink snapshot may carry. Mirrors
 *  ClaimDamageLink_phase_check and InspectionDamage.phase's two values
 *  (src/lib/inspection-shared.ts INSPECTION_PHASES) — duplicated here rather
 *  than imported so this module stays a leaf. claim-kinds.test.ts asserts the
 *  two lists are equal. */
export const CLAIM_LINK_PHASES = ["Pickup", "Delivery"] as const;
export type ClaimLinkPhase = (typeof CLAIM_LINK_PHASES)[number];

/** Typed refusal codes the claim writers return (never thrown as 500s). */
export const CLAIM_REFUSAL_CODES = [
  "not-found",
  "load-not-found",
  "inspection-not-found",
  "inspection-not-on-load",
  "inspection-voided",
  "vehicle-mismatch",
  "vehicle-required",
  "customer-not-found",
  "accident-not-found",
  "accident-load-mismatch",
  "damage-not-found",
  "damage-not-on-inspection",
  "phase-unsigned",
  "already-linked",
  "link-not-found",
  "cost-not-found",
  "cost-already-voided",
  "not-editable",
  "illegal-transition",
  "approved-amount-required",
  "stale-version",
  "reason-required",
  "inspection-cited-by-claim",
  "damage-cited-by-claim",
] as const;
export type ClaimRefusalCode = (typeof CLAIM_REFUSAL_CODES)[number];
