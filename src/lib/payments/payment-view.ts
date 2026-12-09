/**
 * Payment view helpers — ZERO-SERVER-IMPORT module.
 *
 * Pure display/computation helpers for the payment ledger. Imports ONLY from
 * money.ts (also zero-server-import) and payment-vocabulary.ts. The zero-import
 * property is asserted by payment-view.test.ts.
 *
 * The running balance formula is `money.ts openBalanceCents`, named — a second
 * open-balance formula is how AR ends up with two different numbers (C-17).
 */
import {
  invoiceFaceValueCents,
  openBalanceCents,
  type Cents,
} from "@/lib/money";
import {
  isReceiptDirection,
  isWriteOffDirection,
  isAuditOnlyDirection,
  SHORT_PAY_REASON_CODES,
} from "@/lib/payments/payment-vocabulary";

/**
 * Compute the open balance for an invoice given its caches and gross.
 *
 * Null semantics (architecture amendment):
 *  - Both caches null  → no ledger measurement; returns null.
 *  - At least one non-null → both are treated as their value (null coerces to 0).
 *
 * NOT CLAMPED. An overpaid invoice returns a negative open balance — that is
 * a real, reportable credit (see openBalanceCents comment in money.ts).
 *
 * The combined denominator is (paidAmountCents ?? 0) + (writeOffCents ?? 0)
 * so that `receipt 9688 + shortpay 312` on a $10,000 invoice returns 0,
 * and reversing the receipt alone leaves an open balance of $9,688 (the
 * $312 write-off remains active). See WAVE_C_ACC1_ARCHITECTURE.md § example.
 */
export function invoiceOpenBalanceCents(
  grossCents: Cents,
  paidAmountCents: Cents | null,
  writeOffCents: Cents | null,
  invoiceAccessorialCents: Cents = 0,
): Cents | null {
  if (paidAmountCents === null && writeOffCents === null) {
    return null; // no ledger measurement
  }
  return openBalanceCents(
    invoiceFaceValueCents(grossCents, invoiceAccessorialCents),
    paidAmountCents ?? 0,
    writeOffCents ?? 0,
  );
}

/**
 * Collectible AR for an invoice.
 *
 * Legacy rows with both caches null still owe their face value: null means the
 * ledger has not measured the row yet, not that the customer owes nothing.
 * Once either cache is measured, the canonical open-balance formula applies.
 */
export function invoiceArBalanceCents(
  grossCents: Cents,
  paidAmountCents: Cents | null,
  writeOffCents: Cents | null,
  invoiceAccessorialCents: Cents = 0,
): Cents {
  const faceValueCents = invoiceFaceValueCents(grossCents, invoiceAccessorialCents);
  return invoiceOpenBalanceCents(
    grossCents,
    paidAmountCents,
    writeOffCents,
    invoiceAccessorialCents,
  ) ?? faceValueCents;
}

/**
 * Human-readable label for a payment direction.
 * The label is display-only — never use it as a filter key.
 */
export function directionLabel(direction: string): string {
  if (isReceiptDirection(direction)) return "Payment received";
  if (isWriteOffDirection(direction)) {
    return direction === "shortpay" ? "Short-pay write-off" : "Adjustment write-off";
  }
  if (isAuditOnlyDirection(direction)) return "Reversal (audit)";
  return direction;
}

/** Human-readable label for a short-pay reason code. */
export function shortPayReasonLabel(code: string): string {
  const LABELS: Record<(typeof SHORT_PAY_REASON_CODES)[number], string> = {
    "damage-chargeback": "Damage chargeback",
    "late-fee": "Late fee",
    "rate-dispute": "Rate dispute",
    "detention-denied": "Detention denied",
    "duplicate-offset": "Duplicate / offset",
    "fuel-advance-offset": "Fuel advance offset",
    "unknown": "Unknown",
  };
  return LABELS[code as keyof typeof LABELS] ?? code;
}
