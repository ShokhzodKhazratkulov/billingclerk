/**
 * getRevenueSummary (P-C.2) — unit tests. Seam: withOrg runs its callback with a
 * fake tx whose load.findMany we control (mirrors pnl-sync.test.ts). We drive the
 * date-rule matrix (deliveryDate present vs null → createdAt fallback), the
 * inclusive boundary at from/to, integer-exact sums, and the loads-without-
 * financials exclusion.
 *
 * NOTE: the query's OR filter is applied by the DB in production; the mock returns
 * whatever we hand it, so the tests also exercise the IN-JS re-check of the
 * effective revenue date against [from, to] (belt-and-suspenders in the summary).
 */
import { vi, describe, it, expect, beforeEach } from "vitest";

const findMany = vi.fn();
const tripFindMany = vi.fn();
vi.mock("@/lib/with-org", () => ({
  withOrg: (_orgId: string, fn: (tx: unknown) => unknown) =>
    fn({
      load: { findMany: (...a: unknown[]) => findMany(...a) },
      trip: { findMany: (...a: unknown[]) => tripFindMany(...a) },
    }),
}));

import { getRevenueSummary } from "./revenue-summary";

const FROM = new Date("2026-01-01T00:00:00.000Z");
const TO = new Date("2026-01-31T23:59:59.999Z");

function load(opts: {
  deliveryDate: Date | null;
  createdAt: Date;
  fin: { grossRate: number; driverPay: number; netProfit: number } | null;
}) {
  return { status: "Delivered", deliveryDate: opts.deliveryDate, createdAt: opts.createdAt, financials: opts.fin };
}

beforeEach(() => {
  vi.clearAllMocks();
  tripFindMany.mockResolvedValue([]);
});

describe("date-rule matrix", () => {
  it("uses deliveryDate when present", async () => {
    findMany.mockResolvedValueOnce([
      load({ deliveryDate: new Date("2026-01-15T00:00:00Z"), createdAt: new Date("2025-12-01T00:00:00Z"), fin: { grossRate: 100000, driverPay: 70000, netProfit: 30000 } }),
    ]);
    const s = await getRevenueSummary("org", FROM, TO);
    expect(s).toMatchObject({ grossCents: 100000, driverPayCents: 70000, netCents: 30000, loadCount: 1, contributionComplete: true });
  });

  it("falls back to createdAt when deliveryDate is null", async () => {
    findMany.mockResolvedValueOnce([
      load({ deliveryDate: null, createdAt: new Date("2026-01-10T00:00:00Z"), fin: { grossRate: 50000, driverPay: 40000, netProfit: 10000 } }),
    ]);
    const s = await getRevenueSummary("org", FROM, TO);
    expect(s.grossCents).toBe(50000);
    expect(s.loadCount).toBe(1);
  });
});

describe("inclusive boundaries at from/to", () => {
  it("includes a load whose effective date == from (inclusive)", async () => {
    findMany.mockResolvedValueOnce([
      load({ deliveryDate: FROM, createdAt: new Date("2025-01-01Z"), fin: { grossRate: 1000, driverPay: 600, netProfit: 400 } }),
    ]);
    const s = await getRevenueSummary("org", FROM, TO);
    expect(s.loadCount).toBe(1);
  });

  it("includes a load whose effective date == to (inclusive)", async () => {
    findMany.mockResolvedValueOnce([
      load({ deliveryDate: TO, createdAt: new Date("2025-01-01Z"), fin: { grossRate: 1000, driverPay: 600, netProfit: 400 } }),
    ]);
    const s = await getRevenueSummary("org", FROM, TO);
    expect(s.loadCount).toBe(1);
  });

  it("excludes a load whose effective date is one ms past to", async () => {
    const past = new Date(TO.getTime() + 1);
    findMany.mockResolvedValueOnce([
      load({ deliveryDate: past, createdAt: new Date("2026-01-05Z"), fin: { grossRate: 1000, driverPay: 600, netProfit: 400 } }),
    ]);
    const s = await getRevenueSummary("org", FROM, TO);
    expect(s.loadCount).toBe(0);
    expect(s.grossCents).toBe(0);
  });

  it("excludes a load whose effective date is before from", async () => {
    findMany.mockResolvedValueOnce([
      load({ deliveryDate: new Date("2025-12-31T23:59:59Z"), createdAt: new Date("2025-06-01Z"), fin: { grossRate: 1000, driverPay: 0, netProfit: 1000 } }),
    ]);
    const s = await getRevenueSummary("org", FROM, TO);
    expect(s.loadCount).toBe(0);
  });
});

