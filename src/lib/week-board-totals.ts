/**
 * Dispatch WEEK BOARD (Phase W) money rollups — extracted from
 * dispatch-week-board.tsx so the lane/day/week totals math is unit-testable
 * (mirrors the loadsFooterTotals pattern in statement.ts: one pure reduce
 * both the on-screen renderer and its tests read, so they can never drift).
 *
 * Money-grain rule (P6): every gross/driverPay/net figure here reads through
 * the shared `operationalMoney` (load-money.ts) rather than `financials`
 * directly — a split Order's source Load still carries the FULL original
 * gross in legacy Financials while the new split Load has none, so a direct
 * field read double-counts the source and zeroes the split.
 */
import { isDriverCollectionMethod } from "@/lib/collection-method";
import { operationalMoney, type MoneyBearingLoad } from "@/lib/load-money";

export interface LaneTotals {
  gross: number;
  count: number;
  bill: number;
  cod: number;
  cut: number;
  pay: number;
}

export const EMPTY_LANE_TOTALS: LaneTotals = { gross: 0, count: 0, bill: 0, cod: 0, cut: 0, pay: 0 };

export interface WeekBoardLoad extends MoneyBearingLoad {
  id: string;
  driverId?: string | null;
  paymentTerms?: string | null;
  /** The authoritative Bill/COD flag (the column the drawer edits and the
   *  server keys AR exclusion off) — the lane tally MUST read this, matching
   *  the card badge, never the paymentTerms string (D-2026-0719-47: the two
   *  disagreeing on one screen is the exact half-fixed state to avoid). */
  paymentMethod?: string | null;
}

export interface WeekBoardTotals {
  lane: Map<string, LaneTotals>;
  day: number[]; // per-day gross, 7 entries
  dayCount: number[]; // per-day load count, 7 entries
  grand: number; // week-wide gross
}

/**
 * Rollups for the week board: per-lane rail totals (gross/cut/pay + bill-vs-
 * COD counts), per-day footer gross + load count, and the weekly grand total
 * — all derived from each load's canonical operational money (Confirmed
 * LoadCompensation when present, legacy Financials otherwise). A load with
 * neither contributes 0, matching the board's pre-existing "sum stored cents,
 * missing money is $0" semantics (never a thrown error on a UI money surface).
 */
export function weekBoardTotals(
  weekLoads: Array<{ load: WeekBoardLoad; dayIdx: number }>,
  unassignedKey: string
): WeekBoardTotals {
  const lane = new Map<string, LaneTotals>();
  const day: number[] = Array.from({ length: 7 }, () => 0);
  const dayCount: number[] = Array.from({ length: 7 }, () => 0);
  let grand = 0;
  for (const { load, dayIdx } of weekLoads) {
    const key = load.driverId ?? unassignedKey;
    const t = lane.get(key) ?? { ...EMPTY_LANE_TOTALS };
    const money = operationalMoney(load);
    const gross = money?.gross ?? 0;
    t.gross += gross;
    t.count += 1;
    // Same source of truth as the card badge: the paymentMethod COLUMN, not a
    // paymentTerms string sniff — a load whose terms say "COD" but whose method
    // the operator set to BILL counts as billed, exactly as its badge shows.
    if (isDriverCollectionMethod(load.paymentMethod)) t.cod += 1;
    else t.bill += 1;
    t.cut += money?.net ?? 0;
    t.pay += money?.driverPay ?? 0;
    lane.set(key, t);
    day[dayIdx] += gross;
    dayCount[dayIdx] += 1;
    grand += gross;
  }
  return { lane, day, dayCount, grand };
}
