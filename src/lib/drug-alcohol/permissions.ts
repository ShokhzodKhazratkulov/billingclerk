/**
 * Client mirror of the drug & alcohol route gate (SAF-7). Medical-adjacent
 * PII: admin only, on every read and every write; `owner` named because
 * requireRole grants the in-org bypass. Hides affordances only — every route
 * re-checks (C-2). ZERO-SERVER-IMPORT.
 */
export function canViewDrugAlcohol(role: string | null | undefined): boolean {
  return role === "owner" || role === "admin";
}
export const canManageDrugAlcohol = canViewDrugAlcohol;
