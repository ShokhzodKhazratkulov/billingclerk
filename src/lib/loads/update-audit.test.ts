import { describe, expect, it } from "vitest";
import { loadUpdateAuditChanges } from "./update-audit";

function side(overrides: Record<string, unknown> = {}) {
  return {
    status: "Pending",
    customerName: "Broker A",
    origin: "Dallas, TX",
    destination: "Phoenix, AZ",
    originAddress: "1 Main St",
    destinationAddress: "2 Auction Rd",
    pickupDate: new Date("2026-08-12T00:00:00.000Z"),
    deliveryDate: null,
    promisedDeliveryDate: null,
    loadNumber: "L-1",
    driverId: "driver-a",
    driverAssigned: "Driver A",
    carrierName: null,
    carrierMC: null,
    carrierContact: null,
    paymentTerms: "Net 30",
    paymentMethod: "BILL",
    vehicleInfo: "2024 Toyota Camry",
    vin: "1HGCM82633A004352",
    vehicleCount: 1,
    vehicleType: null,
    vehicleColor: null,
    vehicleWeight: null,
    vehicleDimensions: null,
    vehicleLotNumber: null,
    specialInstructions: null,
    additionalNotes: null,
    pickupNotes: null,
    deliveryNotes: null,
    distanceMiles: null,
    milesSource: null,
    claimCents: 0,
    truckId: null,
    trailerId: null,
    boardPosition: 1,
    delayReason: null,
    delayedAt: null,
    financials: {
      grossRate: 100_000,
      driverPay: 70_000,
      netProfit: 30_000,
      paidAmountCents: null,
      invoiceStatus: "Pending",
      dueDate: null,
      paidDate: null,
      invoicedAt: null,
      sentAt: null,
      paymentReference: null,
    },
    ...overrides,
  };
}

describe("loadUpdateAuditChanges", () => {
  it.each([
    ["customerName", "Broker B"],
    ["origin", "Austin, TX"],
    ["destination", "Tucson, AZ"],
    ["originAddress", "99 New St"],
    ["destinationAddress", "88 Yard Rd"],
    ["pickupDate", new Date("2026-08-13T00:00:00.000Z")],
    ["deliveryDate", new Date("2026-08-14T00:00:00.000Z")],
    ["paymentMethod", "COD"],
    ["paymentTerms", "Quick Pay"],
    ["additionalNotes", "Operator note"],
    ["distanceMiles", 455],
    ["driverId", "driver-b"],
    ["vehicleCount", 2],
  ] as const)("records %s before and after", (field, value) => {
    const result = loadUpdateAuditChanges({
      currentLoad: side(),
      updated: side({ [field]: value }),
    });
    expect(result.before).toHaveProperty(field);
    expect(result.after).toHaveProperty(field);
  });

  it("records every changed financial field in canonical cents/date form", () => {
    const result = loadUpdateAuditChanges({
      currentLoad: side(),
      updated: side({
        financials: {
          ...side().financials,
          grossRate: 120_000,
          driverPay: 80_000,
          netProfit: 40_000,
          paidAmountCents: 120_000,
          invoiceStatus: "Paid",
          paidDate: new Date("2026-08-12T00:00:00.000Z"),
          paymentReference: "REF-1",
        },
      }),
    });
    expect(result.after).toMatchObject({
      grossRate: 120_000,
      driverPay: 80_000,
      netProfit: 40_000,
      paidAmountCents: 120_000,
      invoiceStatus: "Paid",
      paidDate: "2026-08-12T00:00:00.000Z",
      paymentReference: "REF-1",
    });
  });

  it("keeps a status change and the full board move in one receipt", () => {
    const expected = [{ id: "load1", position: 1, driverId: "driver-a", pickupDay: "2026-08-12" }];
    const positions = [{ id: "load1", position: 2 }];
    const result = loadUpdateAuditChanges({
      currentLoad: side(),
      updated: side({ status: "InTransit", boardPosition: 2 }),
      expectedBoardState: expected,
      boardPositions: positions,
    });
    expect(result.before).toMatchObject({ status: "Pending", boardPositions: expected });
    expect(result.after).toMatchObject({ status: "InTransit", boardPositions: positions });
  });
});
