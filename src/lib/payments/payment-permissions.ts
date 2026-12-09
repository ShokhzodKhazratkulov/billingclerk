/**
 * The single role predicate for server-side mutations that can change received
 * payment state, directly or indirectly through an invoice reprice.
 *
 * Keep this zero-import module safe for client eligibility helpers too, but do
 * not mistake those display checks for enforcement: every mutation calls this
 * predicate again on the trusted session role.
 */
export const PAYMENT_MANAGE_ROLES = ["owner", "admin", "accountant"] as const satisfies readonly Role[];
export const PAYMENT_ROLE_ERROR_MESSAGE =
  "Only an owner, administrator, or accountant can change received-payment state.";

export function canManagePaymentState(role: string | null | undefined): boolean {
  return role != null && PAYMENT_MANAGE_ROLES.some((allowed) => allowed === role);
}
import type { Role } from "@/lib/role-types";
