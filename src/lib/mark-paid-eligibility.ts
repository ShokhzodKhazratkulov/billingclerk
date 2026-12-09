/**
 * Pure "may this role Mark-paid this load" predicate — shared by every
 * Mark-Paid surface (billing-view's row action, the load drawer). Lives in its
 * own zero-import module (mirrors invoice-status.ts's C-8 rationale) so a
 * "use client" component can import it without dragging in db/with-org.
 *
 * A Mark-paid action is only meaningful for a BILL load that has actually been
 * billed (isBilled — see invoice-status.ts) and is not already Paid:
 *   - COD loads never enter the invoice lifecycle (createInvoice's COD guard in
 *     invoice.ts) — there is no receivable to mark paid.
 *   - An unbilled load (no invoice number, Pending) has nothing to collect
 *     against yet — generate the invoice first.
 *   - An already-Paid load is done; re-opening it is a correction, not a
 *     routine Mark-paid (out of scope for this control).
 *
 * The role gate mirrors billing-view.tsx's canGenerateInvoices: owner/admin/
 * accountant. This is DISPLAY-ONLY convenience — the real enforcement is
 * server-side in PUT /api/loads (a Paid transition 400s without
 * paidAmountCents; role/session checks happen via requireAuth/requireRole on
 * the route), same as the rest of the governed Mark-Paid pattern.
 */
import { isDriverCollectionMethod } from "@/lib/collection-method";
import { canManagePaymentState } from "@/lib/payments/payment-permissions";

export function canMarkPaidRole(role: string | null | undefined): boolean {
  return canManagePaymentState(role);
}

export interface MarkPaidEligibilityInput {
  paymentMethod: string | null | undefined;
  invoiceNumber: string | null | undefined;
  invoiceStatus: string | null | undefined;
  billed: boolean;
}

export type MarkPaidIneligibleReason = "cod" | "unbilled" | "paid";

/**
 * Why the Mark-paid action is unavailable for this load, or null when it's
 * eligible. Role is checked separately (canMarkPaidRole) — this only covers
 * the load's OWN eligibility, independent of who's looking at it.
 */
export function markPaidIneligibleReason(
  load: MarkPaidEligibilityInput
): MarkPaidIneligibleReason | null {
  if (isDriverCollectionMethod(load.paymentMethod)) return "cod";
  if (load.invoiceStatus === "Paid") return "paid";
  if (!load.billed) return "unbilled";
  return null;
}

export const MARK_PAID_INELIGIBLE_LABEL: Record<MarkPaidIneligibleReason, string> = {
  cod: "Driver collection — outside invoice receivables",
  unbilled: "Not yet invoiced",
  paid: "Already paid",
};
