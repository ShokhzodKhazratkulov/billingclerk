import { describe, expect, it } from "vitest";
import { analyzeTripCapacity } from "./capacity";
import type { PreparedTripOpportunity } from "./opportunity-ranker";
import {
  planOpportunityAcceptance,
  TripOpportunityAcceptancePlanError,
} from "./opportunity-accept-plan";

function prepared(routeIds: string[]): PreparedTripOpportunity {
  const loadId = "load-1";
  const points = routeIds.map((id, index) => ({
    id,
    kind: id.includes("anchor") ? "start-anchor" as const : "stop" as const,
    sequence: index,
    label: id.endsWith("pickup") ? "Pickup" : id.endsWith("delivery") ? "Delivery" : id,
    address: null,
    purpose: null,
    latitude: 40 + index,
    longitude: -75 + index,
    loadIds: [],
  }));
  return {
    load: {
      loadId,
      loadNumber: "L-1",
      customerName: "Broker",
      origin: "Pickup",
      destination: "Delivery",
      pickupDate: "2026-08-23",
      promisedDeliveryDate: "2026-08-24",
      vehicleCount: 2,
      billingHref: "/billing?load=load-1",
      status: "Pending",
      driverId: null,
      workflowState: null,
      settled: false,
      originAddress: null,
      destinationAddress: null,
      originLatitude: 40,
      originLongitude: -75,
      destinationLatitude: 41,
      destinationLongitude: -74,
      activeVehicleIds: ["vehicle-1", "vehicle-2"],
      grossCents: 100_000,
    },
    points,
    capacity: analyzeTripCapacity([], [], 2),
    pickupInsertIndex: routeIds.indexOf("opportunity:load-1:pickup"),
    deliveryInsertIndex: routeIds.indexOf("opportunity:load-1:delivery"),
    heuristicIncrementalMeters: 0,
  };
}

const pickupKey = "opportunity:load-1:pickup";
const deliveryKey = "opportunity:load-1:delivery";
const existingStops = [
  { id: "stop-1", sequence: 1, status: "Planned" },
  { id: "historical", sequence: 2, status: "Cancelled" },
  { id: "stop-2", sequence: 3, status: "Planned" },
];

describe("Trip opportunity acceptance plan", () => {
  it("preserves historical stops and inserts the reviewed pickup/delivery exactly", () => {
    const result = planOpportunityAcceptance({
      prepared: prepared(["start-anchor", "stop-1", pickupKey, "stop-2", deliveryKey]),
      existingStops,
      pickupStopId: "new-pickup",
      deliveryStopId: "new-delivery",
    });

    expect(result.finalStopIds).toEqual([
      "stop-1",
      "new-pickup",
      "historical",
      "stop-2",
      "new-delivery",
    ]);
    expect(result.newStops).toEqual([
      expect.objectContaining({ id: "new-pickup", sequence: 2, purpose: "Pickup" }),
      expect.objectContaining({ id: "new-delivery", sequence: 5, purpose: "Delivery" }),
    ]);
    expect(result.movements).toEqual([
      { vehicleId: "vehicle-1", pickupStopId: "new-pickup", deliveryStopId: "new-delivery", capacityUnits: 1 },
      { vehicleId: "vehicle-2", pickupStopId: "new-pickup", deliveryStopId: "new-delivery", capacityUnits: 1 },
    ]);
  });

  it("refuses a forged foreign stop or changed existing order", () => {
    expect(() => planOpportunityAcceptance({
      prepared: prepared(["stop-1", "foreign", pickupKey, "stop-2", deliveryKey]),
      existingStops,
      pickupStopId: "new-pickup",
      deliveryStopId: "new-delivery",
    })).toThrow(TripOpportunityAcceptancePlanError);
    expect(() => planOpportunityAcceptance({
      prepared: prepared(["stop-2", pickupKey, "stop-1", deliveryKey]),
      existingStops,
      pickupStopId: "new-pickup",
      deliveryStopId: "new-delivery",
    })).toThrow("changed the existing stop order");
  });

  it("refuses missing or reversed candidate stops", () => {
    expect(() => planOpportunityAcceptance({
      prepared: prepared(["stop-1", "stop-2", deliveryKey, pickupKey]),
      existingStops,
      pickupStopId: "new-pickup",
      deliveryStopId: "new-delivery",
    })).toThrow("pickup must precede delivery");
  });
});
