/**
 * Client-side mirrors of the claim routes' role gates (spec §5.8) — UX gates
 * ONLY; every route re-checks server-side (C-2: drawn ≠ enforced). Kept in
 * lockstep with src/lib/claims/claim-route-support.ts. ZERO-IMPORT.
 */
export function canReadClaims(role: string | null | undefined): boolean {
  return role != null && ["owner", "admin", "dispatcher", "accountant", "readonly"].includes(role);
}

export function canWriteClaims(role: string | null | undefined): boolean {
  return role != null && ["owner", "admin", "dispatcher"].includes(role);
}

export function canAdjudicateClaims(role: string | null | undefined): boolean {
  return role != null && ["owner", "admin", "accountant"].includes(role);
}

/** Which transition targets THIS role may request (mirror of rolesForTransition). */
export function canRequestTransition(role: string | null | undefined, to: string): boolean {
  const adjudication = to === "Approved" || to === "Denied" || to === "Closed" || to === "Voided";
  return adjudication ? canAdjudicateClaims(role) : canWriteClaims(role);
}
