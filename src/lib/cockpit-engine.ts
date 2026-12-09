/**
 * Cockpit profit-engine derivations (P-DASH.2, Zone 4): who and what produces the
 * money — driver scorecard, top brokers + concentration, top lanes, per-car
 * economics. Pure functions over the loads array the dashboard already holds; NO
 * new backend, NO schema. Money is integer CENTS throughout (AGENTS.md); callers
 * format with formatUSD at the edge.
 *
 * Scope rule: operational aggregations prefer a confirmed LoadCompensation and
 * fall back to legacy Financials only during compatibility. This prevents one
 * Order gross from being repeated on every split Load. "Realized" margin% is
 * netProfit/grossRate (contribution, gross−driverPay). $/car uses
 * vehicleCount (a real Int, default 1) — our honest car-haul substitute for the
 * impossible-without-miles RPM.
 */

export interface EngineLoad {
  id?: string | null;
  tripId?: string | null;
  equipmentSource?: "trip" | "driver" | null;
  driverId?: string | null;
  driver?: { id: string; name: string } | null;
  customerName?: string | null;
  origin?: string | null;
  destination?: string | null;
  vehicleCount?: number | null;
  status?: string | null;
  pickupDate?: string | Date | null;
  deliveryDate?: string | Date | null;
  createdAt?: string | Date | null;
  financials?: {
    grossRate?: number | null;
    netProfit?: number | null;
    driverPay?: number | null;
  } | null;
  compensation?: {
    allocatedGrossCents?: number | null;
    driverPayCents?: number | null;
    netProfitCents?: number | null;
    allocationStatus?: string | null;
  } | null;
}

import { dayNumberUTC } from "./date-utils";
import { operationalMoney, type OperationalMoney } from "./load-money";
import { isTripExecutedLoad } from "./trips/execution-scope";

/** Safe Date parse → the shared whole-day UTC index, or null. Using dayNumberUTC
 *  (not a raw ms/DAY floor) keeps these ops/strategy date comparisons on the SAME
 *  day-granular authority as the AR cron / revenue buckets / DSO, so a "past
 *  pickup" or "this week" boundary here can never disagree with them. */
function toDay(v: string | Date | null | undefined): number | null {
  if (!v) return null;
  const d = new Date(v);
  return isNaN(d.getTime()) ? null : dayNumberUTC(d);
}

// operationalMoney now lives in the zero-server-import `load-money.ts` (client
// components import it directly); re-exported here so existing callers of
// cockpit-engine keep working unchanged.
export { operationalMoney, type OperationalMoney };

// ─── Driver scorecard ───

export interface DriverRow {
  driverId: string;
  name: string;
  loads: number;
  cars: number; // Σ vehicleCount
  grossCents: number;
  driverPayCents: number;
  marginCents: number; // Σ netProfit (contribution)
  realizedMarginPct: number | null; // marginCents / grossCents (null if no gross)
}

/**
 * Per-driver totals over loads WITH a driver + financials. Ranked by margin
 * contribution (the spec's default — who actually moves the P&L, not just revenue).
 * Unassigned loads (no driverId) are excluded — they belong to the dispatch
 * triage, not the driver scorecard.
 */
export function driverScorecard(loads: EngineLoad[]): DriverRow[] {
  const map = new Map<string, DriverRow>();
  for (const l of loads) {
    if (isTripExecutedLoad(l)) continue;
    const id = l.driverId;
    const money = operationalMoney(l);
    if (!id || !money) continue;
    const name = l.driver?.name?.trim() || "Unknown driver";
    const row = map.get(id) ?? { driverId: id, name, loads: 0, cars: 0, grossCents: 0, driverPayCents: 0, marginCents: 0, realizedMarginPct: null };
    row.loads += 1;
    row.cars += l.vehicleCount ?? 1;
    row.grossCents += money.gross;
    row.driverPayCents += money.driverPay;
    row.marginCents += money.net;
    map.set(id, row);
  }
  const rows = [...map.values()].map((r) => ({
    ...r,
    realizedMarginPct: r.grossCents > 0 ? (r.marginCents / r.grossCents) * 100 : null,
  }));
  return rows.sort((a, b) => b.marginCents - a.marginCents);
}

// ─── Top brokers + concentration ───

export interface BrokerRow {
  name: string;
  loads: number;
  grossCents: number;
  marginCents: number;
}

