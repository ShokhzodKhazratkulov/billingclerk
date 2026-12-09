import { describe, expect, it } from "vitest";

import { PHOTO_ANGLES } from "@/lib/inspection-shared";
import {
  loadCustodyGate,
  tripLoadCustodyGate,
  type CustodyGateLoad,
} from "./load-custody-gate";

const signed = new Date("2026-08-23T12:00:00.000Z");

function vehicle(id: string) {
  return {
    id,
    rawVin: `1HGCM82633A00435${id === "v1" ? "1" : "2"}`,
    normalizedVin: `1HGCM82633A00435${id === "v1" ? "1" : "2"}`,
    vehicleInfo: `Car ${id}`,
  };
}

function inspection(vehicleId: string) {
  const scope = {
    kind: "Trip",
    driverId: "driver-1",
    loadId: "load-1",
    vehicleId,
    tripId: "trip-1",
    movementId: `${vehicleId}-movement`,
  };
  return {
    vehicleId,
    pickupSignedAt: signed,
    deliverySignedAt: signed,
    pickupExecutionScope: {
      ...scope,
      stopId: `${vehicleId}-pickup-stop`,
    },
    deliveryExecutionScope: {
      ...scope,
      stopId: `${vehicleId}-delivery-stop`,
    },
    photos: [
      ...PHOTO_ANGLES.map((angle) => ({ phase: "Pickup", angle })),
      ...PHOTO_ANGLES.map((angle) => ({ phase: "Delivery", angle })),
    ],
  };
}

function tripLoad(codCollection: CustodyGateLoad["codCollection"]): CustodyGateLoad {
  return {
    paymentMethod: "COD",
    cargoInspectionPolicy: null,
    codCollection,
    assignedVehicles: [vehicle("v1"), vehicle("v2")],
    inspections: [inspection("v1"), inspection("v2")],
    operationsExceptions: [],
  } as CustodyGateLoad;
}

const movements = ["v1", "v2"].map((vehicleId) => ({
  movementId: `${vehicleId}-movement`,
  vehicleId,
  pickupStopId: `${vehicleId}-pickup-stop`,
  deliveryStopId: `${vehicleId}-delivery-stop`,
}));

describe("COD custody authority", () => {
  it("refuses valid evidence from an old Trip scope", () => {
    expect(
      tripLoadCustodyGate(
        "Delivery",
        "trip-1",
        "driver-1",
        "load-1",
        movements,
        "v2-movement",
        tripLoad({
          driverId: "driver-1",
          collectionStage: "Delivery",
          id: "cod-old",
          tripId: "trip-old",
          stopId: "v1-delivery-stop",
          movementId: "v1-movement",
        })
      )
    ).toEqual({ ok: false, reason: "cod_scope_mismatch" });
  });

  it("accepts evidence only for the exact final Trip movement", () => {
    expect(
      tripLoadCustodyGate(
        "Delivery",
        "trip-1",
        "driver-1",
        "load-1",
        movements,
        "v2-movement",
        tripLoad({
          driverId: "driver-1",
          collectionStage: "Delivery",
          id: "cod-current",
          tripId: "trip-1",
          stopId: "v2-delivery-stop",
          movementId: "v2-movement",
        })
      )
    ).toBeNull();
  });

  it("does not let Trip-scoped COD evidence satisfy Direct custody", () => {
    expect(
      loadCustodyGate(
        "Delivery",
        tripLoad({
          driverId: "driver-1",
          collectionStage: "Delivery",
          id: "cod-trip",
          tripId: "trip-1",
          stopId: "v2-delivery-stop",
          movementId: "v2-movement",
        })
      )
    ).toEqual({ ok: false, reason: "cod_scope_mismatch" });
  });
});