describe("financials + integer-exact sums", () => {
  it("sums integer cents exactly across multiple in-window loads", async () => {
    findMany.mockResolvedValueOnce([
      load({ deliveryDate: new Date("2026-01-05Z"), createdAt: new Date("2026-01-01Z"), fin: { grossRate: 333333, driverPay: 233333, netProfit: 100000 } }),
      load({ deliveryDate: new Date("2026-01-06Z"), createdAt: new Date("2026-01-01Z"), fin: { grossRate: 111111, driverPay: 11111, netProfit: 100000 } }),
    ]);
    const s = await getRevenueSummary("org", FROM, TO);
    expect(s.grossCents).toBe(444444);
    expect(s.driverPayCents).toBe(244444);
    expect(s.netCents).toBe(200000);
    expect(s.loadCount).toBe(2);
  });

  it("excludes a load with no financials row (null financials)", async () => {
    findMany.mockResolvedValueOnce([
      load({ deliveryDate: new Date("2026-01-05Z"), createdAt: new Date("2026-01-01Z"), fin: null }),
    ]);
    const s = await getRevenueSummary("org", FROM, TO);
    expect(s).toMatchObject({ grossCents: 0, driverPayCents: 0, netCents: 0, loadCount: 0, contributionComplete: true });
  });

  it("empty result → all zeros", async () => {
    findMany.mockResolvedValueOnce([]);
    const s = await getRevenueSummary("org", FROM, TO);
    expect(s).toMatchObject({ grossCents: 0, driverPayCents: 0, netCents: 0, loadCount: 0, contributionComplete: true });
  });

  it("excludes a Cancelled load (the WHERE filters it; the JS re-check is belt-and-suspenders)", async () => {
    // Cancelled loads were never revenue. In prod the WHERE `status: { not:
    // "Cancelled" }` never returns them; the mock returns whatever we hand it, so
    // this row exercises the in-JS re-check that drops a Cancelled row if the
    // filter is ever bypassed. Dormant today (prod: 0 Cancelled loads).
    findMany.mockResolvedValueOnce([
      { status: "Delivered", deliveryDate: new Date("2026-01-10Z"), createdAt: new Date("2026-01-01Z"), financials: { grossRate: 100000, driverPay: 70000, netProfit: 30000 } },
      { status: "Cancelled", deliveryDate: new Date("2026-01-12Z"), createdAt: new Date("2026-01-01Z"), financials: { grossRate: 500000, driverPay: 400000, netProfit: 100000 } },
    ]);
    const s = await getRevenueSummary("org", FROM, TO);
    expect(s).toMatchObject({ grossCents: 100000, driverPayCents: 70000, netCents: 30000, loadCount: 1, contributionComplete: true });
  });

  it("counts a completed Trip once and never repeats its pay across child Loads", async () => {
    findMany.mockResolvedValueOnce([]);
    tripFindMany.mockResolvedValueOnce([{
      id: "trip-1",
      completedAt: new Date("2026-01-15T00:00:00Z"),
      tripLoads: [
        { load: { id: "load-a", compensation: { allocatedGrossCents: 60_000, allocationStatus: "Confirmed" } } },
        { load: { id: "load-b", compensation: { allocatedGrossCents: 40_000, allocationStatus: "Confirmed" } } },
      ],
      compensations: [{ grossBasisCents: 100_000, driverPayCents: 70_000, contributionCents: 30_000 }],
    }]);

    await expect(getRevenueSummary("org", FROM, TO)).resolves.toMatchObject({
      grossCents: 100_000,
      driverPayCents: 70_000,
      netCents: 30_000,
      loadCount: 2,
      directLoadCount: 0,
      tripCount: 1,
      confirmedTripCount: 1,
      incompleteTripCount: 0,
      contributionComplete: true,
    });
  });

  it("keeps completed Trip gross but marks contribution incomplete until pay is confirmed", async () => {
    findMany.mockResolvedValueOnce([]);
    tripFindMany.mockResolvedValueOnce([{
      id: "trip-unconfirmed",
      completedAt: new Date("2026-01-20T00:00:00Z"),
      tripLoads: [{ load: { id: "load-a", compensation: { allocatedGrossCents: 80_000, allocationStatus: "Confirmed" } } }],
      compensations: [],
    }]);

    await expect(getRevenueSummary("org", FROM, TO)).resolves.toMatchObject({
      grossCents: 80_000,
      driverPayCents: 0,
      netCents: 0,
      tripCount: 1,
      confirmedTripCount: 0,
      incompleteTripCount: 1,
      contributionComplete: false,
    });
  });
});