export interface TopBrokers {
  rows: BrokerRow[]; // top `limit`, revenue-desc, with an "Other" bucket appended if truncated
  totalGrossCents: number; // across ALL brokers (the concentration denominator)
  topSharePct: number | null; // biggest single broker's % of total gross (null if no gross)
  concentrated: boolean; // topSharePct > 30 — the dangerous-dependency flag
}

/**
 * Brokers grouped by customerName (the same dedup key the Customer table uses),
 * ranked by gross revenue, top `limit` kept with the rest folded into "Other".
 * Concentration = the largest single broker's share of total gross; >30% flags a
 * dangerous one-broker dependency (the spec's red-top-bar rule).
 */
export function topBrokers(loads: EngineLoad[], limit = 8): TopBrokers {
  const map = new Map<string, BrokerRow>();
  let totalGrossCents = 0;
  for (const l of loads) {
    if (isTripExecutedLoad(l)) continue;
    const money = operationalMoney(l);
    if (!money) continue;
    const name = l.customerName?.trim() || "Unknown";
    const g = money.gross;
    totalGrossCents += g;
    const row = map.get(name) ?? { name, loads: 0, grossCents: 0, marginCents: 0 };
    row.loads += 1;
    row.grossCents += g;
    row.marginCents += money.net;
    map.set(name, row);
  }
  const sorted = [...map.values()].sort((a, b) => b.grossCents - a.grossCents);
  const topShareCents = sorted[0]?.grossCents ?? 0;
  const topSharePct = totalGrossCents > 0 ? (topShareCents / totalGrossCents) * 100 : null;

  // Keep the top `limit`; fold the rest into a single "Other" row so the chart
  // stays readable but the totals still add up.
  const rows = sorted.slice(0, limit);
  const rest = sorted.slice(limit);
  if (rest.length > 0) {
    rows.push({
      name: `Other (${rest.length})`,
      loads: rest.reduce((s, r) => s + r.loads, 0),
      grossCents: rest.reduce((s, r) => s + r.grossCents, 0),
      marginCents: rest.reduce((s, r) => s + r.marginCents, 0),
    });
  }
  return { rows, totalGrossCents, topSharePct, concentrated: (topSharePct ?? 0) > 30 };
}

// ─── Top lanes ───

export interface LaneRow {
  key: string; // "Origin → Destination" (display)
  loads: number;
  cars: number;
  grossCents: number;
  marginCents: number;
  marginPerCarCents: number | null;
}

/**
 * Lanes grouped by a normalized (origin, destination) key — case/whitespace
 * folded so "Dallas, TX " and "dallas, tx" don't split a lane. Ranked by total
 * margin contribution. No RPM (no miles); margin/car via vehicleCount is the
 * car-haul yardstick. Loads missing origin or destination are skipped.
 */
export function topLanes(loads: EngineLoad[], limit = 8): LaneRow[] {
  const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");
  const map = new Map<string, LaneRow & { _o: string; _d: string }>();
  for (const l of loads) {
    if (isTripExecutedLoad(l)) continue;
    const money = operationalMoney(l);
    if (!money || !l.origin?.trim() || !l.destination?.trim()) continue;
    const key = `${norm(l.origin)}→${norm(l.destination)}`;
    const row = map.get(key) ?? {
      key, _o: l.origin.trim(), _d: l.destination.trim(), loads: 0, cars: 0, grossCents: 0, marginCents: 0, marginPerCarCents: null,
    };
    row.loads += 1;
    row.cars += l.vehicleCount ?? 1;
    row.grossCents += money.gross;
    row.marginCents += money.net;
    map.set(key, row);
  }
  return [...map.values()]
    .map((r) => ({
      key: `${r._o} → ${r._d}`,
      loads: r.loads, cars: r.cars, grossCents: r.grossCents, marginCents: r.marginCents,
      marginPerCarCents: r.cars > 0 ? Math.round(r.marginCents / r.cars) : null,
    }))
    .sort((a, b) => b.marginCents - a.marginCents)
    .slice(0, limit);
}

// ─── Per-car economics ───

export interface PerCarEconomics {
  loads: number; // loads with financials
  cars: number; // Σ vehicleCount
  grossPerCarCents: number | null; // Σ gross / Σ cars (the rate yardstick brokers negotiate)
  carsPerLoad: number | null; // Σ cars / loads (trailer fill)
  marginPerCarCents: number | null; // Σ margin / Σ cars
}

