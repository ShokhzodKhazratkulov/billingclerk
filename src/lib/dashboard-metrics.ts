/**
 * Dashboard metric derivations (P10). Pure functions over the loads array the
 * dashboard already has from useLoads() — AR aging, billing pipeline, KPI figures.
 * NO new backend. Money is integer CENTS throughout (AGENTS.md); callers format
 * with formatUSD at the edge. These power the AR-aging bar, the StatCards, and the
 * billing pipeline on the Dashboard overview.
 *
 * Receivables use invoice-owning Financials and its ledger reductions once per
 * invoice. Revenue, compensation and driver pay retain operationalMoney's
 * per-load allocation contract.
 */

export interface LoadLike {
  id?: string | null;
  tripId?: string | null;
  equipmentSource?: "trip" | "driver" | null;
  status?: string | null;
  driverId?: string | null;
  settledOnSettlementId?: string | null;
  // OWNER RULE (locked): "BILL" | "COD". A COD load is collected as cash at
  // delivery and settled with the driver off-system — it is OFF the AR books and
  // excluded from every money aggregation here (see countsForMoney). Optional
  // like status: a caller that didn't select it (undefined) is treated as BILL, so
  // legacy call sites that don't yet select paymentMethod keep their prior counts.
  paymentMethod?: string | null;
  financials?: {
    id?: string;
    invoiceNumber?: string | null;
    invoiceVoidedAt?: Date | string | null;
    invoicedAt?: string | Date | null;
    grossRate?: number | null;
    invoiceAccessorialCents?: number | null;
    netProfit?: number | null;
    driverPay?: number | null;
    invoiceStatus?: string | null;
    dueDate?: string | Date | null;
    paidDate?: string | Date | null;
    paidAmountCents?: number | null;
    writeOffCents?: number | null;
  } | null;
  compensation?: {
    allocatedGrossCents?: number | null;
    driverPayCents?: number | null;
    netProfitCents?: number | null;
    allocationStatus?: string | null;
  } | null;
}

import { isDriverCollectionMethod } from "@/lib/collection-method";
import { dayNumberUTC } from "./date-utils";
import { invoiceFaceValueCents } from "./money";
import { operationalMoney } from "./load-money";
import { countsForInvoiceAr, invoiceArForLoad, invoiceOwnerRows, isOpenInvoiceAr } from "./invoice-ar";
import { isTripExecutedLoad } from "./trips/execution-scope";

/** Operational eligibility. Invoice AR deliberately has its own lifecycle rule. */
export function countsForMoney(l: LoadLike): boolean {
  return l.status !== "Cancelled" && !isDriverCollectionMethod(l.paymentMethod);
}

/** Shared invoice eligibility, independent of operational cancellation. */
export const isOpenInvoice = isOpenInvoiceAr;

/** Days an open invoice is past due (0 if not yet due / no due date).
 *  CALENDAR days via dayNumberUTC — the single day-math authority. An
 *  epoch-instant diff here understates overdue AR whenever the due date's
 *  time-of-day is later than now's (the fourth incarnation of this bug). */
export function daysPastDue(l: LoadLike, now: number): number {
  const due = l.financials?.dueDate;
  if (!due) return 0;
  const d = new Date(due);
  if (isNaN(d.getTime())) return 0;
  const diff = dayNumberUTC(new Date(now)) - dayNumberUTC(d);
  return diff > 0 ? diff : 0;
}

/** The amount still collectible on an open invoice. Legacy rows whose ledger
 * caches are both unknown retain their face value; measured rows subtract both
 * cash receipts and approved non-cash reductions through the shared authority. */
export const arBalanceForLoad = invoiceArForLoad;

export interface AgingBuckets {
  current: number; // 0-30 (and not-yet-due / no due date)
  d31_60: number;
  d61_90: number;
  d90plus: number;
  total: number; // total outstanding AR (all open invoices)
  overdue: number; // 31+ days
}

/**
 * AR aging in integer cents, bucketed by days-past-due. Open-but-not-overdue
 * (≤30 days or no due date) → Current; the rest ramp by age. The keystone the
 * dashboard was missing.
 */
