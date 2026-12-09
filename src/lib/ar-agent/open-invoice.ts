/** Pure AR-agent invoice selection seam. ZERO-SERVER-IMPORT. */
import { invoiceArBalanceCents } from "@/lib/payments/payment-view";

export interface ArBalanceFields {
  grossRate: number;
  invoiceAccessorialCents?: number;
  paidAmountCents: number | null;
  writeOffCents: number | null;
}

/** Returns only a positive collectible balance; fully covered/credited rows drop out. */
export function collectibleArBalanceCents(
  financials: ArBalanceFields,
): number | null {
  const balance = invoiceArBalanceCents(
    financials.grossRate,
    financials.paidAmountCents,
    financials.writeOffCents,
    financials.invoiceAccessorialCents ?? 0,
  );
  return balance > 0 ? balance : null;
}
