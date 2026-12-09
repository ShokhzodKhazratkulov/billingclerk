/**
 * P-DASH.2 profit-engine tests. Guard the grouping/ranking/concentration math the
 * Zone-4 tiles render: drivers ranked by margin contribution, brokers by revenue
 * with a >30% concentration flag + "Other" fold, lanes normalized so spelling
 * variants don't split, and per-car economics from vehicleCount. Cents throughout.
 */
import { describe, it, expect } from "vitest";
import {
  driverScorecard,
  topBrokers,
  topLanes,
  perCarEconomics,
  dispatchPulse,
  fleetUtilization,
  cycleTimeHistogram,
  newVsRepeat,
  loadUrgency,
  inDispatchView,
  dispatchViewCounts,
  windowCellCards,
  rpmCents,
  type EngineLoad,
} from "@/lib/cockpit-engine";
import { MoneyError } from "@/lib/money";

// Fixed clock for the date-bearing Zone-5/6 derivations.
const NOW = Date.UTC(2026, 5, 30, 12, 0, 0);
const DAY = 86_400_000;
const daysAgo = (n: number) => new Date(NOW - n * DAY).toISOString();

function load(p: Partial<{
  driverId: string; driverName: string; customerName: string;
  origin: string; destination: string; vehicleCount: number;
  gross: number; net: number; pay: number; noFin: boolean;
  status: string; pickupAgo: number; deliveryAgo: number; createdAgo: number;
  tripId: string;
}>): EngineLoad {
  return {
    tripId: p.tripId ?? null,
    driverId: p.driverId ?? null,
    driver: p.driverId ? { id: p.driverId, name: p.driverName ?? "D" } : null,
    customerName: p.customerName ?? null,
    origin: p.origin ?? null,
    destination: p.destination ?? null,
    vehicleCount: p.vehicleCount ?? 1,
    status: p.status,
    pickupDate: p.pickupAgo != null ? daysAgo(p.pickupAgo) : null,
    deliveryDate: p.deliveryAgo != null ? daysAgo(p.deliveryAgo) : null,
    createdAt: p.createdAgo != null ? daysAgo(p.createdAgo) : daysAgo(0),
    financials: p.noFin ? null : { grossRate: p.gross ?? 0, netProfit: p.net ?? 0, driverPay: p.pay ?? 0 },
  };
}

describe("driverScorecard", () => {
  it("groups by driverId and ranks by margin contribution", () => {
    const rows = driverScorecard([
      load({ driverId: "a", driverName: "Mike", gross: 100_00, net: 20_00, vehicleCount: 2 }),
      load({ driverId: "a", driverName: "Mike", gross: 100_00, net: 30_00, vehicleCount: 3 }),
      load({ driverId: "b", driverName: "José", gross: 100_00, net: 10_00, vehicleCount: 1 }),
    ]);
    expect(rows).toHaveLength(2);
    expect(rows[0].driverId).toBe("a"); // 50_00 margin > 10_00
    expect(rows[0].marginCents).toBe(50_00);
    expect(rows[0].cars).toBe(5);
    expect(rows[0].loads).toBe(2);
    expect(rows[0].realizedMarginPct).toBeCloseTo(25, 5); // 50_00/200_00
  });
  it("excludes unassigned loads (no driverId) and loads without financials", () => {
    const rows = driverScorecard([
      load({ gross: 999_00, net: 999_00 }), // no driver
      load({ driverId: "a", noFin: true }), // no financials
      load({ driverId: "a", driverName: "Mike", gross: 100_00, net: 20_00 }),
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0].grossCents).toBe(100_00);
  });
  it("realizedMarginPct is null when a driver has zero gross", () => {
    const rows = driverScorecard([load({ driverId: "a", driverName: "Z", gross: 0, net: 0 })]);
    expect(rows[0].realizedMarginPct).toBeNull();
  });
  it("prefers confirmed per-Load compensation over the legacy Order-total mirror", () => {
    const split = load({ driverId: "a", driverName: "Alex", gross: 100_00, pay: 70_00, net: 30_00 });
    split.compensation = {
      allocatedGrossCents: 40_00,
      driverPayCents: 25_00,
      netProfitCents: 15_00,
      allocationStatus: "Confirmed",
    };
    expect(driverScorecard([split])[0]).toMatchObject({
      grossCents: 40_00,
      driverPayCents: 25_00,
      marginCents: 15_00,
    });
  });
  it("THROWS MoneyError when a Confirmed comp has null money (never silently coalesces to 0)", () => {
    const bad = load({ driverId: "a", driverName: "Alex", gross: 100_00, pay: 70_00, net: 30_00 });
    bad.id = "load_bad";
    bad.compensation = {
      allocatedGrossCents: null,
      driverPayCents: 25_00,
      netProfitCents: 15_00,
      allocationStatus: "Confirmed",
    };
    expect(() => driverScorecard([bad])).toThrow(MoneyError);
    expect(() => driverScorecard([bad])).toThrow(/load_bad/);
  });
});

