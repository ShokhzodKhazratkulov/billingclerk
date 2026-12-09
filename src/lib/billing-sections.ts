import { invoiceOwnerRows } from "@/lib/invoice-ar";
import { isDriverCollectionMethod } from "@/lib/collection-method";
import { dayNumberUTC } from "@/lib/date-utils";
import { isBilled } from "@/lib/invoice-status";
import type { Load } from "@/lib/hooks/use-loads";
import { invoiceArBalanceCents } from "@/lib/payments/payment-view";
import { invoiceFaceValueCents } from "@/lib/money";

/** Recently-paid is intentionally a focused working set, not an archive. */
export const RECENTLY_PAID_WINDOW_DAYS = 30;

export type BillingSectionKey = "upcoming" | "actionRequired" | "recentlyPaid";

export interface BillingSectionRow {
  load: Load;
  requiredAction: string | null;
}

export interface BillingSection {
  key: BillingSectionKey;
  rows: BillingSectionRow[];
  totalCents: number;
}

export interface BillingSections {
  upcoming: BillingSection;
  actionRequired: BillingSection;
  recentlyPaid: BillingSection;
}

function validDayNumber(value: string | null | undefined): number | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : dayNumberUTC(date);
}

export function billingSectionAmountCents(load: Load): number {
  const financials = load.financials;
  if (!financials) return 0;
  if (financials.invoiceStatus === "Paid") {
    return financials.paidAmountCents ?? invoiceFaceValueCents(
      financials.grossRate,
      financials.invoiceAccessorialCents ?? 0,
    );
  }
  return invoiceArBalanceCents(
    financials.grossRate,
    financials.paidAmountCents ?? null,
    financials.writeOffCents ?? null,
    financials.invoiceAccessorialCents ?? 0,
  );
}

function section(key: BillingSectionKey, rows: BillingSectionRow[]): BillingSection {
  return {
    key,
    rows,
    totalCents: rows.reduce((sum, row) => sum + billingSectionAmountCents(row.load), 0),
  };
}

function actionReason(load: Load, isPastDue: boolean): string {
  const reasons: string[] = [];
  if (load.needsReview) reasons.push("Review extracted VIN and gross rate");
  if (load.financials?.invoiceStatus === "Overdue") reasons.push("Invoice overdue");
  else if (isPastDue) reasons.push("Payment past due");
  return reasons.join("; ");
}

/**
 * Build the three Payments working sets from stored load/financial fields.
 *
 * Paid invoices belong to Recently Paid even when document details need review.
 * Review flags remain available on the paid row, without implying collectible AR.
 * Paid rows older than the documented 30-day window remain available in the
 * Billing table.
 */
export function classifyBillingSections(
  loads: readonly Load[],
  now: Date = new Date()
): BillingSections {
  const today = dayNumberUTC(now);
  const upcoming: BillingSectionRow[] = [];
  const actionRequired: BillingSectionRow[] = [];
  const recentlyPaid: BillingSectionRow[] = [];

  for (const load of invoiceOwnerRows(loads)) {
    // OWNER RULE (locked, live-measured): a COD load never enters the invoice
    // lifecycle (see src/lib/invoice.ts createInvoice's COD guard) — the driver
    // collects cash at delivery and the company settles with the driver off
    // system, so there is no receivable to chase, invoice, or mark paid. The
    // Payments board therefore excludes COD loads from ALL THREE sections
    // (upcoming/actionRequired/recentlyPaid), even one that would otherwise read
    // as Overdue or recently Paid. Dispatch (dispatch-board.tsx) keeps showing
    // COD loads for the operational lifecycle — this exclusion is AR-board only.
    if (isDriverCollectionMethod(load.paymentMethod) || load.financials?.invoiceVoidedAt) continue;

    const financials = load.financials;
    const invoiceStatus = financials?.invoiceStatus;
    const billed = isBilled(financials?.invoiceNumber, invoiceStatus);
    const unpaid = invoiceStatus !== "Paid";
    const dueDay = validDayNumber(financials?.dueDate);
    const isPastDue = billed && unpaid && dueDay !== null && dueDay < today;

    if (invoiceStatus === "Paid") {
      const paidDay = validDayNumber(financials?.paidDate);
      const ageDays = paidDay === null ? null : today - paidDay;
      if (load.needsReview || (ageDays !== null && ageDays >= 0 && ageDays <= RECENTLY_PAID_WINDOW_DAYS)) {
        recentlyPaid.push({ load, requiredAction: load.needsReview ? actionReason(load, false) : null });
      }
      continue;
    }

    if (load.needsReview || invoiceStatus === "Overdue" || isPastDue) {
      actionRequired.push({ load, requiredAction: actionReason(load, isPastDue) });
      continue;
    }

    if (billed && unpaid && invoiceStatus !== "Overdue" && (dueDay === null || dueDay >= today)) {
      upcoming.push({ load, requiredAction: null });
    }
  }

  recentlyPaid.sort((a, b) => {
    const aDay = validDayNumber(a.load.financials?.paidDate) ?? Number.NEGATIVE_INFINITY;
    const bDay = validDayNumber(b.load.financials?.paidDate) ?? Number.NEGATIVE_INFINITY;
    return bDay - aDay;
  });

  return {
    upcoming: section("upcoming", upcoming),
    actionRequired: section("actionRequired", actionRequired),
    recentlyPaid: section("recentlyPaid", recentlyPaid),
  };
}
