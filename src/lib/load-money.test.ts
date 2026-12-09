/**
 * load-money.ts unit tests. This module is the client-safe (zero-server-import,
 * C-8) extraction of cockpit-engine's operationalMoney — the single P6 money-
 * grain rule every metric surface must share: a Confirmed LoadCompensation is
 * canonical; legacy Financials is a fallback; neither present → null (caller
 * skips/excludes); a Confirmed comp with a null money column is corruption and
 * must throw, never silently coalesce to 0 (C-5).
 */
import { describe, it, expect } from "vitest";
import { operationalMoney } from "@/lib/load-money";
import { MoneyError } from "@/lib/money";

describe("operationalMoney", () => {
  it("prefers a Confirmed LoadCompensation over legacy financials", () => {
    const money = operationalMoney({
      financials: { grossRate: 100_00, netProfit: 30_00, driverPay: 70_00 },
      compensation: {
        allocatedGrossCents: 40_00,
        driverPayCents: 25_00,
        netProfitCents: 15_00,
        allocationStatus: "Confirmed",
      },
    });
    expect(money).toEqual({ gross: 40_00, driverPay: 25_00, net: 15_00 });
  });

  it("falls back to legacy financials when there is no Confirmed comp", () => {
    const money = operationalMoney({
      financials: { grossRate: 100_00, netProfit: 30_00, driverPay: 70_00 },
      compensation: null,
    });
    expect(money).toEqual({ gross: 100_00, driverPay: 70_00, net: 30_00 });
  });

  it("falls back to legacy financials when compensation isn't Confirmed (e.g. Draft)", () => {
    const money = operationalMoney({
      financials: { grossRate: 100_00, netProfit: 30_00, driverPay: 70_00 },
      compensation: {
        allocatedGrossCents: 40_00,
        driverPayCents: 25_00,
        netProfitCents: 15_00,
        allocationStatus: "Draft",
      },
    });
    expect(money).toEqual({ gross: 100_00, driverPay: 70_00, net: 30_00 });
  });

  it("returns null when neither a Confirmed comp nor financials exist", () => {
    expect(operationalMoney({ financials: null, compensation: null })).toBeNull();
    expect(operationalMoney({})).toBeNull();
  });

  it("treats missing financials fields as 0 via nullish coalescing (not a throw)", () => {
    const money = operationalMoney({ financials: { grossRate: 50_00 }, compensation: null });
    expect(money).toEqual({ gross: 50_00, driverPay: 0, net: 0 });
  });

  it("THROWS MoneyError when a Confirmed comp has any null money column", () => {
    const bad = {
      id: "load_1",
      financials: null,
      compensation: {
        allocatedGrossCents: null,
        driverPayCents: 25_00,
        netProfitCents: 15_00,
        allocationStatus: "Confirmed",
      },
    };
    expect(() => operationalMoney(bad)).toThrow(MoneyError);
    expect(() => operationalMoney(bad)).toThrow(/load_1/);
  });
});