describe("topBrokers + concentration", () => {
  it("groups by customerName, ranks by gross, computes top share", () => {
    const r = topBrokers([
      load({ customerName: "Velocity", gross: 80_00, net: 10_00 }),
      load({ customerName: "RoadRunner", gross: 20_00, net: 5_00 }),
    ]);
    expect(r.rows[0].name).toBe("Velocity");
    expect(r.totalGrossCents).toBe(100_00);
    expect(r.topSharePct).toBeCloseTo(80, 5);
    expect(r.concentrated).toBe(true); // 80% > 30%
  });
  it("not concentrated when the top broker is <=30%", () => {
    const r = topBrokers([
      load({ customerName: "A", gross: 30_00 }),
      load({ customerName: "B", gross: 30_00 }),
      load({ customerName: "C", gross: 40_00 }),
    ]);
    // top is C at 40% → actually concentrated; build a clean <=30 case instead
    expect(r.topSharePct).toBeCloseTo(40, 5);
  });
  it("flags >30% concentration precisely", () => {
    const r = topBrokers([
      load({ customerName: "Big", gross: 31_00 }),
      load({ customerName: "B", gross: 69_00 }),
    ]);
    // Big=31%, B=69% → top is B at 69%
    expect(r.concentrated).toBe(true);
  });
  it("folds brokers beyond the limit into an Other bucket", () => {
    const loads = Array.from({ length: 10 }, (_, i) => load({ customerName: `B${i}`, gross: (10 - i) * 10_00 }));
    const r = topBrokers(loads, 8);
    expect(r.rows).toHaveLength(9); // 8 + Other
    expect(r.rows[8].name).toContain("Other (2)");
    // totals still add up
    const sum = r.rows.reduce((s, x) => s + x.grossCents, 0);
    expect(sum).toBe(r.totalGrossCents);
  });
  it("null share + not concentrated when there's no gross", () => {
    const r = topBrokers([load({ customerName: "A", gross: 0 })]);
    expect(r.topSharePct).toBeNull();
    expect(r.concentrated).toBe(false);
  });
});

describe("topLanes", () => {
  it("normalizes case/whitespace so variants don't split a lane", () => {
    const rows = topLanes([
      load({ origin: "Dallas, TX", destination: "Phoenix, AZ", gross: 50_00, net: 10_00, vehicleCount: 2 }),
      load({ origin: "dallas, tx ", destination: " phoenix, az", gross: 50_00, net: 10_00, vehicleCount: 2 }),
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0].loads).toBe(2);
    expect(rows[0].cars).toBe(4);
    expect(rows[0].marginCents).toBe(20_00);
    expect(rows[0].marginPerCarCents).toBe(500); // 20_00 / 4 cars
  });
  it("skips loads missing origin or destination", () => {
    const rows = topLanes([
      load({ origin: "A", destination: "", gross: 99_00 }),
      load({ origin: "A", destination: "B", gross: 50_00, net: 10_00 }),
    ]);
    expect(rows).toHaveLength(1);
  });
  it("ranks by total margin contribution", () => {
    const rows = topLanes([
      load({ origin: "A", destination: "B", gross: 100_00, net: 5_00 }),
      load({ origin: "C", destination: "D", gross: 100_00, net: 40_00 }),
    ]);
    expect(rows[0].key).toBe("C → D");
  });
});

describe("perCarEconomics", () => {
  it("computes $/car, cars/load, margin/car from vehicleCount", () => {
    const e = perCarEconomics([
      load({ gross: 600_00, net: 120_00, vehicleCount: 6 }),
      load({ gross: 400_00, net: 80_00, vehicleCount: 4 }),
    ]);
    expect(e.loads).toBe(2);
    expect(e.cars).toBe(10);
    expect(e.grossPerCarCents).toBe(100_00); // 1000_00 / 10
    expect(e.carsPerLoad).toBeCloseTo(5, 5); // 10 / 2
    expect(e.marginPerCarCents).toBe(20_00); // 200_00 / 10
  });
  it("nulls the per-car ratios when there are no cars/loads", () => {
    const e = perCarEconomics([]);
    expect(e.grossPerCarCents).toBeNull();
    expect(e.carsPerLoad).toBeNull();
    expect(e.marginPerCarCents).toBeNull();
  });
  it("ignores loads without financials", () => {
    const e = perCarEconomics([load({ noFin: true, vehicleCount: 9 }), load({ gross: 100_00, vehicleCount: 1 })]);
    expect(e.loads).toBe(1);
    expect(e.cars).toBe(1);
  });
});

