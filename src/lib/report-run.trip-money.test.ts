import { describe, it, expect } from "vitest";
import {
  harmonizeDegradedTripMoney,
  toReportRow,
  toReportRowResilient,
  type RawReportLoad,
} from "./report-run";
import type { ReportRow } from "./report-fields";

/**
 * report-run.ts Trip-MONEY unit tests — split out of report-run.test.ts at the
 * LOC ceiling. These pin the four defects the 2026-08-25 Trip report fix closed
 * and the review follow-ups on its degrade path: Rate provenance (A), COD Trip
 * scoping (B), MoneyError degradation instead of a 500 (D), one money
 * vocabulary per artifact (F3), and a preserved driver report whose amount
 * failed validation (F4). The sibling file keeps the money-grain fallback,
 * Order-level AR, vehicle projection and where-builder pins.
 */

const BASE: RawReportLoad = {
  id: "load1",
  loadNumber: "L-1001",
  status: "Delivered",
  origin: "Miami, FL",
  destination: "Dallas, TX",
  vehicleInfo: "2022 Honda Civic",
  vin: "1HGCV1F34NA000001",
  vehicleCount: 1,
  pickupDate: new Date("2026-06-01T00:00:00.000Z"),
  deliveryDate: new Date("2026-06-05T00:00:00.000Z"),
  createdAt: new Date("2026-05-30T00:00:00.000Z"),
  paymentTerms: "Net 30",
  paymentMethod: "BILL",
  customerName: "Acme Logistics",
  driver: { name: "Ravshan" },
  customer: { name: "Acme Logistics", mcNumber: "MC123", email: "ap@acme.com", phone: "555-0100" },
  financials: null,
  compensation: null,
  order: null,
  assignedVehicles: [],
  codCollection: null,
  _count: { inspections: 0, documents: 0, operationsExceptions: 0 },
  tripLoads: [],
};

/**
 * HS-11 (defect A): the row Rate falls back to the legacy per-Load Financials
 * when no Confirmed LoadCompensation exists, while the Trip summary refuses
 * non-Confirmed money. One artifact then said "Not confirmed" at the top and
 * printed real dollars per row. The number stays (the custom report builder and
 * report-aggregate.ts share that fallback); its PROVENANCE now travels with it.
 */
describe("toReportRow — Rate provenance (defect A / C-5)", () => {
  const trip = {
    id: "trip-1",
    tripNumber: "TRIP-000001",
    status: "Completed",
    driver: null,
    truck: null,
    trailer: null,
    plannedMiles: null,
    actualMiles: null,
    _count: { stops: 2, tripLoads: 1, movements: 1 },
    compensations: [] as RawReportLoad["tripLoads"][number]["trip"]["compensations"],
  };

  it("marks a legacy rate under an unconfirmed Trip as legacy, not as Trip money", () => {
    const row = toReportRow({
      ...BASE,
      financials: {
        grossRate: 215_000,
        driverPay: null,
        netProfit: null,
        invoiceStatus: "Invoiced",
        invoiceNumber: "INV-1",
        dueDate: null,
        paidDate: null,
      },
      compensation: {
        allocatedGrossCents: 215_000,
        driverPayCents: 150_500,
        netProfitCents: 64_500,
        allocationStatus: "Draft",
      },
      tripLoads: [{ trip, movements: [{ status: "Delivered" }] }],
    });
    // The Trip total refuses the draft; the row must not silently disagree.
    expect(row.trip?.grossCents).toBeNull();
    expect(row.financials?.grossRate).toBe(215_000);
    expect(row.financials?.grossRateBasis).toBe("legacy");
  });

  it("marks a Confirmed allocation as confirmed and an absent rate as unknown", () => {
    const confirmed = toReportRow({
      ...BASE,
      financials: { grossRate: 999_999, driverPay: null, netProfit: null, invoiceStatus: null, invoiceNumber: null, dueDate: null, paidDate: null },
      compensation: { allocatedGrossCents: 120_000, driverPayCents: 84_000, netProfitCents: 36_000, allocationStatus: "Confirmed" },
    });
    expect(confirmed.financials).toMatchObject({ grossRate: 120_000, grossRateBasis: "confirmed" });

    const unknown = toReportRow({
      ...BASE,
      financials: { grossRate: null, driverPay: null, netProfit: null, invoiceStatus: "Pending", invoiceNumber: null, dueDate: null, paidDate: null },
    });
    expect(unknown.financials).toMatchObject({ grossRate: null, grossRateBasis: null });
  });
});

