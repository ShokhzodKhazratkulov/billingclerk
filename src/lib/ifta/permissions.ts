/**
 * IFTA role mirror (Wave D). ZERO-SERVER-IMPORT so the Fleet tab can DRAW the
 * write affordances; the routes re-check through requireRole (C-2). Reads are
 * every office role; writes are the fuel ledger's writers — the office types
 * the quarter's miles from the trip sheet / ELD summary.
 */
import type { Role } from "@/lib/role-types";

export const IFTA_READ_ROLES: Role[] = ["admin", "dispatcher", "accountant", "readonly"];
export const IFTA_WRITE_ROLES: Role[] = ["admin", "dispatcher", "accountant"];

export function canWriteIfta(role: string | undefined): boolean {
  return role === "owner" || IFTA_WRITE_ROLES.includes(role as Role);
}
