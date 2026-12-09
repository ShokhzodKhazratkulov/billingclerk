import { describe, expect, it } from "vitest";
import { availableDuplicateDriverId, duplicateLoadPrefill } from "./duplicate-load";
import type { Load } from "./hooks/use-loads";

function source(): Load {
  return {
    id: "load-1", customerName: "Acme", customerId: "customer-1", customer: null,
    loadNumber: "ORDER-99", status: "Delivered", vehicleInfo: "2024 Toyota Camry",
    origin: "Newark, NJ", destination: "Boston, MA", originAddress: "1 Port Way",
    destinationAddress: "2 Main St", pickupDate: "2026-07-10T00:00:00.000Z",
    boardPosition: 2, delayReason: null, delayedAt: null,
    deliveryDate: "2026-07-11T00:00:00.000Z", promisedDeliveryDate: "2026-07-12T00:00:00.000Z",
    distanceMiles: 220, vehicleCount: 1, dispatchDate: null, createdAt: "2026-07-01T00:00:00.000Z",
    paymentTerms: "Net 30", driverId: "driver-1", driver: { id: "driver-1", name: "Alex" },
    driverAssigned: "Alex", additionalNotes: "Office-only billing note", specialInstructions: "Call before pickup", vin: "1HGCM82633A004352",
    truckId: "truck-1", trailerId: null, truck: { id: "truck-1", unitNumber: "101" }, trailer: null,
    vehicleType: null, carrierName: null, carrierMC: "123456", sourceDocumentKey: "secret-doc-key",
    contentHash: "original-hash", needsReview: false, paymentMethod: "BILL",
    financials: { id: "fin-1", grossRate: 125050, driverPay: 87525, netProfit: 37525,
      invoiceStatus: "Paid", dueDate: null, invoiceNumber: "INV-1", paidDate: null },
  };
}

describe("duplicateLoadPrefill", () => {
  it("copies operational fields and converts cents through money.ts", () => {
    const prefill = duplicateLoadPrefill(source());
    expect(prefill.driverId).toBe("driver-1");
    expect(prefill.aiData).toMatchObject({
      customerName: "Acme", origin: "Newark, NJ", destination: "Boston, MA",
      vehicleInfo: "2024 Toyota Camry", vin: "1HGCM82633A004352", grossRate: 1250.5,
      driverPay: 875.25, paymentTerms: "Net 30", distanceMiles: 220,
      specialInstructions: "Call before pickup",
    });
  });

  it("blanks identity and every date and never carries document linkage or status", () => {
    const prefill = duplicateLoadPrefill(source());
    expect(prefill.aiData).toMatchObject({
      loadNumber: null, pickupDate: null, deliveryDate: null, promisedDeliveryDate: null,
    });
    expect(prefill.aiData).not.toHaveProperty("status");
    expect(prefill.aiData).not.toHaveProperty("sourceDocumentKey");
    expect(prefill.aiData).not.toHaveProperty("contentHash");
  });

  it("preserves every assigned Vehicle in stable position order", () => {
    const load = source();
    load.order = {
      id: "order-1", externalOrderId: "ORDER-99", updatedAt: "2026-07-16T00:00:00.000Z",
      financials: null,
      vehicles: [
        { id: "v2", orderId: "order-1", assignedLoadId: load.id, position: 2,
          vehicleInfo: "2025 Ford F-150", rawVin: "1FTFW1E50PFA00002", normalizedVin: "1FTFW1E50PFA00002",
          vehicleType: "Truck", vehicleColor: "Blue", vehicleWeight: null,
          vehicleDimensions: null, vehicleLotNumber: "LOT-2", source: "manual",
          needsReview: false, updatedAt: "2026-07-16T00:00:00.000Z" },
        { id: "v1", orderId: "order-1", assignedLoadId: load.id, position: 1,
          vehicleInfo: "2024 Toyota Camry", rawVin: "1HGCM82633A004352", normalizedVin: "1HGCM82633A004352",
          vehicleType: "Sedan", vehicleColor: "White", vehicleWeight: null,
          vehicleDimensions: null, vehicleLotNumber: "LOT-1", source: "manual",
          needsReview: false, updatedAt: "2026-07-16T00:00:00.000Z" },
      ],
    };
    const data = duplicateLoadPrefill(load).aiData;
    expect(data.schemaVersion).toBe(2);
    expect(data.declaredVehicleCount).toBe(2);
    expect(data.vehicleCount).toBe(2);
    expect(data.vehicles?.map((vehicle) => vehicle.rawVin)).toEqual([
      "1HGCM82633A004352", "1FTFW1E50PFA00002",
    ]);
  });

  it("retains only a driver who is still active", () => {
    expect(availableDuplicateDriverId("driver-1", [{ id: "driver-1", status: "Active" }])).toBe("driver-1");
    expect(availableDuplicateDriverId("driver-1", [{ id: "driver-1", status: "Inactive" }])).toBeUndefined();
    expect(availableDuplicateDriverId("missing", [])).toBeUndefined();
  });

  it("does not copy Trip-controlled driver pay or assignment into a new direct Load", () => {
    const load = source();
    load.tripId = "trip-1";

    const prefill = duplicateLoadPrefill(load);
    expect(prefill.driverId).toBeUndefined();
    expect(prefill.aiData.grossRate).toBe(1250.5);
    expect(prefill.aiData.driverPay).toBeNull();
  });
});
