/**
 * P0-1 — settled-load edit guard (financial-architecture-audit §2).
 *
 * Pure-predicate tests: the guard blocks a MONEY-affecting edit on a load that
 * was already settled on a statement, and lets non-money edits (and any edit on
 * an unsettled load) through. Mirrors the plain describe/it style of
 * money.test.ts / settlement.test.ts.
 */
import { describe, it, expect } from "vitest";
import {
  decideSettledLoadEdit,
  isLoadSettled,
  patchTouchesSettledMoney,
} from "./load-settlement-guard";

const settledByStamp = { settledOnSettlementId: "stmt_123", hasLoadSettlementLine: false, hasSettledTripMembership: false };
const settledByLine = { settledOnSettlementId: null, hasLoadSettlementLine: true, hasSettledTripMembership: false };
const settledByTrip = { settledOnSettlementId: null, hasLoadSettlementLine: false, hasSettledTripMembership: true };
const unsettled = { settledOnSettlementId: null, hasLoadSettlementLine: false, hasSettledTripMembership: false };

describe("isLoadSettled", () => {
  it("settled when settledOnSettlementId is set", () => {
    expect(isLoadSettled(settledByStamp)).toBe(true);
  });

  it("treats active membership in a settled Trip as payroll history", () => {
    expect(isLoadSettled(settledByTrip)).toBe(true);
  });
  it("settled when a kind='load' SettlementLine exists (draft-line signal)", () => {
    expect(isLoadSettled(settledByLine)).toBe(true);
  });
  it("not settled when neither signal is present", () => {
    expect(isLoadSettled(unsettled)).toBe(false);
  });
});

describe("patchTouchesSettledMoney", () => {
  it("true when driverId is present (reassign)", () => {
    expect(patchTouchesSettledMoney({ driverId: "drv2" })).toBe(true);
  });
  it("true when driverId is an explicit null (clear)", () => {
    expect(patchTouchesSettledMoney({ driverId: null })).toBe(true);
  });
  it("true when financials.grossRate is sent", () => {
    expect(patchTouchesSettledMoney({ financials: { grossRate: 1200 } })).toBe(true);
  });
  it("true when financials.driverPay is sent", () => {
    expect(patchTouchesSettledMoney({ financials: { driverPay: 800 } })).toBe(true);
  });
  it("false when financials.invoiceStatus is sent — AR side is NOT locked (broker pays after settlement; bot paid: path already allows it)", () => {
    expect(patchTouchesSettledMoney({ financials: { invoiceStatus: "Paid" } })).toBe(false);
  });
  it("false when financials.dueDate/paidDate are sent — AR side is NOT locked", () => {
    expect(
      patchTouchesSettledMoney({ financials: { dueDate: "2026-08-01", paidDate: "2026-07-07" } })
    ).toBe(false);
  });
  it("false when driverId is undefined and financials is absent", () => {
    expect(patchTouchesSettledMoney({})).toBe(false);
  });
  it("false when financials carries only undefined/null money keys", () => {
    expect(
      patchTouchesSettledMoney({ financials: { grossRate: undefined, driverPay: null } })
    ).toBe(false);
  });
});

describe("decideSettledLoadEdit", () => {
  it("BLOCKS a gross-rate edit on a settled load (409-shaped), naming the statement", () => {
    const d = decideSettledLoadEdit(settledByStamp, { financials: { grossRate: 1500 } });
    expect(d.blocked).toBe(true);
    if (d.blocked) expect(d.message).toContain("stmt_123");
  });

  it("BLOCKS a driver reassignment on a settled load", () => {
    const d = decideSettledLoadEdit(settledByStamp, { driverId: "drv9" });
    expect(d.blocked).toBe(true);
  });

  it("ALLOWS an invoiceStatus flip to Paid on a settled load — invoice lifecycle continues after settlement", () => {
    const d = decideSettledLoadEdit(settledByStamp, { financials: { invoiceStatus: "Paid" } });
    expect(d.blocked).toBe(false);
  });

  it("BLOCKS via the load-line signal even without settledOnSettlementId", () => {
    const d = decideSettledLoadEdit(settledByLine, { financials: { driverPay: 700 } });
    expect(d.blocked).toBe(true);
    // No statement id to name → generic phrasing, still blocked.
    if (d.blocked) expect(d.message).toContain("finalized settlement statement");
  });

  it("ALLOWS a NON-money edit (no driverId, no financials) on a settled load", () => {
    // e.g. a notes/dates/status-only PUT — the route sends no financials block.
    const d = decideSettledLoadEdit(settledByStamp, {});
    expect(d.blocked).toBe(false);
  });

  it("ALLOWS a settled-load edit whose financials carries only undefined money keys", () => {
    const d = decideSettledLoadEdit(settledByStamp, {
      financials: { grossRate: undefined, invoiceStatus: undefined },
    });
    expect(d.blocked).toBe(false);
  });

  it("ALLOWS a money edit on an UNSETTLED load (the normal path)", () => {
    const d = decideSettledLoadEdit(unsettled, { financials: { grossRate: 2000 } });
    expect(d.blocked).toBe(false);
  });

  it("ALLOWS a driver reassignment on an UNSETTLED load", () => {
    const d = decideSettledLoadEdit(unsettled, { driverId: "drv3" });
    expect(d.blocked).toBe(false);
  });
});
