/**
 * Cockpit KPI derivations (P-DASH.1). Pure functions over the loads array the
 * dashboard already holds from useLoads() — windowed revenue, contribution
 * margin %, DSO, booked-forward, and the weekly series that feeds Zone-1
 * sparklines. NO new backend: everything derives from columns already on the
 * loads payload (deliveryDate, paidDate, grossRate/netProfit, status), matching
 * how dashboard-metrics.ts already computes aging/pipeline client-side.
 *
 * Money is integer CENTS throughout (AGENTS.md); callers format with formatUSD at
 * the edge. Day math uses the shared dayNumberUTC authority so a window boundary
 * here can never disagree with the cron / revenue API / AR chip.
 *
 * Revenue/margin/DSO anchor on `deliveryDate` (the date money was earned), falling
 * back to `createdAt` ONLY when deliveryDate is null — the exact rule
 * /api/analytics/revenue and settlement.ts use, so the cockpit and the trend
 * chart never tell two different stories.
 *
 * Money-grain rule (P6): windowRevenue/windowMarginPct/bookedForward/weeklySeries
 * read a load's money via the shared `operationalMoney` (load-money.ts) rather
 * than `financials` directly — a split Order's source Load still carries the
 * FULL original gross in legacy Financials while the new split Load has none,
 * so a direct field read double-counts the source and zeroes the split.
 */
import { isDriverCollectionMethod } from "@/lib/collection-method";
import { dayNumberUTC } from "./date-utils";
import { isEarnedLoad } from "./revenue-date";
import { operationalMoney, type MoneyBearingLoad } from "./load-money";
import { isTripExecutedLoad, type TripExecutionMarker } from "./trips/execution-scope";

/** Does this load count toward the windowed MONEY metrics? A Cancelled load is
 *  off the books — every dispatch view excludes it, so revenue/margin/DSO must
 *  too, matching dashboard-metrics.countsForMoney. Dormant today (prod has 0
 *  Cancelled loads with financials); a guard for the first cancelled-after-priced
 *  load. Undefined status (a caller that didn't select it) is not Cancelled. */
function countsForMoney(l: CockpitLoad): boolean {
  return l.status !== "Cancelled";
}

export interface CockpitLoad extends MoneyBearingLoad, TripExecutionMarker {
  status?: string | null;
  // OWNER RULE (locked): "BILL" | "COD". Included so windowDSO (a COLLECTION-speed
  // KPI) can EXCLUDE COD loads — their paidDate = delivery day, so a ~0-day cycle
  // would understate the real days-to-collect on BILL invoices. Revenue/margin
  // KPIs deliberately still COUNT COD (it is real earned revenue). undefined → BILL.
  paymentMethod?: string | null;
  deliveryDate?: string | Date | null;
  createdAt?: string | Date | null;
  financials?: {
    grossRate?: number | null;
    netProfit?: number | null;
    invoiceStatus?: string | null;
    paidDate?: string | Date | null;
  } | null;
}

/** A KPI value plus its delta vs the immediately-prior equal window. `deltaPct`
 *  is null when the prior window was zero (no baseline → "—", not ∞%).
 *
 *  `lowSample` is a rendering hint, NOT a correction: the delta math stays exact.
 *  It fires when the CURRENT window is too thin to trust the delta — fewer than 2
 *  loads contributing, OR the current value collapsed to 0 while the prior window
 *  had a real value. That combination is exactly what produces a screaming red
 *  "▼ -100%": one N-day window with cash, the next with ~none (common when the
 *  loadboard data is historical and the trailing window has drifted past it). When
 *  set, the UI should render the delta muted or omit it rather than treat a
 *  low-confidence collapse as a real signal. `deltaPct` is left untouched so callers
 *  that DO want the raw number still have it. */
export interface WindowValue {
  value: number; // cents (or a unit value for ratio metrics, documented per fn)
  prior: number;
  deltaPct: number | null; // signed % change vs prior; null if prior == 0
  lowSample: boolean; // true → current window too thin to trust the delta; UI mutes it
}

/** Effective revenue date for a load: deliveryDate, else createdAt. Returns null
 *  if neither is set (shouldn't happen for a real load, but stay null-safe). */
function revenueDate(l: CockpitLoad): Date | null {
  const d = l.deliveryDate ?? l.createdAt;
  if (!d) return null;
  const dt = new Date(d);
  return isNaN(dt.getTime()) ? null : dt;
}

/** Signed % change, or null when there's no prior baseline to divide by. */
function pctChange(value: number, prior: number): number | null {
  if (prior === 0) return null;
  return ((value - prior) / Math.abs(prior)) * 100;
}

