/**
 * SAF-4a claims (Wave B tree 1): every claim mutation audits INSIDE its
 * single writer (src/lib/claims/{claim,claim-evidence,claim-costs}.ts) so the
 * receipt rides the same withOrg transaction as the row lock — money
 * adjudications (Approved/Denied/Voided) through logActionCritical, the
 * rest through logAction. The routes are thin bridges (spec §4.1/§5).
 *
 * Its own file, spread into NON_DIRECT_MUTATION_ROUTE_CLASSIFICATIONS
 * (audit-coverage-manifest.ts), the audit-coverage-trip-non-direct.ts /
 * audit-coverage-identity-non-direct.ts precedent — the manifest sits at the
 * LOC ceiling and the ratchet wants a split, not growth.
 */
export const CLAIMS_NON_DIRECT_AUDIT_CLASSIFICATIONS = [
  {
    routeFile: "src/app/api/claims/route.ts",
    kind: "audited-helper",
    bridge: "createClaim",
    auditOwnerFile: "src/lib/claims/claim.ts",
  },
  {
    routeFile: "src/app/api/claims/[id]/route.ts",
    kind: "audited-helper",
    // updateClaimFields (fields) and transitionClaim (status) share claim.ts;
    // the transition bridge is named because it carries the fail-closed receipt.
    bridge: "transitionClaim",
    auditOwnerFile: "src/lib/claims/claim.ts",
  },
  {
    routeFile: "src/app/api/claims/[id]/damages/route.ts",
    kind: "audited-helper",
    bridge: "linkDamages",
    auditOwnerFile: "src/lib/claims/claim-evidence.ts",
  },
  {
    routeFile: "src/app/api/claims/[id]/damages/upload/route.ts",
    kind: "audited-helper",
    bridge: "attachRepairInvoice",
    auditOwnerFile: "src/lib/claims/claim-evidence.ts",
  },
  {
    routeFile: "src/app/api/claims/[id]/costs/route.ts",
    kind: "audited-helper",
    bridge: "addClaimCost",
    auditOwnerFile: "src/lib/claims/claim-costs.ts",
  },
] as const;
