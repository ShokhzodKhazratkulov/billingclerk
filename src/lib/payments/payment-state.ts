/**
 * Pure canonical payment-state derivation shared by runtime recomputation and
 * the one-time ACC-1 cutover reconciler. ZERO-SERVER-IMPORT by design.
 */
import { isDriverCollectionMethod } from "@/lib/collection-method";
import { invoiceFaceValueCents, openBalanceCents, type Cents } from "@/lib/money";

export interface PaymentStateInput {
  grossRate: Cents;
  invoiceAccessorialCents?: Cents;
  invoiceStatus: string;
  paymentMethod: string;
  receiptCents: Cents;
  receiptCount: number;
  writeOffCents: Cents;
  writeOffCount: number;
}

export interface CanonicalPaymentState {
  paidAmountCents: Cents | null;
  writeOffCents: Cents | null;
  invoiceStatus: string;
  fullyCovered: boolean;
}

export function deriveCanonicalPaymentState(
  input: PaymentStateInput,
): CanonicalPaymentState {
  const hasEconomicRows = input.receiptCount + input.writeOffCount > 0;
  const paidAmountCents = hasEconomicRows ? input.receiptCents : null;
  const writeOffCents = hasEconomicRows ? input.writeOffCents : null;
  const fullyCovered = hasEconomicRows && openBalanceCents(
    invoiceFaceValueCents(input.grossRate, input.invoiceAccessorialCents ?? 0),
    paidAmountCents ?? 0,
    writeOffCents ?? 0,
  ) <= 0;

  const invoiceStatus = fullyCovered
    ? "Paid"
    : input.invoiceStatus === "Paid"
      ? isDriverCollectionMethod(input.paymentMethod) ? "Pending" : "Sent"
      : input.invoiceStatus;

  return { paidAmountCents, writeOffCents, invoiceStatus, fullyCovered };
}