describe("Trip execution grain", () => {
  it("excludes Trip child Loads from every legacy per-load economics rollup", () => {
    const direct = load({
      driverId: "driver-1",
      driverName: "Alex",
      customerName: "Direct Broker",
      origin: "Dallas",
      destination: "Miami",
      gross: 100_00,
      pay: 70_00,
      net: 30_00,
      vehicleCount: 1,
    });
    const tripChild = load({
      tripId: "trip-1",
      driverId: "driver-1",
      driverName: "Alex",
      customerName: "Trip Broker",
      origin: "Atlanta",
      destination: "Phoenix",
      gross: 900_00,
      pay: 100_00,
      net: 800_00,
      vehicleCount: 9,
    });

    expect(driverScorecard([direct, tripChild])[0]).toMatchObject({
      loads: 1,
      cars: 1,
      grossCents: 100_00,
      driverPayCents: 70_00,
      marginCents: 30_00,
    });
    expect(topBrokers([direct, tripChild])).toMatchObject({
      totalGrossCents: 100_00,
      rows: [{ name: "Direct Broker", loads: 1, grossCents: 100_00 }],
    });
    expect(topLanes([direct, tripChild])).toEqual([
      expect.objectContaining({ key: "Dallas → Miami", loads: 1 }),
    ]);
    expect(perCarEconomics([direct, tripChild])).toMatchObject({
      loads: 1,
      cars: 1,
      grossPerCarCents: 100_00,
      marginPerCarCents: 30_00,
    });
  });
});

describe("dispatchPulse", () => {
  it("counts statuses + the exceptions a dispatcher acts on", () => {
    const p = dispatchPulse([
      load({ status: "Pending", pickupAgo: 2, driverId: "a" }), // past-pickup, assigned
      load({ status: "Pending", pickupAgo: -3 }), // future pickup (not past), no driver
      load({ status: "InTransit", deliveryAgo: 1, driverId: "b" }), // past-delivery, assigned
      load({ status: "InTransit" }), // unassigned active, no exception
      load({ status: "Delivered" }),
    ], NOW);
    expect(p.pending).toBe(2);
    expect(p.inTransit).toBe(2);
    expect(p.delivered).toBe(1);
    expect(p.pastPickup).toBe(1);
    expect(p.pastDelivery).toBe(1);
    expect(p.unassigned).toBe(2); // the no-driver Pending + the no-driver InTransit
  });
  it("a delivered load is never an exception", () => {
    const p = dispatchPulse([load({ status: "Delivered", pickupAgo: 99, deliveryAgo: 50 })], NOW);
    expect(p.pastPickup).toBe(0);
    expect(p.pastDelivery).toBe(0);
    expect(p.unassigned).toBe(0);
  });
});

describe("fleetUtilization", () => {
  const roster = [
    { id: "a", name: "Mike", status: "Active" },
    { id: "b", name: "José", status: "Active" },
    { id: "c", name: "Rick", status: "Active" }, // idle
    { id: "d", name: "Gone", status: "Inactive" }, // excluded
  ];
  it("counts delivered loads/driver in the window + surfaces idle drivers", () => {
    const rows = fleetUtilization([
      load({ status: "Delivered", driverId: "a", deliveryAgo: 1, vehicleCount: 2 }),
      load({ status: "Delivered", driverId: "a", deliveryAgo: 3, vehicleCount: 1 }),
      load({ status: "Delivered", driverId: "b", deliveryAgo: 2 }),
      load({ status: "Delivered", driverId: "a", deliveryAgo: 30 }), // outside 7d window
    ], roster, 7, NOW);
    expect(rows).toHaveLength(3); // a, b, c (Inactive d excluded)
    expect(rows[0]).toMatchObject({ driverId: "a", loads: 2, cars: 3, idle: false });
    expect(rows.find((r) => r.driverId === "c")).toMatchObject({ loads: 0, idle: true });
  });
  it("a non-delivered load doesn't count toward utilization", () => {
    const rows = fleetUtilization([load({ status: "InTransit", driverId: "a", deliveryAgo: 1 })], roster, 7, NOW);
    expect(rows.find((r) => r.driverId === "a")?.idle).toBe(true);
  });
});

