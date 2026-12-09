/**
 * AR worklist helpers (Wave D, REF §4.1 BORROW 12): the ledger export and
 * the per-action eligibility the bulk bar draws from. PURE and client-safe.
 * Every money figure comes from dashboard-metrics.ts / load-money.ts — the
 * same authorities the aging bar and the drill-downs use — never re-summed
 * here (C-31); CSV cells are toCSVDecimal (no $, no separators).
 *
 * C-2: this module never mutates. Each bulk action in the bar calls the
 * EXISTING per-invoice server transition (resend, call log, invoice batch);
 * there is no bulk endpoint and no client-side status write.
 */
import { arBalanceForLoad, daysPastDue, isOpenInvoice, type AgingBucketKey } from "@/lib/dashboard-metrics";
import { countsForInvoiceAr, invoiceOwnerRows } from "@/lib/invoice-ar";
import type { Load } from "@/lib/hooks/load-types";
import { toCSVDecimal } from "@/lib/money";
import { csvEscape } from "@/lib/table-export";

export type AgingLabel = "Current" | "31-60" | "61-90" | "90+";

export function agingBucketFor(load: Load, now: number): AgingBucketKey | null {
  if (!isOpenInvoice(load)) return null;
  const d = daysPastDue(load, now);
  if (d <= 30) return "current";
  if (d <= 60) return "d31_60";
  if (d <= 90) return "d61_90";
  return "d90plus";
}
const AGING_LABEL: Record<Exclude<AgingBucketKey, "overdue" | "all">, AgingLabel> = { current: "Current", d31_60: "31-60", d61_90: "61-90", d90plus: "90+" };

export const AR_EXPORT_HEADER = ["Broker", "Load #", "Invoice #", "Invoice status", "Invoiced on", "Due", "Days past due", "Aging", "Gross", "Accessorials", "Paid", "Written off", "Balance", "Payment terms", "Payment method", "Factor assigned", "Status"] as const;

const day = (v: string | null | undefined) => (v ? v.slice(0, 10) : "");

export function arExportRow(load: Load, now: number): string[] {
  const f = load.financials;
  const bucket = agingBucketFor(load, now);
  return [
    csvEscape(load.customerName ?? ""),
    csvEscape(load.loadNumber ?? ""),
    csvEscape(f?.invoiceNumber ?? ""),
    csvEscape(f?.invoiceStatus ?? ""),
    day(f?.invoicedAt),
    day(f?.dueDate),
    String(isOpenInvoice(load) ? daysPastDue(load, now) : 0),
    bucket && bucket !== "overdue" && bucket !== "all" ? AGING_LABEL[bucket] : "",
    toCSVDecimal(f?.grossRate ?? 0),
    toCSVDecimal(f?.invoiceAccessorialCents ?? 0),
    toCSVDecimal(f?.paidAmountCents ?? 0),
    toCSVDecimal(f?.writeOffCents ?? 0),
    toCSVDecimal(countsForInvoiceAr(load) && f ? arBalanceForLoad(load) : 0),
    csvEscape(load.paymentTerms ?? ""),
    csvEscape(load.paymentMethod ?? "BILL"),
    f?.assignedFactorId ? "yes" : "",
    csvEscape(load.status),
  ];
}

/** The whole ledger (or a selection) as CSV text, one row per load. */
export function arExportCsv(loads: readonly Load[], now: number = Date.now()): string {
  return [AR_EXPORT_HEADER.join(","), ...invoiceOwnerRows(loads).map((l) => arExportRow(l, now).join(","))].join("\n");
}

/** Which of the selected loads each bulk action may touch — the SAME rule
 *  the single-invoice affordances draw from; the routes re-check (C-2). */
export function bulkEligibility(selected: readonly Load[]): { resend: Load[]; call: Load[] } {
  const invoiced = (l: Load) => !!l.financials?.invoiceNumber && l.financials.invoiceStatus !== "Pending" && countsForInvoiceAr(l);
  return {
    resend: selected.filter((l) => invoiced(l) && l.financials?.invoiceStatus !== "Paid"),
    call: selected.filter((l) => isOpenInvoice(l) && !!l.financials?.invoiceNumber),
  };
}

export interface BulkOutcome { done: number; skipped: number; failed: number; duplicates: number }
export function summarizeBulk(action: string, o: BulkOutcome): string {
  const parts = [`${o.done} ${action}`];
  if (o.duplicates) parts.push(`${o.duplicates} already sent`);
  if (o.skipped) parts.push(`${o.skipped} not eligible`);
  if (o.failed) parts.push(`${o.failed} failed`);
  return parts.join(" · ");
}
