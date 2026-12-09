/**
 * Dispatch week-board rollup tests. weekBoardTotals is the pure extraction
 * (mirrors statement.ts's loadsFooterTotals pattern) backing the board's
 * lane rail / per-day footer / weekly grand total — the same math the board
 * component renders, so a regression here fails a fast unit test instead of
 * only surfacing on a live screenshot.
 *
 * Money-grain regression (P6): a split Order's source Load keeps the FULL
 * original gross in legacy Financials while the new split Load has NO
 * Financials row at all, carrying only a Confirmed LoadCompensation with its
 * allocated share. weekBoardTotals must sum the ALLOCATED money via
 * operationalMoney, never the source's stale full-order financials.
 */
import { describe, it, expect } from "vitest";
import { weekBoardTotals, EMPTY_LANE_TOTALS, type WeekBoardLoad } from "@/lib/week-board-totals";

const UNASSIGNED = "unassigned";

function cell(load: WeekBoardLoad, dayIdx: number) {
  return { load, dayIdx };
}

describe("weekBoardTotals", () => {
  it("sums gross/cut/pay per lane and per day from legacy financials", () => {
    const a: WeekBoardLoad = {
      id: "a",
      driverId: "d1",
      paymentTerms: null,
      financials: { grossRate: 100_00, netProfit: 30_00, driverPay: 60_00 },
    };
    const b: WeekBoardLoad = {
      id: "b",
      driverId: "d1",
      paymentTerms: "COD",
      // The COD tally reads the paymentMethod COLUMN (same source as the card
      // badge, D-2026-0719-47) — the terms string above is deliberately kept to
      // prove it no longer drives the count on its own.
      paymentMethod: "COD",
      financials: { grossRate: 50_00, netProfit: 10_00, driverPay: 30_00 },
    };
    const totals = weekBoardTotals([cell(a, 0), cell(b, 1)], UNASSIGNED);
    const lane = totals.lane.get("d1") ?? EMPTY_LANE_TOTALS;
    expect(lane.gross).toBe(150_00);
    expect(lane.cut).toBe(40_00);
    expect(lane.pay).toBe(90_00);
    expect(lane.count).toBe(2);
    expect(lane.bill).toBe(1);
    expect(lane.cod).toBe(1);
    expect(totals.day[0]).toBe(100_00);
    expect(totals.day[1]).toBe(50_00);
    expect(totals.grand).toBe(150_00);
  });

  it("COD-looking terms with method BILL counts as billed — the tally tracks the column, not the string (D-2026-0719-47)", () => {
    // The live prod case: load 17fordf150 had paymentTerms "COD" but the
    // operator set paymentMethod BILL — badge and tally must both say Bill.
    const flipped: WeekBoardLoad = {
      id: "flip",
      driverId: "d1",
      paymentTerms: "COD",
      paymentMethod: "BILL",
      financials: { grossRate: 10_00 },
    };
    const totals = weekBoardTotals([cell(flipped, 0)], UNASSIGNED);
    const lane = totals.lane.get("d1") ?? EMPTY_LANE_TOTALS;
    expect(lane.bill).toBe(1);
    expect(lane.cod).toBe(0);
  });

  it("a load with neither Confirmed comp nor financials contributes $0 (never throws on a UI surface)", () => {
    const noMoney: WeekBoardLoad = { id: "x", driverId: "d1", paymentTerms: null, financials: null };
    const totals = weekBoardTotals([cell(noMoney, 0)], UNASSIGNED);
    expect(totals.grand).toBe(0);
    expect(totals.lane.get("d1")?.count).toBe(1);
  });

  it("routes an unassigned load's money into the UNASSIGNED lane key", () => {
    const l: WeekBoardLoad = { id: "u", driverId: null, paymentTerms: null, financials: { grossRate: 20_00 } };
    const totals = weekBoardTotals([cell(l, 2)], UNASSIGNED);
    expect(totals.lane.get(UNASSIGNED)?.gross).toBe(20_00);
    expect(totals.day[2]).toBe(20_00);
  });

  // P6 split-Order regression — the defect this PR fixes.
  it("sums the ALLOCATED gross/pay/net for a split Order's load pair, not full-order + $0", () => {
    const source: WeekBoardLoad = {
      id: "source",
      driverId: "d1",
      paymentTerms: null,
      financials: { grossRate: 100_00, netProfit: 30_00, driverPay: 70_00 }, // stale FULL original order money
      compensation: {
        allocatedGrossCents: 40_00,
        driverPayCents: 28_00,
        netProfitCents: 12_00,
        allocationStatus: "Confirmed",
      },
    };
    const split: WeekBoardLoad = {
      id: "split",
      driverId: "d2",
      paymentTerms: null,
      financials: null, // the new split Load has NO Financials row at all
      compensation: {
        allocatedGrossCents: 60_00,
        driverPayCents: 42_00,
        netProfitCents: 18_00,
        allocationStatus: "Confirmed",
      },
    };
    const totals = weekBoardTotals([cell(source, 0), cell(split, 0)], UNASSIGNED);
    expect(totals.lane.get("d1")?.gross).toBe(40_00); // allocated, not the full 100_00
    expect(totals.lane.get("d2")?.gross).toBe(60_00); // allocated, not $0
    expect(totals.day[0]).toBe(100_00); // 40_00 + 60_00 = the real order total
    expect(totals.grand).toBe(100_00); // never 100_00 + 0, never 200_00 (double count)
    expect(totals.lane.get("d1")?.pay).toBe(28_00);
    expect(totals.lane.get("d2")?.pay).toBe(42_00);
  });
});
