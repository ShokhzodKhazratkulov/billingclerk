/**
 * Client mirrors of the /fleet workspace route gates (FLT-9, Wave D). These
 * only keep the UI honest (hide a button, hide a nav link); the routes
 * (requireRole, src/lib/require-role.ts) remain authoritative and an absent
 * or unknown role is denied by default. `owner` is named explicitly because
 * requireRole grants it an in-org bypass.
 *
 * Mirrors, in order: the fleet GET routes (every office role, `driver`
 * deliberately excluded — a driver-role web session must not list the whole
 * fleet's documents and defects); PATCH (edit) admin|dispatcher, the same
 * posture as POST /api/fleet; archive/restore admin only — retirement is the
 * closest thing to a delete this design has (the canArchiveComplianceSlot
 * posture, src/lib/driver-permissions.ts).
 *
 * Own module (not an addition to driver-permissions.ts): ZERO-SERVER-IMPORT,
 * imports nothing.
 */
export function canViewFleet(role: string | null | undefined): boolean {
  return role === "owner" || role === "admin" || role === "dispatcher" || role === "accountant" || role === "readonly";
}
export function canManageFleet(role: string | null | undefined): boolean {
  return role === "owner" || role === "admin" || role === "dispatcher";
}
export function canRetireFleet(role: string | null | undefined): boolean {
  return role === "owner" || role === "admin";
}
