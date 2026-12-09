/**
 * Canonical per-Load operational money grain (P6). Pure, zero-server-import
 * module (C-8): every client-side metric surface (cockpit tiles, dashboard
 * KPIs, the dispatch week board) that sums a load's gross/driverPay/net MUST
 * read through `operationalMoney` rather than reaching into `load.financials`
 * directly — after a split Order, the source Load's legacy Financials row
 * still carries the FULL original order gross while the new split Load has
 * NO Financials row at all, so a direct `financials.grossRate` read
 * double-counts the source and zeroes the split.
 *
 * Server truth for the same rule lives in report-run.ts (toReportRow) and
 * report-aggregate.ts's SQL CASE; this module is the client-safe mirror so
 * every "use client" consumer agrees with the server on which money is real.
 *
 * This file must import NOTHING that transitively pulls in `db`/`with-org`/
 * `qbo`/`pg` (money.ts and date-utils.ts are both already client-safe) — a
 * violation breaks `next build` with "Can't resolve 'dns'/'fs'" even though
 * tsc/vitest stay green.
 */
import { MoneyError } from "./money";

/** The subset of a Load's money-bearing fields `operationalMoney` reads.
 *  Callers' own load types (EngineLoad, CockpitLoad, LoadLike, the week-board
 *  Load) should be structurally compatible with this — no import cycle back
 *  to this module is required, TypeScript's structural typing covers it. */
export interface MoneyBearingLoad {
  id?: string | null;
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

export interface OperationalMoney {
  gross: number;
  driverPay: number;
  net: number;
}

/**
 * Confirmed per-Load money is canonical after P6. Legacy Financials remains a
 * rollback-floor fallback for one-Load Orders until the contract migration.
 * Returns null when a load has NEITHER a Confirmed LoadCompensation NOR a
 * Financials row (nothing to aggregate) — callers skip/exclude, matching each
 * surface's pre-existing null semantics.
 *
 * Throws MoneyError when a Confirmed comp arrives with a null money column:
 * the DB marks those columns NOT NULL, so a null here means corruption or a
 * partial write. Silently coalescing to 0 would understate real revenue/
 * margin (C-5: never mask garbage money) — this has always been the behavior
 * for cockpit-engine callers; extending it to every other consumer is the
 * point of this extraction.
 */
export function operationalMoney(load: MoneyBearingLoad): OperationalMoney | null {
  if (load.compensation?.allocationStatus === "Confirmed") {
    const { allocatedGrossCents, driverPayCents, netProfitCents } = load.compensation;
    if (allocatedGrossCents == null || driverPayCents == null || netProfitCents == null) {
      throw new MoneyError(
        `load-money: Confirmed LoadCompensation has null money for load ${load.id ?? "(unknown)"}: ` +
          `gross=${allocatedGrossCents}, driverPay=${driverPayCents}, net=${netProfitCents}`
      );
    }
    return { gross: allocatedGrossCents, driverPay: driverPayCents, net: netProfitCents };
  }
  if (!load.financials) return null;
  return {
    gross: load.financials.grossRate ?? 0,
    driverPay: load.financials.driverPay ?? 0,
    net: load.financials.netProfit ?? 0,
  };
}
