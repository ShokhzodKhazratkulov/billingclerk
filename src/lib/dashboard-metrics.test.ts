import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { arAging, billingPipeline, dashboardDrillAmount, avgProfitPerLoad, outstandingAR, topOverdueByCustomer, pendingDriverPay, loadsInAgingBucket, loadsInPipeline, resolveDrill, type LoadLike } from "./dashboard-metrics";
import { dispatchViewCounts, type EngineLoad } from "./cockpit-engine";

const NOW = new Date("2026-06-29T00:00:00Z").getTime();
const daysAgo = (n: number) => new Date(NOW - n * 86_400_000).toISOString();

const open = (grossRate: number, dueDaysAgo: number | null): LoadLike => ({
  status: "Delivered",
  financials: { grossRate, invoiceStatus: "Invoiced", dueDate: dueDaysAgo == null ? null : daysAgo(dueDaysAgo) },
});

describe("arAging — bucket open invoices by days past due (integer cents)", () => {
  it("buckets current/31-60/61-90/90+ and totals", () => {
    const loads = [
      open(100000, 10),   // current (≤30)
      open(50000, 45),    // 31-60
      open(25000, 75),    // 61-90
      open(30000, 120),   // 90+
      open(40000, null),  // no due date → current
      { status: "Delivered", financials: { grossRate: 99999, invoiceStatus: "Paid" } }, // paid → excluded
    ];
    const b = arAging(loads, NOW);
    expect(b.current).toBe(140000);   // 100000 + 40000
    expect(b.d31_60).toBe(50000);
    expect(b.d61_90).toBe(25000);
    expect(b.d90plus).toBe(30000);
    expect(b.total).toBe(245000);     // all open, paid excluded
    expect(b.overdue).toBe(105000);   // 31+ only
  });
  it("is all-zero with no open invoices", () => {
    const b = arAging([{ status: "Delivered", financials: { grossRate: 5000, invoiceStatus: "Paid" } }], NOW);
    expect(b.total).toBe(0);
    expect(b.overdue).toBe(0);
  });

  it("ages only the balance remaining after receipts and approved write-offs", () => {
    const partial: LoadLike = {
      status: "Delivered",
      financials: {
        grossRate: 100_000,
        paidAmountCents: 60_000,
        writeOffCents: 5_000,
        invoiceStatus: "Overdue",
        dueDate: daysAgo(45),
      },
    };
    expect(arAging([partial], NOW)).toMatchObject({ total: 35_000, d31_60: 35_000, overdue: 35_000 });
    expect(outstandingAR([partial])).toBe(35_000);
    expect(billingPipeline([partial]).sent).toBe(35_000);
  });
});

describe("billingPipeline — delivered→sent→paid (cents)", () => {
  it("splits unbilled (delivered not invoiced) / sent / paid", () => {
    const loads: LoadLike[] = [
      { status: "Delivered", financials: { grossRate: 10000, invoiceStatus: "Pending" } }, // unbilled
      { status: "Delivered", financials: { grossRate: 20000, invoiceStatus: "Invoiced" } }, // sent
      { status: "Delivered", financials: { grossRate: 30000, invoiceStatus: "Paid" } },     // paid
      { status: "InTransit", financials: { grossRate: 99999, invoiceStatus: "Pending" } },  // not delivered → ignored
    ];
    const p = billingPipeline(loads);
    expect(p.unbilled).toBe(10000);
    expect(p.sent).toBe(20000);
    expect(p.paid).toBe(30000);
  });

  it("counts Overdue as billed AR (sent), NOT unbilled — an Overdue invoice was sent", () => {
    // Regression: prod's 175 unpaid invoices carry invoiceStatus 'Overdue'. The
    // old Sent/Invoiced-only branch let them fall through to `unbilled` (delivered
    // + not-Sent/Invoiced), painting $80k of open AR as unbilled leakage — the
    // opposite of the truth. Overdue must land in `sent` and reconcile with AR.
    const loads: LoadLike[] = [
      { status: "Delivered", financials: { grossRate: 8000, invoiceStatus: "Overdue" } },
      { status: "Delivered", financials: { grossRate: 5000, invoiceStatus: "Sent" } },
    ];
    const p = billingPipeline(loads);
    expect(p.unbilled).toBe(0);
    expect(p.sent).toBe(13000);
    // The drill-down predicate must agree (Overdue is `sent`, never `unbilled`).
    expect(loadsInPipeline(loads, "unbilled")).toHaveLength(0);
    expect(loadsInPipeline(loads, "sent")).toHaveLength(2);
  });
});