/** Should the UI mute/omit the delta because the CURRENT window is too thin to
 *  trust? True when fewer than 2 loads contributed to the current window, OR the
 *  current value is 0 while the prior window had a real (>0) value — the exact
 *  shape that yields a false "▼ -100%" collapse (e.g. historical loadboard data the
 *  trailing window has drifted past). Does NOT alter deltaPct; it's a render hint. */
function isLowSample(value: number, prior: number, curCount: number): boolean {
  return curCount < 2 || (value === 0 && prior > 0);
}

/**
 * Gross revenue (cents) delivered within the last `days` window, plus the prior
 * equal window and the delta. Anchors on deliveryDate→createdAt. The window is
 * day-granular [today − days + 1, today] inclusive; prior is the day-window
 * immediately before it of equal length.
 */
export function windowRevenue(loads: CockpitLoad[], days: number, now: number = Date.now()): WindowValue {
  const today = dayNumberUTC(new Date(now));
  const curStart = today - days + 1;
  const priorStart = curStart - days;
  let value = 0, prior = 0, curN = 0;
  for (const l of loads) {
    if (!isEarnedLoad(l)) continue;
    const money = operationalMoney(l);
    if (!money) continue; // neither a Confirmed comp nor legacy financials
    const rd = revenueDate(l);
    if (!rd) continue;
    const day = dayNumberUTC(rd);
    if (day >= curStart && day <= today) { value += money.gross; curN += 1; }
    else if (day >= priorStart && day < curStart) prior += money.gross;
  }
  return { value, prior, deltaPct: pctChange(value, prior), lowSample: isLowSample(value, prior, curN) };
}

/**
 * Contribution-margin % over the last `days` window (SUM netProfit / SUM gross),
 * plus the prior window and the delta in **percentage points** (not relative %).
 * `value`/`prior` are whole-number percents (0-100); `deltaPct` here is the raw
 * point difference (value − prior) so the UI can render "▼ 1.8pt". null delta
 * when the prior window had no gross.
 */
export function windowMarginPct(loads: CockpitLoad[], days: number, now: number = Date.now()): WindowValue {
  const today = dayNumberUTC(new Date(now));
  const curStart = today - days + 1;
  const priorStart = curStart - days;
  let curGross = 0, curNet = 0, priorGross = 0, priorNet = 0, curN = 0;
  for (const l of loads) {
    if (isTripExecutedLoad(l)) continue;
    if (!isEarnedLoad(l)) continue;
    const money = operationalMoney(l);
    if (!money) continue; // neither a Confirmed comp nor legacy financials
    const rd = revenueDate(l);
    if (!rd) continue;
    const day = dayNumberUTC(rd);
    if (day >= curStart && day <= today) { curGross += money.gross; curNet += money.net; curN += 1; }
    else if (day >= priorStart && day < curStart) { priorGross += money.gross; priorNet += money.net; }
  }
  const value = curGross > 0 ? (curNet / curGross) * 100 : 0;
  const prior = priorGross > 0 ? (priorNet / priorGross) * 100 : 0;
  // Delta in POINTS, not relative %. null unless BOTH windows have gross — margin
  // over an empty set (curGross=0) is UNDEFINED, not 0%, so comparing the synthetic
  // 0 against a real prior would fabricate a "margin collapsed to 0% ▼20pt" signal.
  // Same both-windows-have-data discipline as windowDSO (which gates on curN+priorN).
  const deltaPct = curGross > 0 && priorGross > 0 ? value - prior : null;
  // lowSample keys on the current-window LOAD count + the collapse shape (synthetic
  // 0% margin while prior was real) — the same false "▼" the delta already suppresses,
  // but exposed to the UI so it can mute the whole tile, not just the number.
  return { value, prior, deltaPct, lowSample: isLowSample(value, prior, curN) };
}

/**
 * DSO proxy (days): mean of (paidDate − deliveryDate) over invoices PAID within
 * the window, vs the prior window. Honest label is "delivery→paid" — we don't
 * have invoicedAt on every legacy row, so this is the delivery-anchored cycle, not
 * a textbook invoice-anchored DSO. `value`/`prior` are whole days; `deltaPct` is
 * the raw day difference (value − prior). null when a window has no paid invoices.
 *
 * "Paid within the window" is keyed on paidDate (when cash arrived), NOT delivery
 * date — DSO measures collection speed for invoices that closed in the period.
 *
 * CANCELLED loads are EXCLUDED (decision): a Paid invoice on a since-Cancelled
 * load represents an anomalous state (cash collected, then the load voided — a
 * refund/reversal almost certainly follows), so its collection cycle is not a
 * clean signal and would poison the DSO mean. Excluding it also keeps ONE rule
 * across windowRevenue/windowMarginPct/windowDSO — a load that's off the books
 * for revenue is off the books for the collection-speed KPI too. Dormant today
 * (prod: 0 Cancelled loads with financials).
 */
