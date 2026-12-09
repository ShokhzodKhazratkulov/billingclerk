import { describe, expect, it } from "vitest";
import { buildWorksheet, formatSignedGallons, previousQuarter, quarterOf, quarterRange, recentQuarters } from "./derive";

describe("ifta quarters", () => {
  it("ranges cover the calendar quarter, leap Februaries included", () => {
    expect(quarterRange("2026-Q1")).toEqual({ from: "2026-01-01", to: "2026-03-31" });
    expect(quarterRange("2026-Q2")).toEqual({ from: "2026-04-01", to: "2026-06-30" });
    expect(quarterRange("2026-Q3")).toEqual({ from: "2026-07-01", to: "2026-09-30" });
    expect(quarterRange("2026-Q4")).toEqual({ from: "2026-10-01", to: "2026-12-31" });
    expect(quarterRange("2028-Q1").to).toBe("2028-03-31");
  });
  it("quarterOf / previousQuarter / recentQuarters roll across the year boundary in UTC", () => {
    expect(quarterOf(new Date("2026-01-01T00:00:00Z"))).toBe("2026-Q1");
    expect(quarterOf(new Date("2026-12-31T23:59:59Z"))).toBe("2026-Q4");
    expect(previousQuarter("2026-Q1")).toBe("2025-Q4");
    expect(previousQuarter("2026-Q3")).toBe("2026-Q2");
    expect(recentQuarters(5, new Date("2026-09-07T12:00:00Z"))).toEqual(["2026-Q3", "2026-Q2", "2026-Q1", "2025-Q4", "2025-Q3"]);
  });
});

describe("buildWorksheet — one fleet MPG, taxable = miles ÷ MPG, net = taxable − purchased", () => {
  const miles = [
    { truckId: "t1", jurisdiction: "TX", totalMiles: 1000 },
    { truckId: "t2", jurisdiction: "TX", totalMiles: 200 },
    { truckId: "t1", jurisdiction: "OK", totalMiles: 300 },
  ];
  it("balances when every jurisdiction's fuel matches its miles", () => {
    const w = buildWorksheet("2026-Q3", miles, [
      { truckId: "t1", jurisdiction: "TX", gallonsThousandths: 120_000 },
      { truckId: "t2", jurisdiction: "OK", gallonsThousandths: 30_000 },
    ]);
    expect(w.totalMiles).toBe(1500);
    expect(w.totalGallonsThousandths).toBe(150_000);
    expect(w.fleetMpgHundredths).toBe(1000); // 10.00 MPG
    expect(w.rows.map((r) => [r.jurisdiction, r.totalMiles, r.purchasedGallonsThousandths, r.taxableGallonsThousandths, r.netGallonsThousandths])).toEqual([
      ["OK", 300, 30_000, 30_000, 0],
      ["TX", 1200, 120_000, 120_000, 0],
    ]);
    expect(w.trucksWithoutMiles).toEqual([]);
    expect(w.trucksWithoutFuel).toEqual([]);
  });
  it("owes where miles were driven on fuel bought elsewhere, credits the seller state; non-members are listed but flagged", () => {
    const w = buildWorksheet("2026-Q3", [...miles, { truckId: "t1", jurisdiction: "AK", totalMiles: 500 }], [
      { truckId: "t1", jurisdiction: "TX", gallonsThousandths: 200_000 },
      { truckId: "t3", jurisdiction: "NM", gallonsThousandths: 1 },
    ]);
    // 2000 miles / 200.001 gal → 10.00 MPG (rounded hundredths)
    expect(w.fleetMpgHundredths).toBe(1000);
    const by = Object.fromEntries(w.rows.map((r) => [r.jurisdiction, r]));
    expect(by.TX.netGallonsThousandths).toBe(120_000 - 200_000); // credit
    expect(by.OK.netGallonsThousandths).toBe(30_000); // owed
    expect(by.AK.member).toBe(false);
    expect(by.AK.taxableGallonsThousandths).toBe(50_000); // computed, the UI hides it for non-members
    expect(by.NM).toMatchObject({ totalMiles: 0, purchasedGallonsThousandths: 1, netGallonsThousandths: -1 });
    expect(w.trucksWithoutMiles).toEqual(["t3"]);
    expect(w.trucksWithoutFuel).toEqual(["t2"]);
  });
  it("refuses to fabricate a taxable figure without both miles and fuel", () => {
    const noFuel = buildWorksheet("2026-Q3", miles, []);
    expect(noFuel.fleetMpgHundredths).toBeNull();
    expect(noFuel.rows.every((r) => r.taxableGallonsThousandths === null && r.netGallonsThousandths === null)).toBe(true);
    const noMiles = buildWorksheet("2026-Q3", [], [{ truckId: "t1", jurisdiction: "TX", gallonsThousandths: 5000 }]);
    expect(noMiles.fleetMpgHundredths).toBeNull();
    expect(noMiles.trucksWithoutMiles).toEqual(["t1"]);
    expect(buildWorksheet("2026-Q3", [], []).rows).toEqual([]);
  });
  it("throws on garbage instead of folding it (C-5 posture for miles/gallons)", () => {
    expect(() => buildWorksheet("2026-Q3", [{ truckId: "t", jurisdiction: "TX", totalMiles: -1 }], [])).toThrow(/miles/);
    expect(() => buildWorksheet("2026-Q3", [{ truckId: "t", jurisdiction: "TX", totalMiles: 1.5 }], [])).toThrow(/miles/);
    expect(() => buildWorksheet("2026-Q3", [], [{ truckId: "t", jurisdiction: "TX", gallonsThousandths: Number.NaN }])).toThrow(/gallons/);
  });
  it("formats signed thousandths with a true minus for credits", () => {
    expect(formatSignedGallons(null)).toBe("—");
    expect(formatSignedGallons(1_234_567)).toBe("1,234.567");
    expect(formatSignedGallons(-500)).toBe("−0.500");
    expect(formatSignedGallons(0)).toBe("0.000");
  });
});