describe("avgProfitPerLoad / outstandingAR / pendingDriverPay", () => {
  it("avgProfitPerLoad averages netProfit over delivered loads", () => {
    const loads: LoadLike[] = [
      { status: "Delivered", financials: { netProfit: 30000 } },
      { status: "Delivered", financials: { netProfit: 50000 } },
    ];
    expect(avgProfitPerLoad(loads)).toBe(40000);
  });
  it("avgProfitPerLoad is 0 with no delivered loads", () => {
    expect(avgProfitPerLoad([{ status: "Pending", financials: { netProfit: 1 } }])).toBe(0);
  });
  it("outstandingAR sums all open invoices", () => {
    expect(outstandingAR([open(10000, 5), open(20000, 40), { financials: { grossRate: 9, invoiceStatus: "Paid" } }])).toBe(30000);
  });
  it("pendingDriverPay sums driverPay on delivered + unsettled loads", () => {
    const loads: LoadLike[] = [
      { status: "Delivered", settledOnSettlementId: null, financials: { driverPay: 70000 } },
      { status: "Delivered", settledOnSettlementId: "s1", financials: { driverPay: 50000 } }, // already settled → excluded
    ];
    expect(pendingDriverPay(loads)).toBe(70000);
  });

  // P6 split-Order regression: the source Load keeps the FULL original order's
  // driverPay in legacy Financials; the new split Load carries NO Financials
  // row at all — only a Confirmed LoadCompensation with the reduced,
  // allocated driverPayCents. A direct `financials.driverPay` read would
  // count the source's stale full-order pay and $0 for the split (or double
  // it, depending which "wins"); pendingDriverPay must count the split's
  // allocated driverPayCents via the canonical money grain.
  it("pendingDriverPay counts the split Load's allocated driverPayCents, not the source's stale full-order pay", () => {
    const source: LoadLike = {
      status: "Delivered",
      settledOnSettlementId: null,
      financials: { driverPay: 70000 }, // stale: the FULL original order's driver pay
      compensation: {
        allocatedGrossCents: 40000,
        driverPayCents: 28000,
        netProfitCents: 12000,
        allocationStatus: "Confirmed",
      },
    };
    const split: LoadLike = {
      status: "Delivered",
      settledOnSettlementId: null,
      financials: null, // no Financials row at all on the new split Load
      compensation: {
        allocatedGrossCents: 60000,
        driverPayCents: 42000,
        netProfitCents: 18000,
        allocationStatus: "Confirmed",
      },
    };
    // 28000 (source's allocated share) + 42000 (split's allocated share) = 70000.
    expect(pendingDriverPay([source, split])).toBe(70000);
  });

  it("excludes Trip children from direct-load pay, average, and their drill rows", () => {
    const direct: LoadLike = {
      status: "Delivered",
      settledOnSettlementId: null,
      financials: { grossRate: 100_000, driverPay: 70_000, netProfit: 30_000 },
    };
    const tripChild: LoadLike = {
      tripId: "trip-1",
      status: "Delivered",
      settledOnSettlementId: null,
      financials: { grossRate: 500_000, driverPay: 10_000, netProfit: 490_000 },
    };

    expect(pendingDriverPay([direct, tripChild])).toBe(70_000);
    expect(avgProfitPerLoad([direct, tripChild])).toBe(30_000);
    expect(resolveDrill([direct, tripChild], { kind: "pendingDriverPay" })).toEqual([direct]);
    expect(resolveDrill([direct, tripChild], { kind: "avgProfit" })).toEqual([direct]);
  });
});

