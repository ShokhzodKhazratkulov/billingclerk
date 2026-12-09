import { describe, expect, it } from "vitest";
import {
  driverEquipmentData,
  fleetAssetAssignmentMessage,
  loadEquipmentSnapshot,
  normalizeDriverEquipmentSelection,
} from "./driver-equipment";

describe("driver equipment source of truth", () => {
  it("distinguishes an omitted link from an explicit clear", () => {
    expect(normalizeDriverEquipmentSelection({})).toEqual({});
    expect(normalizeDriverEquipmentSelection({ truckId: "" })).toEqual({ truckId: null });
    expect(normalizeDriverEquipmentSelection({ trailerId: "  trailer_1  " })).toEqual({
      trailerId: "trailer_1",
    });
  });

  it("derives legacy display/capacity mirrors from linked assets", () => {
    expect(driverEquipmentData({
      truck: { id: "truck_1", unitNumber: "101" },
      trailer: {
        id: "trailer_1",
        unitNumber: "T-9",
        trailerType: "CarHauler",
        nominalVehicleCapacity: 9,
        enclosed: false,
      },
    })).toEqual({
      truckId: "truck_1",
      truckNumber: "101",
      trailerId: "trailer_1",
      trailerType: "Open",
      unitCount: 9,
    });
  });

  it("clears mirrors with the canonical link and preserves omitted sides", () => {
    expect(driverEquipmentData({ truck: null })).toEqual({
      truckId: null,
      truckNumber: null,
    });
    expect(driverEquipmentData({})).toEqual({});
  });

  it("maps unavailable assets to operator-facing refusal semantics", () => {
    expect(fleetAssetAssignmentMessage("truck_missing").status).toBe(404);
    expect(fleetAssetAssignmentMessage("trailer_out_of_service")).toMatchObject({ status: 409 });
  });

  it("copies load snapshots only from the assigned driver", () => {
    expect(loadEquipmentSnapshot({ truckId: "truck_1", trailerId: "trailer_1" }))
      .toEqual({ truckId: "truck_1", trailerId: "trailer_1" });
    expect(loadEquipmentSnapshot(null)).toEqual({ truckId: null, trailerId: null });
  });
});
