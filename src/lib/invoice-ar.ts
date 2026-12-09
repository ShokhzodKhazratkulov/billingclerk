/** Invoice-grain receivables. Client-safe; operational allocations are separate. */
import { isDriverCollectionMethod } from "./collection-method";
import { isBilled } from "./invoice-status";
import { MoneyError } from "./money";
import { invoiceArBalanceCents } from "./payments/payment-view";

export interface InvoiceArLoad {
  id?: string | null;
  status?: string | null;
  paymentMethod?: string | null;
  financials?: {
    id?: string;
    grossRate?: number | null;
    invoiceAccessorialCents?: number | null;
    paidAmountCents?: number | null;
    writeOffCents?: number | null;
    invoiceStatus?: string | null;
    invoiceNumber?: string | null;
    invoicedAt?: Date | string | null;
    invoiceVoidedAt?: Date | string | null;
    dueDate?: Date | string | null;
  } | null;
}

/** Explicit local void state; never infer a void from missing legacy dates. */
export function isRevertedInvoice(fin: NonNullable<InvoiceArLoad["financials"]>): boolean {
  return fin.invoiceVoidedAt != null;
}

/** Cancellation changes operations, never the debt on an issued invoice. */
export function countsForInvoiceAr(load: InvoiceArLoad): boolean {
  const fin = load.financials;
  return !!fin && !isDriverCollectionMethod(load.paymentMethod) && !isRevertedInvoice(fin) &&
    (load.status !== "Cancelled" || isBilled(fin.invoiceNumber, fin.invoiceStatus));
}

export function invoiceArForLoad(load: InvoiceArLoad): number {
  const fin = load.financials;
  if (!fin) return 0;
  if (fin.grossRate == null || !Number.isSafeInteger(fin.grossRate)) {
    throw new MoneyError("Invoice receivables require the invoice owner's integer gross amount");
  }
  // Imported Paid invoices can predate measured receipts. Their settled status
  // remains authoritative; a measured credit remains visible and is not clamped.
  if (fin.invoiceStatus === "Paid" && fin.paidAmountCents == null && fin.writeOffCents == null) return 0;
  return invoiceArBalanceCents(fin.grossRate, fin.paidAmountCents ?? null,
    fin.writeOffCents ?? null, fin.invoiceAccessorialCents ?? 0);
}

export function isOpenInvoiceAr(load: InvoiceArLoad): boolean {
  if (!countsForInvoiceAr(load)) return false;
  return load.financials?.invoiceStatus !== "Paid" || invoiceArForLoad(load) < 0;
}

/** One row per actual Financials identity, never per order or split sibling.
 * Conflicting projections must fail visibly rather than select an arbitrary value.
 * Legacy pure callers without identity retain their individual row semantics. */
export function invoiceOwnerRows<T extends InvoiceArLoad>(loads: readonly T[]): T[] {
  const seen = new Map<string, string>();
  return loads.filter(load => {
    const fin = load.financials;
    if (!fin) return false;
    const id = fin.id;
    if (!id) return true;
    const signature = JSON.stringify([load.id, load.status, load.paymentMethod, fin.grossRate,
      fin.invoiceAccessorialCents, fin.paidAmountCents, fin.writeOffCents, fin.invoiceStatus,
      fin.invoiceNumber, fin.invoicedAt, fin.invoiceVoidedAt, fin.dueDate]);
    const prior = seen.get(id);
    if (prior !== undefined && prior !== signature) {
      throw new MoneyError(`Conflicting invoice projection for Financials ${id}`);
    }
    seen.set(id, signature);
    return prior === undefined;
  });
}