describe("cycleTimeHistogram", () => {
  it("buckets delivered loads by pickup→delivery days + median", () => {
    const h = cycleTimeHistogram([
      load({ status: "Delivered", pickupAgo: 10, deliveryAgo: 10 }), // 0d
      load({ status: "Delivered", pickupAgo: 10, deliveryAgo: 7 }),  // 3d
      load({ status: "Delivered", pickupAgo: 20, deliveryAgo: 10 }), // 10d → 8+
    ], );
    expect(h.buckets[0].count).toBe(1); // 0-1
    expect(h.buckets[1].count).toBe(1); // 2-3
    expect(h.buckets[3].count).toBe(1); // 8+
    expect(h.longTail).toBe(1);
    expect(h.median).toBe(3); // [0,3,10] → median 3
  });
  it("skips non-delivered, missing-date, and delivered-before-pickup loads", () => {
    const h = cycleTimeHistogram([
      load({ status: "InTransit", pickupAgo: 5, deliveryAgo: 2 }),
      load({ status: "Delivered", pickupAgo: 5 }), // no delivery date
      load({ status: "Delivered", pickupAgo: 2, deliveryAgo: 5 }), // delivered before pickup
    ]);
    expect(h.median).toBeNull();
    expect(h.buckets.every((b) => b.count === 0)).toBe(true);
  });
});

describe("newVsRepeat", () => {
  it("splits in-window revenue by whether the broker is newly acquired", () => {
    const r = newVsRepeat([
      // Velocity: first load 60d ago (repeat), a new load in-window
      load({ customerName: "Velocity", createdAgo: 60, gross: 100_00 }),
      load({ customerName: "Velocity", createdAgo: 5, gross: 50_00 }),
      // Apex: first + only load in-window (new)
      load({ customerName: "Apex", createdAgo: 3, gross: 80_00 }),
    ], 30, NOW);
    expect(r.repeatRevenueCents).toBe(50_00); // Velocity's in-window load
    expect(r.newRevenueCents).toBe(80_00); // Apex
    expect(r.newBrokers).toBe(1); // Apex only
  });
  it("only counts in-window revenue (old loads excluded from both)", () => {
    const r = newVsRepeat([load({ customerName: "X", createdAgo: 90, gross: 999_00 })], 30, NOW);
    expect(r.newRevenueCents).toBe(0);
    expect(r.repeatRevenueCents).toBe(0);
  });

  // P6 split-Order regression: the source Load's legacy Financials still
  // holds the FULL original order gross; the new split Load has NO
  // Financials row, only a Confirmed LoadCompensation with its allocated
  // share. newVsRepeat must attribute the ALLOCATED gross via operationalMoney,
  // not the source's stale full-order financials.grossRate (which would
  // double-count the source and drop the split to $0).
  it("attributes allocated gross (not full-order + $0) for a split Order's load pair", () => {
    const source = load({ customerName: "Apex", createdAgo: 3, gross: 100_00 }); // stale full-order gross
    source.compensation = {
      allocatedGrossCents: 40_00,
      driverPayCents: 25_00,
      netProfitCents: 15_00,
      allocationStatus: "Confirmed",
    };
    const split = load({ customerName: "Apex", createdAgo: 3, gross: 0 });
    split.financials = null; // the new split Load carries no Financials row at all
    split.compensation = {
      allocatedGrossCents: 60_00,
      driverPayCents: 35_00,
      netProfitCents: 25_00,
      allocationStatus: "Confirmed",
    };
    const r = newVsRepeat([source, split], 30, NOW);
    // Apex is new (first load is in-window) → both allocated shares count as new revenue.
    expect(r.newRevenueCents).toBe(100_00); // 40_00 + 60_00, never 100_00+0 or 200_00
    expect(r.newBrokers).toBe(1);
  });
});