/**
 * Fleet-wide per-car economics: $/car (the rate brokers negotiate), cars/load
 * (trailer fill — half-empty trailers bleed capacity), margin/car. Σ over loads
 * with financials; cars from vehicleCount. Our honest substitute for RPM.
 */
export function perCarEconomics(loads: EngineLoad[]): PerCarEconomics {
  let n = 0, cars = 0, gross = 0, margin = 0;
  for (const l of loads) {
    if (isTripExecutedLoad(l)) continue;
    const money = operationalMoney(l);
    if (!money) continue;
    n += 1;
    cars += l.vehicleCount ?? 1;
    gross += money.gross;
    margin += money.net;
  }
  return {
    loads: n,
    cars,
    grossPerCarCents: cars > 0 ? Math.round(gross / cars) : null,
    carsPerLoad: n > 0 ? cars / n : null,
    marginPerCarCents: cars > 0 ? Math.round(margin / cars) : null,
  };
}

// ─── Zone 5: fleet & ops pulse ───

export interface DispatchPulse {
  pending: number;
  inTransit: number;
  delivered: number;
  unassigned: number; // active (Pending/InTransit) loads with no driver
  pastPickup: number; // Pending with a pickupDate in the past
  pastDelivery: number; // InTransit with a deliveryDate in the past
}

/**
 * A glanceable dispatch summary (NOT a second board — the full board is /dispatch).
 * Status counts + the exception counts a dispatcher acts on first: unassigned
 * active loads, overdue pickups, overdue deliveries. Date math is "entered dates,
 * not GPS" — the UI says so. now defaults to Date.now() (injectable for tests).
 */
export function dispatchPulse(loads: EngineLoad[], now: number = Date.now()): DispatchPulse {
  const today = dayNumberUTC(new Date(now));
  const p: DispatchPulse = { pending: 0, inTransit: 0, delivered: 0, unassigned: 0, pastPickup: 0, pastDelivery: 0 };
  for (const l of loads) {
    const s = l.status;
    if (s === "Pending") p.pending += 1;
    else if (s === "InTransit") p.inTransit += 1;
    else if (s === "Delivered") p.delivered += 1;
    const active = s === "Pending" || s === "InTransit";
    if (active && !l.driverId) p.unassigned += 1;
    if (s === "Pending") {
      const pu = toDay(l.pickupDate);
      if (pu != null && pu < today) p.pastPickup += 1;
    }
    if (s === "InTransit") {
      const dl = toDay(l.deliveryDate);
      if (dl != null && dl < today) p.pastDelivery += 1;
    }
  }
  return p;
}

// ─── Dispatch triage (P-DISPATCH.1): the urgency + view predicates the dispatch
// table reads. All pure over the loads payload, day-granular via dayNumberUTC. ───

export type Urgency = "late" | "at-risk" | "none";

/**
 * A load's operational urgency, computed from dates × assignment × status (never
 * a stored/painted flag, so it self-updates as the clock moves):
 *   late    = an active load already past its window — a Pending load whose pickup
 *             day has passed, OR an InTransit load past its delivery day. The fires.
 *   at-risk = a Pending, UNASSIGNED load whose pickup is today or tomorrow — the
 *             silent killer (empty truck + clock ticking).
 *   none    = everything else (assigned-and-on-time, delivered, cancelled).
 * Drives the row's left accent bar + the relative-date colour.
 */
export function loadUrgency(l: EngineLoad, now: number = Date.now()): Urgency {
  const today = dayNumberUTC(new Date(now));
  if (l.status === "Pending") {
    const pu = toDay(l.pickupDate);
    if (pu != null && pu < today) return "late";
    if (!l.driverId && pu != null && pu - today >= 0 && pu - today <= 1) return "at-risk";
  }
  if (l.status === "InTransit") {
    const dl = toDay(l.deliveryDate);
    if (dl != null && dl < today) return "late";
  }
  return "none";
}

/**
 * RPM — revenue per loaded mile, in integer CENTS-per-mile, or null when miles
 * aren't recorded (distanceMiles null/0). grossRate is cents; dividing by miles
 * keeps it cents/mi, formatted with formatUSD at the edge. The honest car-haul rate
 * yardstick WHEN miles exist; we never fabricate it from an estimate. (Deadhead /
 * loaded-vs-empty ratio stay out of reach — origins are free-text, ungeocoded.)
 */
