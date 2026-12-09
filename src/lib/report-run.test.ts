import { describe, it, expect } from "vitest";
import { buildReportWhere, toReportRow, type RawReportLoad } from "./report-run";

/**
 * report-run.ts unit tests — the row-builder (toReportRow) is the PURE unit
 * extracted from runRowReport (which also touches withOrg/Prisma and isn't
 * testable without a live DB). Pins the money-grain fallback (C-5): prefer
 * the per-Load Confirmed LoadCompensation, fall back to legacy Financials —
 * and the Order-level AR fields (invoiceStatus/dueDate/paidDate), which a
 * split Order's sibling Loads all share via l.order.financials, falling back
 * to legacy l.financials only when there is no Order at all. Same rule as
 * report-aggregate.ts's SQL CASE, exercised here in the row-level engine.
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

describe("toReportRow — money-grain fallback (C-5)", () => {
  it("falls back to legacy Financials when there is no Confirmed comp", () => {
    const l: RawReportLoad = {
      ...BASE,
      financials: {
        grossRate: 100_000,
        driverPay: 70_000,
        netProfit: 30_000,
        invoiceStatus: "Paid",
        invoiceNumber: "INV-1",
        dueDate: new Date("2026-06-15T00:00:00.000Z"),
        paidDate: new Date("2026-06-10T00:00:00.000Z"),
      },
      compensation: null,
    };
    const row = toReportRow(l);
    expect(row.financials).toEqual({
      grossRate: 100_000,
      grossRateBasis: "legacy",
      driverPay: 70_000,
      netProfit: 30_000,
      invoiceStatus: "Paid",
      invoiceNumber: "INV-1",
      dueDate: "2026-06-15T00:00:00.000Z",
      paidDate: "2026-06-10T00:00:00.000Z",
    });
  });

  it("prefers Confirmed comp cents over legacy Financials when both exist", () => {
    const l: RawReportLoad = {
      ...BASE,
      financials: {
        grossRate: 999_999, // stale legacy amount — must be ignored
        driverPay: 999_999,
        netProfit: 999_999,
        invoiceStatus: "Pending",
        invoiceNumber: null,
        dueDate: null,
        paidDate: null,
      },
      compensation: {
        allocatedGrossCents: 120_000,
        driverPayCents: 84_000,
        netProfitCents: 36_000,
        allocationStatus: "Confirmed",
      },
    };
    const row = toReportRow(l);
    expect(row.financials?.grossRate).toBe(120_000);
    expect(row.financials?.driverPay).toBe(84_000);
    expect(row.financials?.netProfit).toBe(36_000);
  });

  it("a Draft (not Confirmed) comp is ignored — falls back to legacy Financials money", () => {
    const l: RawReportLoad = {
      ...BASE,
      financials: { grossRate: 50_000, driverPay: 35_000, netProfit: 15_000, invoiceStatus: null, invoiceNumber: null, dueDate: null, paidDate: null },
      compensation: { allocatedGrossCents: 999_999, driverPayCents: 999_999, netProfitCents: 999_999, allocationStatus: "Draft" },
    };
    const row = toReportRow(l);
    expect(row.financials?.grossRate).toBe(50_000);
  });
});

describe("toReportRow — Order-level AR fields shared across a split order's Loads", () => {
  it("a 2-load split order: gross sums to the order total, both rows carry the ONE order-level AR status", () => {
    const orderFinancials = {
      invoiceStatus: "Invoiced",
      invoiceNumber: "INV-9001",
      dueDate: new Date("2026-07-01T00:00:00.000Z"),
      paidDate: null,
    };
    const orderGrossCents = 200_000;
    const loadA: RawReportLoad = {
      ...BASE,
      id: "loadA",
      financials: null,
      compensation: { allocatedGrossCents: 120_000, driverPayCents: 84_000, netProfitCents: 36_000, allocationStatus: "Confirmed" },
      order: { externalOrderId: "ORD-9001", financials: orderFinancials },
    };
    const loadB: RawReportLoad = {
      ...BASE,
      id: "loadB",
      financials: null,
      compensation: { allocatedGrossCents: 80_000, driverPayCents: 56_000, netProfitCents: 24_000, allocationStatus: "Confirmed" },
      order: { externalOrderId: "ORD-9001", financials: orderFinancials },
    };
    const rowA = toReportRow(loadA);
    const rowB = toReportRow(loadB);

    expect((rowA.financials?.grossRate ?? 0) + (rowB.financials?.grossRate ?? 0)).toBe(orderGrossCents);
    expect(rowA.financials?.invoiceStatus).toBe("Invoiced");
    expect(rowB.financials?.invoiceStatus).toBe("Invoiced");
    expect(rowA.financials?.invoiceNumber).toBe("INV-9001");
    expect(rowB.financials?.invoiceNumber).toBe("INV-9001");
    expect(rowA.financials?.dueDate).toBe(rowB.financials?.dueDate);
    // Both rows show the shared Order id, never the underlying Load's own number.
    expect(rowA.loadNumber).toBe("ORD-9001");
    expect(rowB.loadNumber).toBe("ORD-9001");
  });

  it("a Load with an Order but no OrderFinancials row falls back to its own legacy financials for AR", () => {
    const l: RawReportLoad = {
      ...BASE,
      financials: { grossRate: 40_000, driverPay: 28_000, netProfit: 12_000, invoiceStatus: "Pending", invoiceNumber: null, dueDate: null, paidDate: null },
      compensation: null,
      order: { externalOrderId: "ORD-1", financials: null },
    };
    const row = toReportRow(l);
    expect(row.financials?.invoiceStatus).toBe("Pending");
    expect(row.financials?.grossRate).toBe(40_000);
  });
});

describe("toReportRow — vehicle projection + null financials", () => {
  it("prefers assignedVehicles' joined info/VIN over the legacy single-vehicle fields", () => {
    const l: RawReportLoad = {
      ...BASE,
      vehicleInfo: "legacy-info",
      vin: "legacy-vin",
      vehicleCount: 1,
      assignedVehicles: [
        { vehicleInfo: "2022 Honda Civic", rawVin: "VIN1" },
        { vehicleInfo: "2023 Toyota Camry", rawVin: "VIN2" },
      ],
    };
    const row = toReportRow(l);
    expect(row.vehicleInfo).toBe("2022 Honda Civic · 2023 Toyota Camry");
    expect(row.vin).toBe("VIN1 · VIN2");
    expect(row.vehicleCount).toBe(2);
  });

  it("financials is null when neither a Confirmed comp nor any AR source exists", () => {
    const l: RawReportLoad = { ...BASE, financials: null, compensation: null, order: null };
    const row = toReportRow(l);
    expect(row.financials).toBeNull();
  });
});

describe("toReportRow — Trip report context", () => {
  it("projects the one active Trip and its reconciled confirmed pay totals", () => {
    const row = toReportRow({
      ...BASE,
      financials: {
        grossRate: 100_000,
        driverPay: 70_000,
        netProfit: 30_000,
        invoiceStatus: "Sent",
        invoiceNumber: "INV-TRIP",
        dueDate: null,
        paidDate: null,
      },
      tripLoads: [{
        trip: {
          id: "trip-1",
          tripNumber: "T-2041",
          status: "Completed",
          driver: { name: "Reference Driver" },
          truck: { unitNumber: "T-12" },
          trailer: { unitNumber: "R-9" },
          plannedMiles: 1_000,
          actualMiles: 980,
          _count: { stops: 11, tripLoads: 8, movements: 8 },
          compensations: [{
            grossBasisCents: 250_625,
            driverPayCents: 175_438,
            contributionCents: 75_187,
          }],
        },
        movements: [{ status: "Delivered" }],
      }],
    });
    expect(row.trip).toEqual({
      id: "trip-1",
      number: "T-2041",
      status: "Completed",
      driverName: "Reference Driver",
      truck: "T-12",
      trailer: "R-9",
      plannedMiles: 1_000,
      actualMiles: 980,
      stopCount: 11,
      loadCount: 8,
      vehicleCount: 8,
      grossCents: 250_625,
      payCents: 175_438,
      contributionCents: 75_187,
    });
    expect(row.tripEvidence).toEqual({
      movementCount: 1,
      deliveredMovementCount: 1,
      completedInspectionCount: 0,
      documentCount: 0,
      openExceptionCount: 0,
      codRequired: false,
      codReportedCents: null,
      codOutsideTrip: false,
      codAmountUnverified: false,
    });
    expect(row.financials).toMatchObject({
      grossRate: expect.any(Number),
      driverPay: null,
      netProfit: null,
    });
  });

  it("keeps unconfirmed Trip money unknown and rejects a corrupt contribution", () => {
    const trip = {
      id: "trip-1",
      tripNumber: "T-2041",
      status: "Completed",
      driver: null,
      truck: null,
      trailer: null,
      plannedMiles: null,
      actualMiles: null,
      _count: { stops: 11, tripLoads: 8, movements: 8 },
      compensations: [] as RawReportLoad["tripLoads"][number]["trip"]["compensations"],
    };
    expect(toReportRow({ ...BASE, tripLoads: [{ trip, movements: [] }] }).trip).toMatchObject({
      payCents: null,
      contributionCents: null,
    });
    expect(() => toReportRow({
      ...BASE,
      tripLoads: [{
        trip: {
          ...trip,
          compensations: [{
            grossBasisCents: 100_000,
            driverPayCents: 70_000,
            contributionCents: 1,
          }],
        },
        movements: [],
      }],
    })).toThrow(/does not reconcile/);
  });

  it("preserves a reported $0 COD outcome and exposes exact closeout counts", () => {
    const trip = {
      id: "trip-1",
      tripNumber: "T-2041",
      status: "AllDelivered",
      driver: null,
      truck: null,
      trailer: null,
      plannedMiles: 300,
      actualMiles: null,
      _count: { stops: 4, tripLoads: 1, movements: 2 },
      compensations: [],
    };
    const row = toReportRow({
      ...BASE,
      paymentMethod: "COD",
      codCollection: { amountCents: 0, tripId: "trip-1" },
      _count: { inspections: 1, documents: 3, operationsExceptions: 2 },
      tripLoads: [{
        trip,
        movements: [{ status: "Delivered" }, { status: "PickedUp" }],
      }],
    });
    expect(row.tripEvidence).toEqual({
      movementCount: 2,
      deliveredMovementCount: 1,
      completedInspectionCount: 1,
      documentCount: 3,
      openExceptionCount: 2,
      codRequired: true,
      codReportedCents: 0,
      codOutsideTrip: false,
      codAmountUnverified: false,
    });
  });
});

describe("buildReportWhere", () => {
  it("scopes to orgId and applies date/status/driver/invoiceStatus filters", () => {
    const where = buildReportWhere("org1", {
      createdFrom: "2026-01-01",
      createdTo: "2026-01-31",
      status: ["Delivered"],
      driverId: "drv1",
      invoiceStatus: ["Paid"],
    });
    expect(where).toMatchObject({
      orgId: "org1",
      status: { in: ["Delivered"] },
      driverId: "drv1",
      order: { is: { financials: { is: { invoiceStatus: { in: ["Paid"] } } } } },
    });
  });

  it("re-scopes a client Trip id through one active same-org membership", () => {
    expect(buildReportWhere("org1", { tripId: "trip1" })).toEqual({
      orgId: "org1",
      tripLoads: {
        some: {
          orgId: "org1",
          tripId: "trip1",
          removedAt: null,
          trip: { is: { id: "trip1", orgId: "org1" } },
        },
      },
    });
  });
});
