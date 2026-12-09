/**
 * P-DASH.1 cockpit-KPI tests. These guard the window/prior/delta math the tiles
 * render: a metric must compare the selected window to the immediately-prior equal
 * window, a zero prior must yield a null delta (an em-dash, never ÷0 → ∞%), margin
 * delta is in POINTS, DSO delta in DAYS, and bad data (paid-before-delivered) must
 * not poison the average. Day math is pinned to a fixed `now` so the buckets are
 * deterministic.
 */
import { describe, it, expect } from "vitest";
import {
  windowRevenue,
  windowMarginPct,
  windowDSO,
  bookedForward,
  weeklySeries,
  type CockpitLoad,
} from "@/lib/cockpit-metrics";

// Fixed clock: 2026-06-30 (a Tuesday) so windows/weeks are reproducible.
const NOW = Date.UTC(2026, 5, 30, 12, 0, 0);
const DAY = 86_400_000;
/** ISO date string N days before NOW (UTC midnight-ish). */
const daysAgo = (n: number) => new Date(NOW - n * DAY).toISOString();

function load(p: {
  status?: string;
  delivery?: number; // days ago
  created?: number; // days ago (fallback)
  paid?: number; // days ago
  gross?: number;
  net?: number;
  invoiceStatus?: string;
  tripId?: string;
}): CockpitLoad {
  return {
    tripId: p.tripId ?? null,
    status: p.status ?? "Delivered",
    deliveryDate: p.delivery != null ? daysAgo(p.delivery) : null,
    createdAt: p.created != null ? daysAgo(p.created) : daysAgo(p.delivery ?? 0),
    financials: {
      grossRate: p.gross ?? 0,
      netProfit: p.net ?? 0,
      invoiceStatus: p.invoiceStatus ?? "Pending",
      paidDate: p.paid != null ? daysAgo(p.paid) : null,
    },
  };
}