export function rpmCents(grossRateCents: number | null | undefined, distanceMiles: number | null | undefined): number | null {
  const g = grossRateCents ?? 0;
  const mi = distanceMiles ?? 0;
  if (mi <= 0 || g <= 0) return null;
  return Math.round(g / mi);
}

export type DispatchView = "unassigned" | "inTransit" | "delivered" | "all";

/** Does a load belong in a given triage view? The single predicate the table's
 *  tab filter + the tab counts both read (and the board uses the SAME predicate),
 *  so a count can never disagree with what the tab shows. The tab set is shared by
 *  the Table and Board views: Unassigned → In Transit → Delivered → All.
 *  (Urgency — late / at-risk — is still computed per-load for the accent bar via
 *  loadUrgency; it's a row/card SIGNAL, no longer its own tab.) */
export function inDispatchView(l: EngineLoad, view: DispatchView, _now: number = Date.now()): boolean {
  switch (view) {
    case "all":
      return true;
    case "unassigned":
      // Active (Pending/InTransit) loads with no driver — the to-do list.
      return (l.status === "Pending" || l.status === "InTransit") && !l.driverId;
    case "inTransit":
      return l.status === "InTransit";
    case "delivered":
      return l.status === "Delivered";
  }
}

/** The triage counts the tab strip shows, one pass over the loads. */
export function dispatchViewCounts(loads: EngineLoad[], now: number = Date.now()): Record<DispatchView, number> {
  const c: Record<DispatchView, number> = { unassigned: 0, inTransit: 0, delivered: 0, all: 0 };
  for (const l of loads) {
    c.all += 1;
    if (inDispatchView(l, "unassigned", now)) c.unassigned += 1;
    if (inDispatchView(l, "inTransit", now)) c.inTransit += 1;
    if (inDispatchView(l, "delivered", now)) c.delivered += 1;
  }
  return c;
}

export interface CellWindow<T> {
  cards: T[];
  hidden: number;
}

/**
 * Newest-first window for a board cell (status × driver lane). The board is an
 * operational surface, not the system of record: with a year of history one
 * Delivered lane can hold hundreds of cards, blowing up the DOM and burying the
 * drag targets. Each cell renders only the `cap` newest by pickup date and
 * reports how many older cards it hid — those stay reachable in Table view.
 * Undated cards sort as epoch 0 (oldest), so they hide first.
 */
export function windowCellCards<T extends { pickupDate: string | null }>(
  cards: T[],
  cap: number
): CellWindow<T> {
  const sorted = [...cards].sort(
    (a, b) =>
      (b.pickupDate ? Date.parse(b.pickupDate) : 0) -
      (a.pickupDate ? Date.parse(a.pickupDate) : 0)
  );
  return { cards: sorted.slice(0, cap), hidden: Math.max(0, sorted.length - cap) };
}

export interface FleetRow {
  driverId: string;
  name: string;
  loads: number; // delivered in the window
  cars: number;
  idle: boolean; // active driver with 0 delivered loads in the window
}

/**
 * Loads-per-driver delivered in the last `days` (default 7 = this week), plus
 * idle drivers (an active driver with 0 delivered loads in the window) surfaced as
 * zero rows at the bottom — idle trucks are the most expensive thing the owner
 * owns. `activeDrivers` is the roster (id+name+status) so an idle driver who
 * hauled nothing still appears. Caveat (UI): a truck mid-multi-day-haul can read
 * idle for a week; pair with cycle time.
 */
