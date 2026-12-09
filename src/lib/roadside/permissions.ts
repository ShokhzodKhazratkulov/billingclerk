/**
 * Client mirrors of the roadside route gates. These only keep the UI honest
 * (hide a button); the routes (requireRole, src/lib/require-role.ts:23-37)
 * remain authoritative and an absent/unknown role is denied by default.
 * `owner` is named explicitly because requireRole grants it an in-org bypass
 * (require-role.ts:28). Mirrors, in order: the four GET routes; POST create /
 * PATCH update / violations / certify / close; reopen + archive (admin only —
 * the closest thing to a delete this design has, the
 * canArchiveComplianceSlot posture, src/lib/driver-permissions.ts:43-50).
 *
 * Own module, not an addition to src/lib/driver-permissions.ts — that file is
 * the Drivers surface's mirror and a sibling tree would edit it too; a
 * per-tree module has no merge seam. ZERO-SERVER-IMPORT (imports nothing).
 */
export function canViewRoadside(role: string | null | undefined): boolean {
  return role === "owner" || role === "admin" || role === "dispatcher" || role === "accountant" || role === "readonly";
}
export function canManageRoadside(role: string | null | undefined): boolean {
  return role === "owner" || role === "admin" || role === "dispatcher";
}
export function canReopenOrArchiveRoadside(role: string | null | undefined): boolean {
  return role === "owner" || role === "admin";
}