describe("drill-down filters match the summing functions (count/total integrity)", () => {
  const loads = [
    open(100000, 10),   // current
    open(50000, 45),    // 31-60
    open(25000, 75),    // 61-90
    open(30000, 120),   // 90+
    open(40000, null),  // current (no due)
    { status: "Delivered", financials: { grossRate: 99999, invoiceStatus: "Paid" } }, // excluded
  ];

  it("loadsInAgingBucket sums back to arAging buckets", () => {
    const b = arAging(loads, NOW);
    const sum = (ls: LoadLike[]) => ls.reduce((s, l) => s + (l.financials?.grossRate ?? 0), 0);
    expect(sum(loadsInAgingBucket(loads, "current", NOW))).toBe(b.current);
    expect(sum(loadsInAgingBucket(loads, "d31_60", NOW))).toBe(b.d31_60);
    expect(sum(loadsInAgingBucket(loads, "d61_90", NOW))).toBe(b.d61_90);
    expect(sum(loadsInAgingBucket(loads, "d90plus", NOW))).toBe(b.d90plus);
    expect(sum(loadsInAgingBucket(loads, "overdue", NOW))).toBe(b.overdue);
    expect(sum(loadsInAgingBucket(loads, "all", NOW))).toBe(b.total);
  });

  it("loadsInPipeline sums back to billingPipeline segments", () => {
    const pl: LoadLike[] = [
      { status: "Delivered", financials: { grossRate: 10000, invoiceStatus: "Pending" } },
      { status: "Delivered", financials: { grossRate: 20000, invoiceStatus: "Invoiced" } },
      { status: "Delivered", financials: { grossRate: 30000, invoiceStatus: "Paid" } },
    ];
    const p = billingPipeline(pl);
    const sum = (ls: LoadLike[]) => ls.reduce((s, l) => s + (l.financials?.grossRate ?? 0), 0);
    expect(sum(loadsInPipeline(pl, "unbilled"))).toBe(p.unbilled);
    expect(sum(loadsInPipeline(pl, "sent"))).toBe(p.sent);
    expect(sum(loadsInPipeline(pl, "paid"))).toBe(p.paid);
  });

  it("resolveDrill routes each key to the right subset", () => {
    expect(resolveDrill(loads, { kind: "aging", bucket: "overdue" }, NOW)).toHaveLength(3);
    expect(resolveDrill(loads, { kind: "outstandingAR" }, NOW)).toHaveLength(5);
  });

  it("drawer amounts reconcile with AR after receipts, write-offs and split allocation", () => {
    const partial: LoadLike = {
      status: "Delivered",
      financials: {
        grossRate: 100_000,
        invoiceAccessorialCents: 5_000,
        paidAmountCents: 25_000,
        writeOffCents: 10_000,
        invoiceStatus: "Sent",
        dueDate: daysAgo(45),
      },
    };
    const split: LoadLike = {
      status: "Delivered",
      financials: { grossRate: 120_000, invoiceStatus: "Invoiced", dueDate: daysAgo(60) },
      compensation: { allocationStatus: "Confirmed", allocatedGrossCents: 40_000, driverPayCents: 20_000, netProfitCents: 20_000 },
    };
    const rows = [partial, split];
    const sum = (basis: "gross" | "openBalance") =>
      rows.reduce((cents, row) => cents + dashboardDrillAmount(row, basis), 0);
    expect(dashboardDrillAmount(partial, "openBalance")).toBe(70_000);
    expect(dashboardDrillAmount(split, "gross")).toBe(40_000);
    expect(sum("openBalance")).toBe(outstandingAR(rows));
    expect(sum("openBalance")).toBe(arAging(rows, NOW).overdue);
    expect(sum("openBalance")).toBe(billingPipeline(rows).sent);
    expect(sum("gross")).toBe(140_000);
  });
});

describe("topOverdueByCustomer", () => {
  it("groups 31+ day balances by customer, largest first", () => {
    const loads = [
      { ...open(100000, 45), customerName: "TMC" },
      { ...open(50000, 95), customerName: "TMC" },
      { ...open(80000, 40), customerName: "Acme" },
      { ...open(10000, 5), customerName: "NotOverdue" }, // current → excluded
    ];
    const top = topOverdueByCustomer(loads, NOW);
    expect(top[0]).toEqual({ name: "TMC", cents: 150000, days: 95 });
    expect(top[1]).toEqual({ name: "Acme", cents: 80000, days: 40 });
    expect(top.find((c) => c.name === "NotOverdue")).toBeUndefined();
  });
});

