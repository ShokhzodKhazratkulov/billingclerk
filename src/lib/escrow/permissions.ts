/** Client mirrors of the escrow route gates (ACC-8). Hide affordances only; every route re-checks (C-2). ZERO-SERVER-IMPORT. */
export function canViewEscrow(role: string | null | undefined): boolean {
  return role === "owner" || role === "admin" || role === "dispatcher" || role === "accountant" || role === "readonly";
}
export function canManageEscrow(role: string | null | undefined): boolean {
  return role === "owner" || role === "admin" || role === "accountant";
}
