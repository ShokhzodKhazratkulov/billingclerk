/**
 * Month-end collected-$ (P5 #24) — pure aggregation, zero server imports.
 *
 * "Collected" for a closed month = the sum over invoices whose Paid transition
 * (Financials.paidDate) falls inside that month of the amount RECEIVED:
 * paidAmountCents where it was recorded, else grossRate. The fallback is the
 * house default meaning, not a guess — the web capture step and bot mark-paid
 * both default the received amount to full gross, and only the QBO payment
 * sync leaves it NULL (balance-inference is not a measured amount). This is a
 * proxy where NULL, and the card copy says so.
 *
 * Exclusions mirror the AR-book owner rules the snapshot writer applies
 * (ar-snapshot.ts): a COD load is cash at delivery, off the AR books; a
 * Cancelled load is off the books entirely. Filtering happens HERE in JS, not
 * in a Prisma `{ not: }` (defect class C-1: `{not:}` on a column silently
 * drops NULLs — and an absent paymentMethod must read as BILL, exactly as
 * dashboard-metrics treats it).
 */
import { isDriverCollectionMethod } from "@/lib/collection-method";
import { invoiceFaceValueCents } from "@/lib/money";

/** The minimal paid-row shape the aggregation reads (select exactly this). */
export interface PaidRowLike {
  /** The Paid-transition instant; rows are pre-filtered to non-null. */
  paidDate: Date | string;
  /** Integer cents actually received; NULL = unknown (never 0). */
  paidAmountCents: number | null;
  /** Integer cents invoiced — the fallback meaning of a NULL received amount. */
  grossRate: number;
  invoiceAccessorialCents?: number | null;
  load: { status: string; paymentMethod?: string | null };
}

/** "YYYY-MM" month key for a paid instant, from UTC components (the app's date
 *  authority — never local-zone, so a payment at 23:30 EST on the 31st doesn't
 *  drift into the next month). */
export function paidMonthKey(paidDate: Date | string): string {
  const d = typeof paidDate === "string" ? new Date(paidDate) : paidDate;
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  return `${y}-${m}`;
}

/**
 * Sum collected cents per "YYYY-MM" month. Rows on the AR books only:
 * Cancelled and COD loads are skipped (absent/NULL paymentMethod = BILL).
 */
export function collectedCentsByMonth(rows: readonly PaidRowLike[]): Record<string, number> {
  const byMonth: Record<string, number> = {};
  for (const r of rows) {
    if (r.load.status === "Cancelled") continue;
    if (isDriverCollectionMethod(r.load.paymentMethod)) continue;
    const key = paidMonthKey(r.paidDate);
    byMonth[key] = (byMonth[key] ?? 0) + (
      r.paidAmountCents ?? invoiceFaceValueCents(r.grossRate, r.invoiceAccessorialCents ?? 0)
    );
  }
  return byMonth;
}