export function fleetUtilization(
  loads: EngineLoad[],
  activeDrivers: Array<{ id: string; name: string; status?: string | null }>,
  days = 7,
  now: number = Date.now()
): FleetRow[] {
  const today = dayNumberUTC(new Date(now));
  const since = today - days + 1;
  const counts = new Map<string, { loads: number; cars: number }>();
  for (const l of loads) {
    if (l.status !== "Delivered" || !l.driverId) continue;
    // Window strictly on the ACTUAL delivery date. A Delivered load with no
    // deliveryDate is NOT credited to the week (substituting a stale createdAt
    // could exclude a just-delivered load and surface its driver as a false idle).
    const dl = toDay(l.deliveryDate);
    if (dl == null || dl < since) continue;
    const c = counts.get(l.driverId) ?? { loads: 0, cars: 0 };
    c.loads += 1;
    c.cars += l.vehicleCount ?? 1;
    counts.set(l.driverId, c);
  }
  const rows: FleetRow[] = activeDrivers
    .filter((d) => (d.status ?? "Active") === "Active")
    .map((d) => {
      const c = counts.get(d.id) ?? { loads: 0, cars: 0 };
      return { driverId: d.id, name: d.name, loads: c.loads, cars: c.cars, idle: c.loads === 0 };
    });
  // Busy drivers first (desc), idle drivers fall to the bottom (the action items).
  return rows.sort((a, b) => b.loads - a.loads || a.name.localeCompare(b.name));
}

// ─── Zone 6: strategy & exceptions ───

export interface CycleHistogram {
  median: number | null; // median days pickup→delivery (null if none)
  buckets: Array<{ label: string; count: number }>; // 0-1 / 2-3 / 4-7 / 8+ days
  longTail: number; // count in the 8+ bucket (the chase-list)
}

/**
 * Load cycle time (deliveryDate − pickupDate) over delivered loads with both
 * dates — median + a 0-1/2-3/4-7/8+ day histogram. Entered-date math, NOT ELD
 * actuals (no detention/HOS truth); the UI labels it as such. The 8+ bucket is the
 * chase-list a median alone hides.
 */
export function cycleTimeHistogram(loads: EngineLoad[]): CycleHistogram {
  const days: number[] = [];
  for (const l of loads) {
    if (l.status !== "Delivered") continue;
    const pu = toDay(l.pickupDate);
    const dl = toDay(l.deliveryDate);
    if (pu == null || dl == null) continue;
    const d = dl - pu; // whole-day span, same UTC-day authority as everything else
    if (d < 0) continue; // delivered-before-picked-up = bad data
    days.push(d);
  }
  const buckets = [
    { label: "0–1d", count: 0 },
    { label: "2–3d", count: 0 },
    { label: "4–7d", count: 0 },
    { label: "8+d", count: 0 },
  ];
  for (const d of days) {
    if (d <= 1) buckets[0].count += 1;
    else if (d <= 3) buckets[1].count += 1;
    else if (d <= 7) buckets[2].count += 1;
    else buckets[3].count += 1;
  }
  let median: number | null = null;
  if (days.length > 0) {
    const sorted = [...days].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  }
  return { median, buckets, longTail: buckets[3].count };
}

export interface NewVsRepeat {
  newRevenueCents: number; // revenue from brokers whose FIRST load is in the window
  repeatRevenueCents: number;
  newBrokers: number; // distinct brokers acquired in the window
}

/**
 * New-vs-repeat broker revenue in the last `days`. A broker is "new" if its
 * earliest-ever load (by createdAt) falls inside the window; its in-window revenue
 * counts as new, everyone else's as repeat. The leading growth pulse for 5→50
 * (repeat alone caps you). Keys brokers by the normalized name.
 */
export function newVsRepeat(loads: EngineLoad[], days = 30, now: number = Date.now()): NewVsRepeat {
  const today = dayNumberUTC(new Date(now));
  const since = today - days + 1;
  const norm = (s?: string | null) => s?.trim() || "Unknown";
  // First-ever createdAt day per broker (across ALL loads).
  const firstDay = new Map<string, number>();
  for (const l of loads) {
    const day = toDay(l.createdAt);
    if (day == null) continue;
    const k = norm(l.customerName);
    const cur = firstDay.get(k);
    if (cur == null || day < cur) firstDay.set(k, day);
  }
  let newRev = 0, repeatRev = 0;
  const newSet = new Set<string>();
  for (const l of loads) {
    const money = operationalMoney(l);
    if (!money) continue; // neither a Confirmed comp nor legacy financials
    const day = toDay(l.createdAt);
    if (day == null) continue;
    if (day < since) continue; // only in-window revenue
    const k = norm(l.customerName);
    const isNew = (firstDay.get(k) ?? Infinity) >= since;
    if (isNew) { newRev += money.gross; newSet.add(k); } else { repeatRev += money.gross; }
  }
  return { newRevenueCents: newRev, repeatRevenueCents: repeatRev, newBrokers: newSet.size };
}