/**
 * Defect B: CodCollection is Load-grain and carries its own Trip scope. Reading
 * it unscoped printed cash collected on another Trip (or on Direct work) as
 * THIS Trip's collection the moment a Load was removed and re-added.
 */
describe("toReportRow — COD is scoped to the reporting Trip (defect B / C-5)", () => {
  const trip = {
    id: "trip-b",
    tripNumber: "TRIP-000002",
    status: "AllDelivered",
    driver: null,
    truck: null,
    trailer: null,
    plannedMiles: null,
    actualMiles: null,
    _count: { stops: 2, tripLoads: 1, movements: 1 },
    compensations: [] as RawReportLoad["tripLoads"][number]["trip"]["compensations"],
  };

  function evidenceFor(codTripId: string | null) {
    return toReportRow({
      ...BASE,
      paymentMethod: "COD",
      codCollection: { amountCents: 90_000, tripId: codTripId },
      tripLoads: [{ trip, movements: [{ status: "Delivered" }] }],
    }).tripEvidence;
  }

  it("counts cash collected under this Trip", () => {
    expect(evidenceFor("trip-b")).toMatchObject({
      codReportedCents: 90_000,
      codOutsideTrip: false,
    });
  });

  it("excludes another Trip's cash and says so instead of dropping it silently", () => {
    expect(evidenceFor("trip-other")).toMatchObject({
      codReportedCents: null,
      codOutsideTrip: true,
    });
  });

  it("excludes Direct (all-null scope) cash from a Trip closeout", () => {
    expect(evidenceFor(null)).toMatchObject({
      codReportedCents: null,
      codOutsideTrip: true,
    });
  });
});

/**
 * Defect D: an uncaught MoneyError inside ONE row used to 500 the entire report
 * surface. The row's money degrades to explicit nulls (never 0) with a reason;
 * a structural defect is not a money problem and still throws.
 */
describe("toReportRowResilient — degrade money, never the whole report (defect D)", () => {
  const corruptTrip = {
    id: "trip-1",
    tripNumber: "TRIP-000001",
    status: "Completed",
    driver: { name: "Marcus" },
    truck: null,
    trailer: null,
    plannedMiles: 300,
    actualMiles: null,
    _count: { stops: 2, tripLoads: 1, movements: 1 },
    compensations: [{ grossBasisCents: 100_000, driverPayCents: 70_000, contributionCents: 1 }],
  };

  const corruptLoad: RawReportLoad = {
    ...BASE,
    financials: { grossRate: 100_000, driverPay: null, netProfit: null, invoiceStatus: "Invoiced", invoiceNumber: "INV-1", dueDate: null, paidDate: null },
    tripLoads: [{ trip: corruptTrip, movements: [{ status: "Delivered" }] }],
  };

  it("returns an honest row plus the reason when Trip money does not reconcile", () => {
    expect(() => toReportRow(corruptLoad)).toThrow(/does not reconcile/);

    const { row, notice } = toReportRowResilient(corruptLoad);
    expect(notice).toMatch(/does not reconcile/);
    expect(row.trip).toMatchObject({
      id: "trip-1",
      number: "TRIP-000001",
      driverName: "Marcus",
      grossCents: null,
      payCents: null,
      contributionCents: null,
    });
    expect(row.financials).toMatchObject({ grossRate: null, grossRateBasis: null });
    // Never a plausible zero, and the non-money facts survive.
    expect(row.financials?.grossRate).not.toBe(0);
    expect(row.tripEvidence).toMatchObject({ movementCount: 1, deliveredMovementCount: 1 });
  });

  it("degrades corrupt COD cents without inventing a collected amount — and without erasing the driver's report", () => {
    const { row, notice } = toReportRowResilient({
      ...BASE,
      paymentMethod: "COD",
      codCollection: { amountCents: -5_000, tripId: "trip-1" },
      tripLoads: [{ trip: { ...corruptTrip, compensations: [] }, movements: [] }],
    });
    expect(notice).toMatch(/invalid COD evidence money/);
    expect(row.tripEvidence).toMatchObject({
      codReportedCents: null,
      codOutsideTrip: false,
      // The report EXISTS. Calling it missing would accuse the driver of never
      // reporting and would shrink the closeout's reported/required counters.
      codAmountUnverified: true,
    });
  });

  it("keeps a VALID COD amount while degrading unrelated Trip money", () => {
    const { row, notice } = toReportRowResilient({
      ...corruptLoad,
      paymentMethod: "COD",
      codCollection: { amountCents: 90_000, tripId: "trip-1" },
    });
    expect(notice).toMatch(/does not reconcile/);
    expect(row.tripEvidence).toMatchObject({
      codReportedCents: 90_000,
      codAmountUnverified: false,
    });
  });

  it("re-throws a structural defect — a Load on two active Trips is not a money problem", () => {
    expect(() => toReportRowResilient({
      ...BASE,
      tripLoads: [
        { trip: { ...corruptTrip, compensations: [] }, movements: [] },
        { trip: { ...corruptTrip, id: "trip-2", compensations: [] }, movements: [] },
      ],
    })).toThrow(/more than one active Trip/);
  });
});

