/**
 * Client mirrors of the maintenance route gates (FLT-2′/FLT-4′). UI only —
 * the routes (requireRole) remain authoritative; `owner` is named because
 * requireRole grants it an in-org bypass. Same posture as the fleet
 * workspace: office roles read, admin|dispatcher write, admin voids/reopens.
 * ZERO-SERVER-IMPORT (imports nothing).
 */
export function canViewMaintenance(role: string | null | undefined): boolean {
  return role === "owner" || role === "admin" || role === "dispatcher" || role === "accountant" || role === "readonly";
}
export function canManageMaintenance(role: string | null | undefined): boolean {
  return role === "owner" || role === "admin" || role === "dispatcher";
}
export function canVoidOrReopenWorkOrder(role: string | null | undefined): boolean {
  return role === "owner" || role === "admin";
}