describe("windowRevenue — 30d window + prior + delta", () => {
  it("sums gross delivered in the last 30d, not the prior 30d", () => {
    const loads = [
      load({ delivery: 5, gross: 100_00 }), // in window
      load({ delivery: 29, gross: 50_00 }), // in window (boundary)
      load({ delivery: 40, gross: 999_00 }), // prior window
    ];
    const r = windowRevenue(loads, 30, NOW);
    expect(r.value).toBe(150_00);
    expect(r.prior).toBe(999_00);
  });
  it("delta % = (value − prior)/|prior| × 100", () => {
    const loads = [
      load({ delivery: 5, gross: 120_00 }), // window
      load({ delivery: 40, gross: 100_00 }), // prior
    ];
    const r = windowRevenue(loads, 30, NOW);
    expect(r.deltaPct).toBeCloseTo(20, 5);
  });
  it("null delta when the prior window was empty (no ÷0)", () => {
    const r = windowRevenue([load({ delivery: 5, gross: 100_00 })], 30, NOW);
    expect(r.prior).toBe(0);
    expect(r.deltaPct).toBeNull();
  });
  it("falls back to createdAt when deliveryDate is null", () => {
    const l: CockpitLoad = {
      status: "Delivered",
      deliveryDate: null,
      createdAt: daysAgo(10),
      financials: { grossRate: 77_00, netProfit: 0, invoiceStatus: "Pending", paidDate: null },
    };
    expect(windowRevenue([l], 30, NOW).value).toBe(77_00);
  });
  it("excludes scheduled loads from earned revenue, margin and weekly trends", () => {
    const loads = [
      load({ status: "Delivered", delivery: 1, gross: 10000, net: 2000 }),
      load({ status: "Pending", delivery: 1, gross: 90000, net: 80000 }),
      load({ status: "InTransit", delivery: 1, gross: 90000, net: 80000 }),
    ];
    expect(windowRevenue(loads, 30, NOW).value).toBe(10000);
    expect(windowMarginPct(loads, 30, NOW).value).toBe(20);
    expect(weeklySeries(loads, 4, "gross", NOW).reduce((sum, week) => sum + week, 0)).toBe(10000);
  });
  it("ignores loads with no financials", () => {
    const l: CockpitLoad = { status: "Pending", deliveryDate: daysAgo(5), createdAt: daysAgo(5), financials: null };
    expect(windowRevenue([l], 30, NOW).value).toBe(0);
  });
  it("lowSample fires when current=0 but prior>0 (the false ▼-100% guard)", () => {
    // KEYSTONE for the fix: a full prior window with revenue and a current window
    // with none (historical loadboard data the trailing window drifted past) produces
    // deltaPct = -100. The number stays exact; lowSample tells the UI to mute it.
    const loads = [load({ delivery: 40, gross: 500_00 })]; // prior window only
    const r = windowRevenue(loads, 30, NOW);
    expect(r.value).toBe(0);
    expect(r.prior).toBe(500_00);
    expect(r.deltaPct).toBeCloseTo(-100, 5); // math untouched: a real −100%
    expect(r.lowSample).toBe(true); // …but flagged so the UI doesn't scream it
  });
  it("lowSample fires when the current window has <2 contributing loads", () => {
    // One load carries the whole window → too thin to trust the delta.
    const loads = [
      load({ delivery: 5, gross: 100_00 }), // current: 1 load
      load({ delivery: 40, gross: 90_00 }), // prior
    ];
    const r = windowRevenue(loads, 30, NOW);
    expect(r.value).toBe(100_00);
    expect(r.deltaPct).not.toBeNull(); // delta still computed
    expect(r.lowSample).toBe(true); // but muted: single-load window
  });
  it("lowSample is false once the current window has ≥2 loads and value>0", () => {
    const loads = [
      load({ delivery: 5, gross: 100_00 }),
      load({ delivery: 10, gross: 100_00 }), // 2 current loads → trusted
      load({ delivery: 40, gross: 90_00 }), // prior
    ];
    expect(windowRevenue(loads, 30, NOW).lowSample).toBe(false);
  });

  // P6 split-Order regression (defect: a split Order's source Load kept the
  // FULL original gross in legacy Financials while the new split Load had NO
  // Financials row at all — a direct financials.grossRate read double-counted
  // the source and zeroed the split). windowRevenue must count the ALLOCATED
  // gross from Confirmed compensation, not the stale full-order Financials.
  it("counts allocated gross (not full-order + $0) for a split Order's load pair", () => {
    const source = load({ delivery: 5, gross: 100_00 }); // legacy Financials: FULL original order gross
    source.compensation = {
      allocatedGrossCents: 40_00,
      driverPayCents: 25_00,
      netProfitCents: 15_00,
      allocationStatus: "Confirmed",
    };
    const split = load({ delivery: 5, gross: 0 }); // no legacy Financials row at all
    split.financials = null;
    split.compensation = {
      allocatedGrossCents: 60_00,
      driverPayCents: 35_00,
      netProfitCents: 25_00,
      allocationStatus: "Confirmed",
    };
    const r = windowRevenue([source, split], 30, NOW);
    // 40_00 + 60_00 = 100_00 (the real order total), never 100_00 + 0 nor 200_00.
    expect(r.value).toBe(100_00);
  });
});

describe("windowMarginPct — points delta", () => {
  it("computes SUM(net)/SUM(gross) as a percent for the window", () => {
    const loads = [
      load({ delivery: 5, gross: 100_00, net: 20_00 }),
      load({ delivery: 10, gross: 100_00, net: 30_00 }),
    ];
    const r = windowMarginPct(loads, 30, NOW);
    expect(r.value).toBeCloseTo(25, 5); // 50_00 / 200_00
  });
  it("delta is in POINTS (value − prior), not relative %", () => {
    const loads = [
      load({ delivery: 5, gross: 100_00, net: 25_00 }), // window 25%
      load({ delivery: 40, gross: 100_00, net: 20_00 }), // prior 20%
    ];
    const r = windowMarginPct(loads, 30, NOW);
    expect(r.deltaPct).toBeCloseTo(5, 5); // 25 − 20 = 5 points
  });
  it("null delta when prior window had no gross", () => {
    const r = windowMarginPct([load({ delivery: 5, gross: 100_00, net: 25_00 })], 30, NOW);
    expect(r.deltaPct).toBeNull();
  });
  it("0% (not NaN) when current window has no gross", () => {
    const r = windowMarginPct([load({ delivery: 40, gross: 100_00, net: 10_00 })], 30, NOW);
    expect(r.value).toBe(0);
  });
  it("null delta when CURRENT window is empty but prior had gross (no fabricated collapse)", () => {
    // Adversarial-review MEDIUM: an empty current window must NOT compare a synthetic
    // 0% against a real prior — margin over an empty set is undefined, not 0%.
    const r = windowMarginPct([load({ delivery: 40, gross: 100_00, net: 20_00 })], 30, NOW);
    expect(r.value).toBe(0); // current window empty → synthetic 0
    expect(r.prior).toBeCloseTo(20, 5); // prior is real
    expect(r.deltaPct).toBeNull(); // but NO delta — would be a false "▼20pt" collapse
    expect(r.lowSample).toBe(true); // and flag it: current window had no gross at all
  });
  it("lowSample false with ≥2 current loads carrying gross", () => {
    const loads = [
      load({ delivery: 5, gross: 100_00, net: 25_00 }),
      load({ delivery: 10, gross: 100_00, net: 25_00 }),
      load({ delivery: 40, gross: 100_00, net: 20_00 }), // prior
    ];
    expect(windowMarginPct(loads, 30, NOW).lowSample).toBe(false);
  });
});