/**
 * F3: Trip money is Trip-grain and repeats on every child row. Degrading only
 * the row that failed left its siblings quoting real Trip dollars beside a row
 * saying "Not confirmed" — the same two-vocabularies defect, moved into the
 * recovery path. Fail closed: one degraded row makes that Trip's money unknown
 * across the whole artifact.
 */
describe("harmonizeDegradedTripMoney — one money vocabulary per artifact (F3)", () => {
  function tripRow(id: string, tripId: string | null, grossCents: number | null): ReportRow {
    const built = toReportRow({
      ...BASE,
      id,
      tripLoads: tripId
        ? [{
            trip: {
              id: tripId,
              tripNumber: `TRIP-${tripId}`,
              status: "Completed",
              driver: null,
              truck: null,
              trailer: null,
              plannedMiles: null,
              actualMiles: null,
              _count: { stops: 1, tripLoads: 2, movements: 2 },
              compensations: grossCents == null ? [] : [{
                grossBasisCents: grossCents,
                driverPayCents: 0,
                contributionCents: grossCents,
              }],
            },
            movements: [],
          }]
        : [],
    });
    return built;
  }

  it("blanks the Trip money on EVERY row of a Trip once any of its rows degrades", () => {
    const healthy = tripRow("load-b", "trip-1", 250_000);
    expect(healthy.trip?.grossCents).toBe(250_000);

    const { rows, notices } = harmonizeDegradedTripMoney([
      { row: tripRow("load-a", "trip-1", null), notice: "Report Load load-a has invalid COD evidence money" },
      { row: healthy, notice: null },
    ]);

    expect(notices).toEqual(["Report Load load-a has invalid COD evidence money"]);
    for (const row of rows) {
      expect(row.trip).toMatchObject({
        id: "trip-1",
        grossCents: null,
        payCents: null,
        contributionCents: null,
      });
    }
  });

  it("leaves another Trip's money and Direct rows untouched, and dedupes repeated reasons", () => {
    const { rows, notices } = harmonizeDegradedTripMoney([
      { row: tripRow("load-a", "trip-1", 100_000), notice: "Report Trip trip-1 compensation does not reconcile" },
      { row: tripRow("load-b", "trip-1", 100_000), notice: "Report Trip trip-1 compensation does not reconcile" },
      { row: tripRow("load-c", "trip-2", 300_000), notice: null },
      { row: tripRow("load-d", null, null), notice: null },
    ]);
    expect(notices).toHaveLength(1);
    expect(rows[0].trip?.grossCents).toBeNull();
    expect(rows[1].trip?.grossCents).toBeNull();
    expect(rows[2].trip?.grossCents).toBe(300_000);
    expect(rows[3].trip).toBeNull();
  });
});
