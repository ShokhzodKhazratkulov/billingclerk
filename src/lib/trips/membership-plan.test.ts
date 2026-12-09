import { describe, expect, it } from "vitest";
import { planTripMembershipAppend } from "./membership-plan";

const load = {
  id: "load-1",
  origin: "  Dallas,   TX ",
  originAddress: " 1 Pickup Way ",
  originType: " Auction ",
  originLat: 32.7767,
  originLng: -96.797,
  destination: "Memphis, TN",
  destinationAddress: null,
  destinationType: null,
  destLat: 35.1495,
  destLng: -90.049,
  vehicles: [{ id: "vehicle-1" }, { id: "vehicle-2" }],
};

describe("Trip membership append plan", () => {
  it("appends a complete pickup/delivery pair and one movement per vehicle", () => {
    const plan = planTripMembershipAppend([1, 3, 7], load);
    expect(plan.stops).toEqual([
      expect.objectContaining({ key: "pickup", sequence: 8, name: "Dallas, TX", address: "1 Pickup Way" }),
      expect.objectContaining({ key: "delivery", sequence: 9, name: "Memphis, TN" }),
    ]);
    expect(plan.movements).toEqual([
      { vehicleId: "vehicle-1", pickupStopKey: "pickup", deliveryStopKey: "delivery", capacityUnits: 1 },
      { vehicleId: "vehicle-2", pickupStopKey: "pickup", deliveryStopKey: "delivery", capacityUnits: 1 },
    ]);
  });

  it("refuses a load without canonical Vehicle rows", () => {
    expect(() => planTripMembershipAppend([], { ...load, vehicles: [] })).toThrow(
      "has no active vehicles"
    );
  });

  it("refuses malformed existing stop sequences instead of manufacturing an order", () => {
    expect(() => planTripMembershipAppend([1, 0], load)).toThrow(
      "positive safe integer"
    );
  });
});