describe("daysPastDue day-boundary correctness (calendar days, not 24h instants)", () => {
  // Regression: the old implementation floored an epoch-instant diff, so an
  // invoice due 31 CALENDAR days ago but < 31×24h ago (time-of-day earlier than
  // now's) was still counted "current" — silently understating overdue AR.
  // dayNumberUTC is the single day-math authority (date-utils.ts).
  it("an invoice due 31 calendar days ago is overdue even when the instant gap is 30.25 days", () => {
    const now = new Date("2026-07-31T02:00:00Z").getTime();
    const loads = [{
      status: "Delivered",
      financials: { grossRate: 77700, invoiceStatus: "Invoiced", dueDate: "2026-06-30T20:00:00Z" },
    }];
    const b = arAging(loads, now);
    expect(b.overdue).toBe(77700);
    expect(b.d31_60).toBe(77700);
    expect(b.current).toBe(0);
    expect(loadsInAgingBucket(loads, "d31_60", now)).toHaveLength(1);
    expect(topOverdueByCustomer(loads.map(l => ({ ...l, customerName: "Edge Broker" })), now)).toHaveLength(1);
  });
});

describe("Cancelled loads leak into NO money aggregation (dormant structural guard)", () => {
  // Every dispatch view excludes Cancelled; before this fix no money aggregation
  // did. A Cancelled load carrying a stale non-Paid (or even Paid) invoiceStatus
  // must not move AR, the pipeline, or the drill-down subsets. Prod has 0 such
  // loads today, so these numbers are unchanged in prod — this pins the guard.
  const cancelledOpen: LoadLike = {
    status: "Cancelled",
    financials: { grossRate: 500000, invoiceStatus: "Overdue", dueDate: daysAgo(90) },
  };
  const cancelledPaid: LoadLike = {
    status: "Cancelled",
    financials: { grossRate: 300000, invoiceStatus: "Paid" },
  };
  const liveOpen: LoadLike = {
    status: "Delivered",
    financials: { grossRate: 100000, invoiceStatus: "Invoiced", dueDate: daysAgo(45) },
  };

  it("keeps issued debt when the operational load is cancelled", () => {
    const b = arAging([liveOpen, cancelledOpen], NOW);
    expect(b.total).toBe(600000);
    expect(b.overdue).toBe(600000);
    expect(outstandingAR([liveOpen, cancelledOpen])).toBe(600000);
  });

  it("retains billed cancelled invoices but excludes cancelled unbilled work", () => {
    const p = billingPipeline([liveOpen, cancelledOpen, cancelledPaid,
      { status: "Cancelled", financials: { grossRate: 9999, invoiceStatus: "Pending" } }]);
    expect(p).toEqual({ sent: 600000, paid: 300000, unbilled: 0 });
  });

  it("includes the preserved debt in matching drills", () => {
    const set = [liveOpen, cancelledOpen, cancelledPaid];
    expect(loadsInAgingBucket(set, "all", NOW)).toHaveLength(2);
    expect(loadsInAgingBucket(set, "overdue", NOW)).toHaveLength(2);
    expect(loadsInPipeline(set, "sent")).toHaveLength(2);
    expect(loadsInPipeline(set, "paid")).toHaveLength(1);
    expect(resolveDrill(set, { kind: "outstandingAR" })).toHaveLength(2);
  });

  it("preserves the cancelled invoice in overdue customer balances", () => {
    const top = topOverdueByCustomer([
      { ...liveOpen, customerName: "Live Broker" },
      { ...cancelledOpen, customerName: "Cancelled Broker" },
    ], NOW);
    expect(top).toHaveLength(2);
    expect(top[0]).toMatchObject({ name: "Cancelled Broker", cents: 500000 });
  });
});