export function windowDSO(loads: CockpitLoad[], days: number, now: number = Date.now()): WindowValue {
  const today = dayNumberUTC(new Date(now));
  const curStart = today - days + 1;
  const priorStart = curStart - days;
  let curSum = 0, curN = 0, priorSum = 0, priorN = 0;
  for (const l of loads) {
    const f = l.financials;
    // OWNER RULE (locked): EXCLUDE COD from DSO. A COD load's paidDate is its
    // delivery day (cash at delivery), so its collection cycle is ~0 and would drag
    // the mean days-to-collect below the true figure for BILL invoices — the same
    // fake-same-day-payment poison the AR agent's paid-history exclusion avoids.
    if (!f || f.invoiceStatus !== "Paid" || !f.paidDate || !countsForMoney(l) || isDriverCollectionMethod(l.paymentMethod)) continue;
    const paid = new Date(f.paidDate);
    if (isNaN(paid.getTime())) continue;
    const rd = revenueDate(l); // deliveryDate→createdAt anchor
    if (!rd) continue;
    const cycle = dayNumberUTC(paid) - dayNumberUTC(rd);
    if (cycle < 0) continue; // paid-before-delivered = bad data, skip don't poison
    const paidDay = dayNumberUTC(paid);
    if (paidDay >= curStart && paidDay <= today) { curSum += cycle; curN += 1; }
    else if (paidDay >= priorStart && paidDay < curStart) { priorSum += cycle; priorN += 1; }
  }
  const value = curN > 0 ? curSum / curN : 0;
  const prior = priorN > 0 ? priorSum / priorN : 0;
  const deltaPct = priorN > 0 && curN > 0 ? value - prior : null; // raw day diff
  // curN here is the count of PAID invoices that closed in the current window — a
  // 1-invoice DSO is as noisy as a 1-load revenue window, so the same <2 gate applies.
  return { value, prior, deltaPct, lowSample: isLowSample(value, prior, curN) };
}

export interface BookedForward {
  cents: number; // gross of not-yet-delivered loads (Pending/InTransit)
  count: number;
}

/**
 * Booked-forward pipeline: gross + count of loads still in flight
 * (Pending/InTransit) — the revenue committed but not yet delivered. Unlike the
 * windowed metrics this is a forward snapshot, not a trailing window, so it has
 * no delta. Cents.
 */
export function bookedForward(loads: CockpitLoad[]): BookedForward {
  let cents = 0, count = 0;
  for (const l of loads) {
    if (l.status === "Pending" || l.status === "InTransit") {
      cents += operationalMoney(l)?.gross ?? 0;
      count += 1;
    }
  }
  return { cents, count };
}

/**
 * Weekly series for a Zone-1 sparkline: `weeks` trailing ISO-week buckets (oldest
 * → newest), one number per week. `pick` chooses the per-week value from that
 * week's accumulated {gross, net, count}. Weeks with no loads emit 0 (gross/net)
 * or 0 (margin — no gross → 0%, a flat point, never NaN), so the sparkline has no
 * gaps. Buckets on the delivery→createdAt revenue date, same as windowRevenue.
 *
 * Used for the Revenue and Margin% tiles. (DSO's series would key on paidDate and
 * is lower-value as a thumbnail, so the DSO tile ships delta-only — see the spec's
 * "AR-balance sparkline" cut for the same no-fake-series discipline.)
 */
export function weeklySeries(
  loads: CockpitLoad[],
  weeks: number,
  pick: "gross" | "margin",
  now: number = Date.now()
): number[] {
  const today = dayNumberUTC(new Date(now));
  // Monday-of-this-week day number, matching the revenue API's Monday-start weeks.
  const dow = new Date(now).getUTCDay(); // 0=Sun..6=Sat
  const back = (dow + 6) % 7; // days since Monday
  const thisMonday = today - back;
  const firstMonday = thisMonday - (weeks - 1) * 7;
  const buckets = Array.from({ length: weeks }, () => ({ gross: 0, net: 0 }));
  for (const l of loads) {
    if (pick === "margin" && isTripExecutedLoad(l)) continue;
    if (!isEarnedLoad(l)) continue;
    const money = operationalMoney(l);
    if (!money) continue; // neither a Confirmed comp nor legacy financials
    const rd = revenueDate(l);
    if (!rd) continue;
    const day = dayNumberUTC(rd);
    if (day < firstMonday || day > today) continue;
    const idx = Math.floor((day - firstMonday) / 7);
    if (idx < 0 || idx >= weeks) continue;
    buckets[idx].gross += money.gross;
    buckets[idx].net += money.net;
  }
  return buckets.map((b) =>
    pick === "gross" ? b.gross : b.gross > 0 ? (b.net / b.gross) * 100 : 0
  );
}