export function arAging(loads: LoadLike[], now: number = Date.now()): AgingBuckets {
  const b: AgingBuckets = { current: 0, d31_60: 0, d61_90: 0, d90plus: 0, total: 0, overdue: 0 };
  for (const l of invoiceOwnerRows(loads)) {
    if (!isOpenInvoice(l)) continue;
    const amt = arBalanceForLoad(l);
    b.total += amt;
    const d = daysPastDue(l, now);
    if (d <= 30) b.current += amt;
    else if (d <= 60) { b.d31_60 += amt; b.overdue += amt; }
    else if (d <= 90) { b.d61_90 += amt; b.overdue += amt; }
    else { b.d90plus += amt; b.overdue += amt; }
  }
  return b;
}

export interface OverdueCustomer { name: string; cents: number; days: number; }

/** Top overdue brokers (31+ days), largest balance first. */
export function topOverdueByCustomer(
  loads: Array<LoadLike & { customerName?: string | null }>,
  now: number = Date.now(),
  limit = 5
): OverdueCustomer[] {
  const map = new Map<string, { cents: number; days: number }>();
  for (const l of invoiceOwnerRows(loads)) {
    if (!isOpenInvoice(l)) continue;
    const d = daysPastDue(l, now);
    if (d <= 30) continue;
    const name = l.customerName?.trim() || "Unknown";
    const cur = map.get(name) ?? { cents: 0, days: 0 };
    cur.cents += arBalanceForLoad(l);
    cur.days = Math.max(cur.days, d);
    map.set(name, cur);
  }
  return [...map.entries()]
    .map(([name, v]) => ({ name, cents: v.cents, days: v.days }))
    .sort((a, b) => b.cents - a.cents)
    .slice(0, limit);
}

export interface BillingPipeline {
  unbilled: number; // Delivered, not invoiced/sent/paid — the leakage to watch
  sent: number; // Invoiced/Sent, not paid
  paid: number; // Paid
}

/** The money pipeline: delivered→invoiced→paid, in integer cents. The 'unbilled'
 *  slice is the revenue delivered but not yet billed (amber on the chart).
 *
 *  invoiceStatus lifecycle: Pending (never invoiced) → Sent/Invoiced (billed,
 *  awaiting cash) → Overdue (billed, past due) → Paid. Anything already invoiced
 *  — Sent, Invoiced, OR Overdue — is billed AR in the `sent` slice, NOT unbilled;
 *  an Overdue invoice is the opposite of unbilled (it was sent AND is now late).
 *  Only a Delivered load still at Pending/blank is truly unbilled leakage. This
 *  keeps `sent` reconciled with outstandingAR (both = open, non-Paid invoices). */
export function billingPipeline(loads: LoadLike[]): BillingPipeline {
  const p: BillingPipeline = { unbilled: 0, sent: 0, paid: 0 };
  for (const l of invoiceOwnerRows(loads)) {
    if (!l.financials) continue;
    if (!countsForInvoiceAr(l)) continue;
    const gross = invoiceFaceValueCents(l.financials.grossRate ?? 0, l.financials.invoiceAccessorialCents ?? 0);
    const s = l.financials.invoiceStatus;
    if (s === "Paid") p.paid += gross;
    else if (s === "Invoiced" || s === "Sent" || s === "Overdue") p.sent += arBalanceForLoad(l);
    else if (l.status === "Delivered") p.unbilled += gross; // delivered but not billed
  }
  return p;
}

/** Driver pay sitting on delivered loads not yet on a settlement (cents). */
export function pendingDriverPay(loads: LoadLike[]): number {
  return loads
    .filter((l) =>
      l.status === "Delivered" &&
      !l.settledOnSettlementId &&
      !isTripExecutedLoad(l)
    )
    .reduce((s, l) => s + (operationalMoney(l)?.driverPay ?? 0), 0);
}

/** Average direct-load contribution per delivered load (cents). */
export function avgProfitPerLoad(loads: LoadLike[]): number {
  const delivered = loads.filter((l) =>
    l.status === "Delivered" &&
    !isTripExecutedLoad(l) &&
    operationalMoney(l) !== null
  );
  if (delivered.length === 0) return 0;
  const sum = delivered.reduce((s, l) => s + (operationalMoney(l)?.net ?? 0), 0);
  return Math.round(sum / delivered.length);
}