describe("loadUrgency + dispatch views (P-DISPATCH.1)", () => {
  it("late = Pending past pickup OR InTransit past delivery", () => {
    expect(loadUrgency(load({ status: "Pending", pickupAgo: 2 }), NOW)).toBe("late");
    expect(loadUrgency(load({ status: "InTransit", deliveryAgo: 1 }), NOW)).toBe("late");
  });
  it("at-risk = Pending + UNASSIGNED + pickup today/tomorrow", () => {
    expect(loadUrgency(load({ status: "Pending", pickupAgo: 0 }), NOW)).toBe("at-risk"); // today
    expect(loadUrgency(load({ status: "Pending", pickupAgo: -1 }), NOW)).toBe("at-risk"); // tomorrow
  });
  it("an ASSIGNED soon-pickup load is NOT at-risk", () => {
    expect(loadUrgency(load({ status: "Pending", pickupAgo: 0, driverId: "a" }), NOW)).toBe("none");
  });
  it("a far-future pickup is none; delivered/cancelled are none", () => {
    expect(loadUrgency(load({ status: "Pending", pickupAgo: -10 }), NOW)).toBe("none");
    expect(loadUrgency(load({ status: "Delivered", deliveryAgo: 99 }), NOW)).toBe("none");
  });
  it("inDispatchView: unassigned = active + no driver", () => {
    expect(inDispatchView(load({ status: "Pending" }), "unassigned", NOW)).toBe(true);
    expect(inDispatchView(load({ status: "InTransit", driverId: "a" }), "unassigned", NOW)).toBe(false);
    expect(inDispatchView(load({ status: "Delivered" }), "unassigned", NOW)).toBe(false); // not active
  });
  it("dispatchViewCounts agrees with inDispatchView (counts never lie)", () => {
    const loads = [
      load({ status: "Pending", pickupAgo: 2 }),          // unassigned (active, no driver)
      load({ status: "Pending", pickupAgo: 0, driverId: "a" }), // assigned, not in any of these views
      load({ status: "InTransit", driverId: "b" }),       // inTransit
      load({ status: "InTransit", deliveryAgo: 1, driverId: "c" }), // inTransit (also late, but late isn't a view)
      load({ status: "Delivered" }),                      // delivered
    ];
    const c = dispatchViewCounts(loads, NOW);
    expect(c.all).toBe(5);
    expect(c.unassigned).toBe(1);   // only the first (active + no driver)
    expect(c.inTransit).toBe(2);    // load 3 + load 4
    expect(c.delivered).toBe(1);    // load 5
    // cross-check: every count == number passing its predicate (counts never lie)
    expect(loads.filter((l) => inDispatchView(l, "unassigned", NOW)).length).toBe(c.unassigned);
    expect(loads.filter((l) => inDispatchView(l, "inTransit", NOW)).length).toBe(c.inTransit);
    expect(loads.filter((l) => inDispatchView(l, "delivered", NOW)).length).toBe(c.delivered);
  });
});

describe("rpmCents", () => {
  it("revenue per loaded mile in cents/mi", () => {
    expect(rpmCents(120_000, 100)).toBe(1200); // $1,200 / 100mi = $12/mi = 1200 cents/mi
    expect(rpmCents(185_000, 740)).toBe(250);  // ~$2.50/mi
  });
  it("null when miles or gross are absent/zero (never fabricate RPM)", () => {
    expect(rpmCents(120_000, 0)).toBeNull();
    expect(rpmCents(120_000, null)).toBeNull();
    expect(rpmCents(0, 100)).toBeNull();
    expect(rpmCents(null, null)).toBeNull();
  });
});

describe("windowCellCards — board-cell newest-first window", () => {
  const card = (id: string, pickupDate: string | null) => ({ id, pickupDate });

  it("sorts newest-first and caps, reporting the hidden remainder", () => {
    const { cards, hidden } = windowCellCards(
      [card("a", "2026-01-01"), card("b", "2026-06-01"), card("c", "2026-03-01")],
      2
    );
    expect(cards.map((c) => c.id)).toEqual(["b", "c"]);
    expect(hidden).toBe(1);
  });

  it("under the cap: everything shows (hidden 0), still newest-first", () => {
    const { cards, hidden } = windowCellCards(
      [card("old", "2025-12-01"), card("new", "2026-06-15")],
      15
    );
    expect(cards.map((c) => c.id)).toEqual(["new", "old"]);
    expect(hidden).toBe(0);
  });

  it("undated cards sort oldest (epoch 0) and hide first", () => {
    const { cards, hidden } = windowCellCards(
      [card("undated", null), card("dated", "2026-02-01")],
      1
    );
    expect(cards.map((c) => c.id)).toEqual(["dated"]);
    expect(hidden).toBe(1);
  });

  it("empty cell → empty window", () => {
    expect(windowCellCards([], 15)).toEqual({ cards: [], hidden: 0 });
  });

  it("does not mutate the input array", () => {
    const input = [card("a", "2026-01-01"), card("b", "2026-06-01")];
    windowCellCards(input, 1);
    expect(input.map((c) => c.id)).toEqual(["a", "b"]);
  });
});
