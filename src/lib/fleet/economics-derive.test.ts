import { describe, expect, it } from "vitest";
import { MoneyError } from "@/lib/money";
import { foldEconomics, formatPerMile, hasActivity, perMileCents, periodDays, resolvePeriod, type EconomicsUnitInput } from "./economics-derive";

const NOW = new Date("2026-09-07T15:30:00.000Z");

describe("resolvePeriod — inclusive UTC day ranges ending today", () => {
  it.each([
    ["this-month", { from: "2026-09-01", to: "2026-09-07" }],
    ["last-month", { from: "2026-08-01", to: "2026-08-31" }],
    ["quarter", { from: "2026-07-01", to: "2026-09-07" }],
    ["ytd", { from: "2026-01-01", to: "2026-09-07" }],
    ["12-months", { from: "2025-10-01", to: "2026-09-07" }],
  ] as const)("%s", (preset, expected) => {
    expect(resolvePeriod(preset, NOW)).toEqual(expected);
  });
  it("last-month crosses the year boundary; periodDays is inclusive", () => {
    expect(resolvePeriod("last-month", new Date("2026-01-10T00:00:00Z"))).toEqual({ from: "2025-12-01", to: "2025-12-31" });
    expect(periodDays({ from: "2026-09-07", to: "2026-09-07" })).toBe(1);
    expect(periodDays({ from: "2026-02-01", to: "2026-02-28" })).toBe(28);
  });
});

describe("perMileCents — signed half-up away from zero, null without miles", () => {
  it("rounds like the ledger", () => {
    expect(perMileCents(10000, 3)).toBe(3333);
    expect(perMileCents(5, 2)).toBe(3); // 2.5 → 3
    expect(perMileCents(-5, 2)).toBe(-3); // −2.5 → −3, not −2
    expect(perMileCents(100, 0)).toBeNull();
    expect(perMileCents(100, -4)).toBeNull();
  });
  it("refuses non-integer cents", () => {
    expect(() => perMileCents(12.5, 10)).toThrow(MoneyError);
  });
  it("formats", () => {
    expect(formatPerMile(245)).toBe("$2.45/mi");
    expect(formatPerMile(-30)).toBe("−$0.30/mi");
    expect(formatPerMile(null)).toBe("—");
  });
});

const truck = (id: string, extra: Partial<EconomicsUnitInput> = {}): EconomicsUnitInput =>
  ({ kind: "truck", id, unitNumber: `T-${id}`, description: "", archivedAt: null, milesSpan: null, readingsCount: 0, ...extra });
const trailer = (id: string): EconomicsUnitInput => ({ kind: "trailer", id, unitNumber: `R-${id}`, description: "", archivedAt: null, milesSpan: null, readingsCount: 0 });
const fin = (grossRate: number, driverPay: number, invoiceAccessorialCents = 0) => ({ grossRate, invoiceAccessorialCents, driverPay });
const range = { from: "2026-09-01", to: "2026-09-30" };

describe("foldEconomics — one attribution gate, an honest Unattributed bucket", () => {
  const out = foldEconomics({
    range,
    units: [truck("a", { milesSpan: 1000, readingsCount: 3 }), truck("b"), trailer("r")],
    loads: [
      { id: "l1", truckId: "a", distanceMiles: 1000, financials: fin(300000, 200000, 5000) },
      { id: "l2", truckId: "a", distanceMiles: null, financials: fin(100000, 70000) },
      { id: "l3", truckId: null, distanceMiles: 500, financials: fin(150000, 90000) },
      { id: "l4", truckId: "gone", distanceMiles: 100, financials: fin(1000, 500) }, // unknown truck → unattributed, never a crash
      { id: "l5", truckId: "a", distanceMiles: 200, financials: null }, // no rate yet
    ],
    fuel: [
      { truckId: "a", totalCents: 35000, gallonsThousandths: 100000, productType: "Diesel" },
      { truckId: "a", totalCents: 17500, gallonsThousandths: 50000, productType: "Gasoline" },
      { truckId: "a", totalCents: 2500, gallonsThousandths: 5000, productType: "DEF" }, // cost yes, gallons no
      { truckId: "zzz", totalCents: 999, gallonsThousandths: 1, productType: "Diesel" }, // outside the unit set → ignored
    ],
    workOrders: [
      { truckId: "a", trailerId: null, totalCents: 5000 },
      { truckId: null, trailerId: "r", totalCents: 12000 },
    ],
  });
  const a = out.units.find((u) => u.id === "a")!;
  const b = out.units.find((u) => u.id === "b")!;
  const r = out.units.find((u) => u.id === "r")!;

  it("credits revenue, miles (with coverage) and pay to the truck on the load", () => {
    expect(a).toMatchObject({ loads: 3, loadsWithMiles: 2, loadsWithoutRate: 1, miles: 1200, revenueCents: 405000, driverPayCents: 270000 });
  });
  it("sums fuel cost incl. DEF but counts only motor-fuel gallons; MPG from the odometer span", () => {
    expect(a).toMatchObject({ fuelCents: 55000, gallonsThousandths: 150000, milesSpan: 1000, mpgHundredths: 667 });
  });
  it("derives margin, RPM and CPM from the same miles", () => {
    expect(a.maintenanceCents).toBe(5000);
    expect(a.marginCents).toBe(405000 - 270000 - 55000 - 5000);
    expect(a.rpmCents).toBe(Math.round(405000 / 1200));
    expect(a.cpmCents).toBe(Math.round((270000 + 55000 + 5000) / 1200));
  });
  it("a trailer carries cost only; an idle truck is all zeros with null ratios", () => {
    expect(r).toMatchObject({ maintenanceCents: 12000, revenueCents: 0, marginCents: -12000, rpmCents: null, cpmCents: null, mpgHundredths: null });
    expect(b).toMatchObject({ loads: 0, marginCents: 0, rpmCents: null, cpmCents: null });
    expect(hasActivity(b)).toBe(false);
    expect(hasActivity(r)).toBe(true);
  });
  it("puts loads with no (or an unknown) truck in Unattributed — never on the busiest unit", () => {
    expect(out.unattributed).toMatchObject({ loads: 2, loadsWithMiles: 2, miles: 600, revenueCents: 151000, driverPayCents: 90500, fuelCents: 0, maintenanceCents: 0 });
    expect(out.unattributed.rpmCents).toBe(Math.round(151000 / 600));
  });
  it("totals = every unit + Unattributed, and rows sort by revenue", () => {
    expect(out.totals).toMatchObject({ loads: 5, miles: 1800, revenueCents: 556000, driverPayCents: 360500, fuelCents: 55000, maintenanceCents: 17000, marginCents: 556000 - 360500 - 55000 - 17000 });
    expect(out.units.map((u) => u.id)).toEqual(["a", "b", "r"]);
  });
  it("refuses garbage money (C-5): negative pay, a negative work order, a non-integer fuel total", () => {
    const base = { range, units: [truck("a")], loads: [], fuel: [], workOrders: [] };
    expect(() => foldEconomics({ ...base, loads: [{ id: "x", truckId: "a", distanceMiles: null, financials: fin(1000, -1) }] })).toThrow(MoneyError);
    expect(() => foldEconomics({ ...base, workOrders: [{ truckId: "a", trailerId: null, totalCents: -1 }] })).toThrow(MoneyError);
    expect(() => foldEconomics({ ...base, fuel: [{ truckId: "a", totalCents: 12.5, gallonsThousandths: 1, productType: "Diesel" }] })).toThrow(MoneyError);
  });
});