/** Total outstanding AR (all open invoices, cents). */
export function outstandingAR(loads: LoadLike[]): number {
  return invoiceOwnerRows(loads).filter(isOpenInvoice).reduce((s, l) => s + arBalanceForLoad(l), 0);
}

// ─── Drill-down filters (P11) ───
// Each returns the SUBSET of loads behind a dashboard number/segment, so a
// drill-down drawer can show the exact records. Same predicates as the summing
// functions above — kept in sync so the count/total always matches the list.

export type AgingBucketKey = "current" | "d31_60" | "d61_90" | "d90plus" | "overdue" | "all";
export type PipelineKey = "unbilled" | "sent" | "paid";
export type DashboardDrillAmount = "gross" | "invoiceFace" | "openBalance";

/** Match each drill row, total and CSV amount to the metric that opened it. */
export function dashboardDrillAmount(l: LoadLike, basis: DashboardDrillAmount): number {
  if (basis === "invoiceFace") return invoiceFaceValueCents(l.financials?.grossRate ?? 0, l.financials?.invoiceAccessorialCents ?? 0);
  return basis === "openBalance" ? arBalanceForLoad(l) : (operationalMoney(l)?.gross ?? 0);
}
export type DrillKey =
  | { kind: "aging"; bucket: AgingBucketKey }
  | { kind: "pipeline"; segment: PipelineKey }
  | { kind: "outstandingAR" }
  | { kind: "pendingDriverPay" }
  | { kind: "avgProfit" };

/** Loads in a given AR-aging bucket (open invoices only). */
export function loadsInAgingBucket<T extends LoadLike>(loads: T[], bucket: AgingBucketKey, now: number = Date.now()): T[] {
  return invoiceOwnerRows(loads).filter((l) => {
    if (!isOpenInvoice(l)) return false;
    if (bucket === "all") return true;
    const d = daysPastDue(l, now);
    if (bucket === "overdue") return d > 30;
    if (bucket === "current") return d <= 30;
    if (bucket === "d31_60") return d > 30 && d <= 60;
    if (bucket === "d61_90") return d > 60 && d <= 90;
    return d > 90; // d90plus
  });
}

/** Loads in a billing-pipeline segment. Mirrors billingPipeline exactly so the
 *  drill-down drawer count/total always reconciles with the chart slice: an
 *  Overdue invoice is billed AR (in `sent`), never `unbilled`. */
export function loadsInPipeline<T extends LoadLike>(loads: T[], segment: PipelineKey): T[] {
  return invoiceOwnerRows(loads).filter((l) => {
    if (!countsForInvoiceAr(l)) return false;
    const s = l.financials?.invoiceStatus;
    if (segment === "paid") return s === "Paid";
    if (segment === "sent") return s === "Invoiced" || s === "Sent" || s === "Overdue";
    return l.status === "Delivered" && s !== "Paid" && s !== "Invoiced" && s !== "Sent" && s !== "Overdue"; // unbilled
  });
}

/** Loads behind the pending-driver-pay figure. */
export function loadsPendingDriverPay<T extends LoadLike>(loads: T[]): T[] {
  return loads.filter((l) =>
    l.status === "Delivered" &&
    !l.settledOnSettlementId &&
    !isTripExecutedLoad(l) &&
    operationalMoney(l) !== null
  );
}

/** Resolve any DrillKey to the load subset it represents. */
export function resolveDrill<T extends LoadLike>(loads: T[], key: DrillKey, now: number = Date.now()): T[] {
  switch (key.kind) {
    case "aging": return loadsInAgingBucket(loads, key.bucket, now);
    case "pipeline": return loadsInPipeline(loads, key.segment);
    case "outstandingAR": return invoiceOwnerRows(loads).filter(isOpenInvoice);
    case "pendingDriverPay": return loadsPendingDriverPay(loads);
    case "avgProfit": return loads.filter((l) =>
      l.status === "Delivered" &&
      !isTripExecutedLoad(l) &&
      operationalMoney(l) !== null
    );
  }
}
