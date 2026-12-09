import { describe, expect, it } from "vitest";
import { collectedCentsByMonth, paidMonthKey } from "./ar-collected";

const bill = { status: "Delivered", paymentMethod: "BILL" };

describe("paidMonthKey", () => {
  it("buckets by UTC month — a late-EST month-end payment stays in its UTC month", () => {
    // 2026-08-01T03:30Z is July 31 23:30 EST; the app's date authority is UTC.
    expect(paidMonthKey("2026-08-01T03:30:00.000Z")).toBe("2026-08");
    expect(paidMonthKey(new Date("2026-07-31T23:59:59.999Z"))).toBe("2026-07");
  });
});

describe("collectedCentsByMonth", () => {
  it("sums recorded received amounts per month", () => {
    const out = collectedCentsByMonth([
      { paidDate: "2026-07-03T12:00:00Z", paidAmountCents: 100_00, grossRate: 120_00, load: bill },
      { paidDate: "2026-07-20T12:00:00Z", paidAmountCents: 50_00, grossRate: 50_00, load: bill },
      { paidDate: "2026-06-10T12:00:00Z", paidAmountCents: 77_00, grossRate: 77_00, load: bill },
    ]);
    expect(out).toEqual({ "2026-07": 150_00, "2026-06": 77_00 });
  });

  it("falls back to grossRate when the received amount is unknown (NULL), never to 0", () => {
    const out = collectedCentsByMonth([
      { paidDate: "2026-07-03T12:00:00Z", paidAmountCents: null, grossRate: 250_00, load: bill },
    ]);
    expect(out["2026-07"]).toBe(250_00);
  });

  it("a recorded 0 means 'paid literally nothing' and is honored, not replaced", () => {
    const out = collectedCentsByMonth([
      { paidDate: "2026-07-03T12:00:00Z", paidAmountCents: 0, grossRate: 250_00, load: bill },
    ]);
    expect(out["2026-07"]).toBe(0);
  });

  it("keeps short-pays and overpays as measured", () => {
    const out = collectedCentsByMonth([
      { paidDate: "2026-07-03T12:00:00Z", paidAmountCents: 90_00, grossRate: 100_00, load: bill }, // short-pay
      { paidDate: "2026-07-04T12:00:00Z", paidAmountCents: 110_00, grossRate: 100_00, load: bill }, // overpay
    ]);
    expect(out["2026-07"]).toBe(200_00);
  });

  it("excludes COD and Cancelled loads (owner rule: off the AR books)", () => {
    const out = collectedCentsByMonth([
      { paidDate: "2026-07-03T12:00:00Z", paidAmountCents: 100_00, grossRate: 100_00, load: { status: "Delivered", paymentMethod: "COD" } },
      { paidDate: "2026-07-04T12:00:00Z", paidAmountCents: 100_00, grossRate: 100_00, load: { status: "Cancelled", paymentMethod: "BILL" } },
      { paidDate: "2026-07-05T12:00:00Z", paidAmountCents: 60_00, grossRate: 60_00, load: bill },
    ]);
    expect(out).toEqual({ "2026-07": 60_00 });
  });

  it("treats an absent/NULL paymentMethod as BILL (counted), mirroring dashboard-metrics", () => {
    const out = collectedCentsByMonth([
      { paidDate: "2026-07-03T12:00:00Z", paidAmountCents: 40_00, grossRate: 40_00, load: { status: "Delivered", paymentMethod: null } },
      { paidDate: "2026-07-04T12:00:00Z", paidAmountCents: 30_00, grossRate: 30_00, load: { status: "Delivered" } },
    ]);
    expect(out["2026-07"]).toBe(70_00);
  });

  it("returns an empty record for no rows", () => {
    expect(collectedCentsByMonth([])).toEqual({});
  });
});