describe("windowDSO — delivery→paid, day delta", () => {
  it("means (paidDate − deliveryDate) over invoices PAID in the window", () => {
    const loads = [
      load({ delivery: 40, paid: 10, gross: 100_00, invoiceStatus: "Paid" }), // 30d cycle, paid in window
      load({ delivery: 35, paid: 5, gross: 100_00, invoiceStatus: "Paid" }), // 30d cycle, paid in window
    ];
    const r = windowDSO(loads, 30, NOW);
    expect(r.value).toBeCloseTo(30, 5);
  });
  it("keys 'in window' on paidDate, not delivery date", () => {
    // delivered 100d ago but paid only 5d ago → belongs to the current window.
    const loads = [load({ delivery: 100, paid: 5, gross: 100_00, invoiceStatus: "Paid" })];
    const r = windowDSO(loads, 30, NOW);
    expect(r.value).toBeCloseTo(95, 5);
  });
  it("skips paid-before-delivered (bad data), doesn't poison the mean", () => {
    const loads = [
      load({ delivery: 10, paid: 20, gross: 100_00, invoiceStatus: "Paid" }), // paid BEFORE delivered → skip
      load({ delivery: 30, paid: 5, gross: 100_00, invoiceStatus: "Paid" }), // 25d cycle
    ];
    const r = windowDSO(loads, 30, NOW);
    expect(r.value).toBeCloseTo(25, 5);
  });
  it("ignores unpaid invoices entirely", () => {
    const r = windowDSO([load({ delivery: 10, gross: 100_00, invoiceStatus: "Sent" })], 30, NOW);
    expect(r.value).toBe(0);
    expect(r.deltaPct).toBeNull();
  });
  it("lowSample fires when only 1 invoice closed in the current window", () => {
    const loads = [
      load({ delivery: 35, paid: 5, gross: 100_00, invoiceStatus: "Paid" }), // 1 paid in window
      load({ delivery: 70, paid: 40, gross: 100_00, invoiceStatus: "Paid" }), // prior window
    ];
    const r = windowDSO(loads, 30, NOW);
    expect(r.deltaPct).not.toBeNull(); // both windows have data → delta exists
    expect(r.lowSample).toBe(true); // but single-invoice current window → mute it
  });
  it("lowSample false with ≥2 invoices closed in the current window", () => {
    const loads = [
      load({ delivery: 35, paid: 5, gross: 100_00, invoiceStatus: "Paid" }),
      load({ delivery: 40, paid: 8, gross: 100_00, invoiceStatus: "Paid" }),
      load({ delivery: 70, paid: 40, gross: 100_00, invoiceStatus: "Paid" }), // prior
    ];
    expect(windowDSO(loads, 30, NOW).lowSample).toBe(false);
  });
});

describe("bookedForward — forward snapshot, no window", () => {
  it("sums gross + counts loads still Pending/InTransit", () => {
    const loads = [
      load({ status: "Pending", gross: 40_00 }),
      load({ status: "InTransit", gross: 60_00 }),
      load({ status: "Delivered", gross: 999_00 }), // not in flight
      load({ status: "Cancelled", gross: 999_00 }),
    ];
    const r = bookedForward(loads);
    expect(r.cents).toBe(100_00);
    expect(r.count).toBe(2);
  });
});