describe("Fix-1 parity — dashboard Unassigned tile === /dispatch badge (single source)", () => {
  // The dashboard tile used `loads.filter(l => !l.driverId).length` (ANY status);
  // the /dispatch badge uses dispatchViewCounts(...).unassigned (active + no
  // driver). Same data, two predicates — they diverge the moment a Delivered or
  // Cancelled driverless load exists. The tile now reads the SAME source, so the
  // two counts must be identical over a fixture that contains exactly those
  // divergence cases. LoadLike and EngineLoad share the {status, driverId} shape
  // these predicates read, so one fixture drives both.
  type ParityLoad = LoadLike & EngineLoad;
  const fixture: ParityLoad[] = [
    { status: "Pending", driverId: null },                 // unassigned (counts)
    { status: "InTransit", driverId: null },               // unassigned (counts)
    { status: "Pending", driverId: "d1" },                 // assigned (no)
    { status: "Delivered", driverId: null },               // driverless but DONE — must NOT count
    { status: "Cancelled", driverId: null },               // driverless but CANCELLED — must NOT count
    { status: "Delivered", driverId: "d2" },               // assigned + done (no)
  ];

  it("the shared predicate counts 2 active unassigned over the divergence fixture", () => {
    expect(dispatchViewCounts(fixture).unassigned).toBe(2); // only Pending + InTransit driverless
  });

  // SOURCE-LEVEL pin (defect-guards idiom): a behavioral tile===badge assertion
  // here would be tautological — the tile's count lives inside page.tsx's
  // useMemo, so both sides of the comparison would call dispatchViewCounts and
  // the test could never fail. What actually protects the invariant is that
  // page.tsx CALLS the shared predicate instead of re-implementing it — so pin
  // exactly that: the naive any-status `!l.driverId` count must never return to
  // page.tsx, and the dispatchViewCounts derivation must stay.
  it("page.tsx derives the tile from dispatchViewCounts, not a naive !driverId filter", () => {
    const page = readFileSync(join(process.cwd(), "src", "app", "page-content.tsx"), "utf8");
    expect(page).toMatch(/unassignedCount:\s*dispatchViewCounts\(loads\)\.unassigned/);
    // The old bug: `loads.filter((l) => !l.driverId).length` (ANY status).
    expect(page).not.toMatch(/filter\(\s*\(?l\)?\s*=>\s*!l\.driverId\s*\)?\s*\)\.length/);
  });

  it("the naive old predicate would have OVER-counted (regression proof)", () => {
    const naive = fixture.filter((l) => !l.driverId).length; // the old tile math
    const correct = dispatchViewCounts(fixture).unassigned;
    expect(naive).toBe(4);   // Pending + InTransit + Delivered + Cancelled driverless
    expect(correct).toBe(2); // the fix drops the Delivered + Cancelled ones
    expect(naive).not.toBe(correct);
  });
});

describe("COD exclusion — a cash-at-delivery load is OFF the AR books (owner rule)", () => {
  // OWNER RULE (locked): a COD load is collected as cash at delivery and settled
  // with the driver off-system, so it must NEVER count toward any money/AR
  // aggregation — arAging buckets, outstanding AR, billing pipeline, overdue-by-
  // broker, or the drill-downs. countsForMoney is the single exclusion authority.
  const bill = (grossRate: number, dueDaysAgo: number): LoadLike => ({
    status: "Delivered",
    paymentMethod: "BILL",
    financials: { grossRate, invoiceStatus: "Overdue", dueDate: daysAgo(dueDaysAgo) },
  });
  const cod = (grossRate: number, dueDaysAgo: number): LoadLike => ({
    status: "Delivered",
    paymentMethod: "COD",
    financials: { grossRate, invoiceStatus: "Overdue", dueDate: daysAgo(dueDaysAgo) },
  });

  it("arAging excludes COD from every bucket + total", () => {
    const b = arAging([bill(100000, 45), cod(500000, 45)], NOW);
    expect(b.d31_60).toBe(100000); // only the BILL load
    expect(b.total).toBe(100000);  // COD's $5,000 is NOT counted
    expect(b.overdue).toBe(100000);
  });

  it("outstandingAR excludes COD", () => {
    expect(outstandingAR([bill(100000, 45), cod(999999, 45)])).toBe(100000);
  });

  it("billingPipeline excludes COD from the sent slice", () => {
    const p = billingPipeline([bill(100000, 45), cod(999999, 45)]);
    expect(p.sent).toBe(100000);
  });

  it("topOverdueByCustomer excludes COD", () => {
    const rows = topOverdueByCustomer([
      { ...bill(100000, 45), customerName: "Acme" },
      { ...cod(999999, 45), customerName: "CashCo" },
    ], NOW);
    expect(rows).toHaveLength(1);
    expect(rows[0].name).toBe("Acme");
  });

  it("the aging drill-down subset excludes COD (count reconciles with the bucket)", () => {
    const loads = [bill(100000, 45), cod(999999, 45)];
    expect(loadsInAgingBucket(loads, "overdue", NOW)).toHaveLength(1);
    expect(resolveDrill(loads, { kind: "outstandingAR" }, NOW)).toHaveLength(1);
  });

  it("undefined paymentMethod is treated as BILL (legacy call sites keep counting)", () => {
    // A load with NO paymentMethod selected must still count (back-compat).
    const legacy: LoadLike = { status: "Delivered", financials: { grossRate: 7000, invoiceStatus: "Invoiced", dueDate: daysAgo(45) } };
    expect(arAging([legacy], NOW).total).toBe(7000);
  });
});
