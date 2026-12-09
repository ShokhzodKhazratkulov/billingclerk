/**
 * Client mirrors of the insurance route gates (SAF-3). Hide affordances
 * only; every route re-checks (C-2). `owner` named for requireRole's bypass.
 * ZERO-SERVER-IMPORT.
 */
export function canViewInsurance(role: string | null | undefined): boolean {
  return role === "owner" || role === "admin" || role === "dispatcher" || role === "accountant" || role === "readonly";
}
export function canManageInsurance(role: string | null | undefined): boolean {
  return role === "owner" || role === "admin" || role === "accountant";
}