describe("weeklySeries — sparkline buckets", () => {
  it("returns exactly `weeks` points, oldest → newest", () => {
    const s = weeklySeries([], 12, "gross", NOW);
    expect(s).toHaveLength(12);
    expect(s.every((v) => v === 0)).toBe(true);
  });
  it("a recent load lands in the newest (last) bucket for gross", () => {
    const s = weeklySeries([load({ delivery: 1, gross: 80_00 })], 12, "gross", NOW);
    expect(s[s.length - 1]).toBe(80_00);
    expect(s.slice(0, -1).every((v) => v === 0)).toBe(true);
  });
  it("margin pick yields a percent per week, 0 (not NaN) for empty weeks", () => {
    const s = weeklySeries([load({ delivery: 1, gross: 100_00, net: 30_00 })], 12, "margin", NOW);
    expect(s[s.length - 1]).toBeCloseTo(30, 5);
    expect(s.slice(0, -1).every((v) => v === 0)).toBe(true);
  });
});

describe("Cancelled loads leave the windowed money metrics (dormant guard)", () => {
  // Every dispatch view excludes Cancelled; the windowed revenue/margin/DSO now
  // do too. A Cancelled load in-window must NOT move any of the three. Prod has 0
  // Cancelled loads with financials today, so these numbers are unchanged in prod.
  it("windowRevenue ignores a Cancelled in-window load", () => {
    const live = load({ delivery: 5, gross: 100_00 });
    const withCancelled = [live, load({ status: "Cancelled", delivery: 5, gross: 500_00 })];
    expect(windowRevenue(withCancelled, 30, NOW).value).toBe(100_00);
    expect(windowRevenue([live], 30, NOW).value).toBe(100_00); // identical → didn't move
  });

  it("windowMarginPct ignores a Cancelled in-window load", () => {
    // Live: 100k gross / 30k net = 30%. A Cancelled 200k-gross/0-net load would
    // drag margin down to 10% if it counted.
    const live = load({ delivery: 5, gross: 100_00, net: 30_00 });
    const withCancelled = [live, load({ status: "Cancelled", delivery: 5, gross: 200_00, net: 0 })];
    expect(windowMarginPct(withCancelled, 30, NOW).value).toBeCloseTo(30, 5);
  });

  it("windowDSO excludes a Cancelled+Paid load (decision: off the books)", () => {
    // A live invoice paid in 10 days. A Cancelled+Paid invoice with a 100-day
    // cycle would wreck the mean if counted — the DSO decision excludes it.
    const live = load({ delivery: 20, paid: 10, gross: 100_00, invoiceStatus: "Paid" });
    const withCancelled = [live, load({ status: "Cancelled", delivery: 110, paid: 10, gross: 100_00, invoiceStatus: "Paid" })];
    expect(windowDSO(withCancelled, 30, NOW).value).toBe(10);
    expect(windowDSO([live], 30, NOW).value).toBe(10); // identical → Cancelled didn't move it
  });

  it("weeklySeries excludes a Cancelled load from its buckets", () => {
    const s = weeklySeries([load({ status: "Cancelled", delivery: 1, gross: 80_00 })], 12, "gross", NOW);
    expect(s.every((v) => v === 0)).toBe(true);
  });
});

describe("Trip execution grain", () => {
  it("keeps Trip gross in revenue while excluding child Load contribution", () => {
    const direct = load({ delivery: 1, gross: 100_00, net: 20_00 });
    const tripChild = load({
      tripId: "trip-1",
      delivery: 1,
      gross: 200_00,
      net: 150_00,
    });

    expect(windowRevenue([direct, tripChild], 30, NOW).value).toBe(300_00);
    expect(windowMarginPct([direct, tripChild], 30, NOW).value).toBe(20);
    expect(weeklySeries([direct, tripChild], 12, "gross", NOW).at(-1)).toBe(300_00);
    expect(weeklySeries([direct, tripChild], 12, "margin", NOW).at(-1)).toBe(20);
  });
});
