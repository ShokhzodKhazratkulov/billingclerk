import type { BillingSectionKey } from "@/lib/billing-sections";

export const INVALID_PAYMENT_DROP_MESSAGE =
  "Overdue clears itself when the invoice is paid or the due date changes.";

// Moving a paid invoice cannot reopen its receivable. A reversal is required.
export const ALREADY_PAID_DROP_MESSAGE =
  "This invoice is already paid. Use payment history to reverse a receipt if needed.";

export type PaymentDropDecision =
  | { kind: "noop" }
  | { kind: "request-mark-paid" }
  | {
      kind: "invalid";
      message: typeof INVALID_PAYMENT_DROP_MESSAGE | typeof ALREADY_PAID_DROP_MESSAGE;
    };

/**
 * The drag layer is deliberately incapable of describing a status write.
 * It may request the governed Mark Paid dialog, explain an invalid move, or do
 * nothing. The existing dialog + PUT route remain the only Paid authority.
 */
export function resolvePaymentDrop(
  from: BillingSectionKey,
  to: BillingSectionKey | null,
  invoiceStatus: string | null | undefined
): PaymentDropDecision {
  if (to === null || to === from) return { kind: "noop" };
  if (from !== "recentlyPaid" && to === "recentlyPaid" && invoiceStatus !== "Paid") {
    return { kind: "request-mark-paid" };
  }
  // An already-Paid card dropped anywhere invalid gets the accurate reason,
  // not the generic overdue copy.
  if (invoiceStatus === "Paid") {
    return { kind: "invalid", message: ALREADY_PAID_DROP_MESSAGE };
  }
  return { kind: "invalid", message: INVALID_PAYMENT_DROP_MESSAGE };
}

export function applyPaymentDrop<T>(
  decision: PaymentDropDecision,
  item: T,
  actions: {
    requestMarkPaid: (item: T) => void;
    showInvalid: (message: string) => void;
  }
): void {
  if (decision.kind === "request-mark-paid") actions.requestMarkPaid(item);
  else if (decision.kind === "invalid") actions.showInvalid(decision.message);
}
