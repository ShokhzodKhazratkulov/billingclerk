/**
 * The custody gates shared by the native workflow machine and the Telegram Mini
 * App routes. These are the SEMANTICS; `route.test.ts` beside each TMA route
 * proves the routes actually call them (a gate nobody invokes is C-2).
 */
import { describe, expect, it } from "vitest";

import { PHOTO_ANGLES } from "@/lib/inspection-shared";
import type { WorkflowFailure } from "@/lib/mobile/workflow-server";
import {
  codGate,
  custodyGateMessage,
  loadCustodyGate,
  movementCustodyGate,
  tripLoadCustodyGate,
  type CustodyGateLoad,
} from "./load-custody-gate";

const SIGNED = new Date("2026-08-16T12:00:00.000Z");

function inspection(overrides: {
  vehicleId: string | null;
  pickupSignedAt?: Date | null;
  deliverySignedAt?: Date | null;
  missingAngle?: boolean;
}) {
  const angles = overrides.missingAngle
    ? PHOTO_ANGLES.slice(0, PHOTO_ANGLES.length - 1)
    : PHOTO_ANGLES;
  return {
    vehicleId: overrides.vehicleId,
    pickupSignedAt:
      overrides.pickupSignedAt === undefined ? SIGNED : overrides.pickupSignedAt,
    deliverySignedAt:
      overrides.deliverySignedAt === undefined ? SIGNED : overrides.deliverySignedAt,
    pickupExecutionScope: overrides.vehicleId
      ? {
          kind: "Trip",
          driverId: "driver-1",
          loadId: "load-1",
          vehicleId: overrides.vehicleId,
          tripId: "trip-1",
          stopId: `${overrides.vehicleId}-pickup-stop`,
          movementId: `${overrides.vehicleId}-movement`,
        }
      : null,
    deliveryExecutionScope: overrides.vehicleId
      ? {
          kind: "Trip",
          driverId: "driver-1",
          loadId: "load-1",
          vehicleId: overrides.vehicleId,
          tripId: "trip-1",
          stopId: `${overrides.vehicleId}-delivery-stop`,
          movementId: `${overrides.vehicleId}-movement`,
        }
      : null,
    photos: [
      ...angles.map((angle) => ({ phase: "Pickup", angle })),
      ...angles.map((angle) => ({ phase: "Delivery", angle })),
    ],
  };
}

function movement(vehicleId: string) {
  return {
    tripId: "trip-1",
    driverId: "driver-1",
    loadId: "load-1",
    movementId: `${vehicleId}-movement`,
    vehicleId,
    pickupStopId: `${vehicleId}-pickup-stop`,
    deliveryStopId: `${vehicleId}-delivery-stop`,
  };
}

/** Canonical 17-character VINs — `normalizeVin` returns null for anything else,
 *  which would make a waiver fixture pass or fail for the wrong reason. */
const VINS: Record<string, string> = {
  v1: "1HGCM82633A004351",
  v2: "1HGCM82633A004352",
  v3: "1HGCM82633A004353",
};

function vehicle(id: string) {
  return {
    id,
    rawVin: VINS[id],
    normalizedVin: VINS[id],
    vehicleInfo: `Car ${id}`,
  };
}

function load(overrides: Partial<CustodyGateLoad> = {}): CustodyGateLoad {
  return {
    paymentMethod: "BILL",
    cargoInspectionPolicy: null,
    codCollection: null,
    assignedVehicles: [],
    inspections: [],
    operationsExceptions: [],
    ...overrides,
  } as CustodyGateLoad;
}

describe("loadCustodyGate — manifest walk", () => {
  it("refuses a multi-vehicle load when only one car is inspected", () => {
    const gate = loadCustodyGate(
      "Delivery",
      load({
        assignedVehicles: [vehicle("v1"), vehicle("v2"), vehicle("v3")],
        inspections: [inspection({ vehicleId: "v1" })],
      })
    );
    // The whole point of F5: one inspected car used to carry the manifest.
    expect(gate).toEqual({ ok: false, reason: "inspection_missing" });
  });

  it("refuses when a second car is inspected but unsigned for the phase", () => {
    const gate = loadCustodyGate(
      "Delivery",
      load({
        assignedVehicles: [vehicle("v1"), vehicle("v2")],
        inspections: [
          inspection({ vehicleId: "v1" }),
          inspection({ vehicleId: "v2", deliverySignedAt: null }),
        ],
      })
    );
    expect(gate).toEqual({
      ok: false,
      reason: "inspection_unsigned",
      phase: "Delivery",
    });
  });

  it("passes once every assigned car has signed both phases", () => {
    const gate = loadCustodyGate(
      "Delivery",
      load({
        assignedVehicles: [vehicle("v1"), vehicle("v2")],
        inspections: [
          inspection({ vehicleId: "v1" }),
          inspection({ vehicleId: "v2" }),
        ],
      })
    );
    expect(gate).toBeNull();
  });

  it("excludes a vehicle the office waived on identity, not id alone", () => {
    const waived = vehicle("v2");
    const gate = loadCustodyGate(
      "Delivery",
      load({
        assignedVehicles: [vehicle("v1"), waived],
        inspections: [inspection({ vehicleId: "v1" })],
        operationsExceptions: [
          {
            vehicleId: waived.id,
            vehicleVin: waived.normalizedVin,
            vehicleLabel: waived.vehicleInfo,
          },
        ],
      })
    );
    expect(gate).toBeNull();
  });

  it("keeps blocking when the waiver's identity no longer matches the car", () => {
    // A waiver that followed the id alone would follow the row to whatever car
    // the office later corrected it into. Same id, same label, different VIN —
    // so ONLY the identity check can be what refuses here.
    const stale = vehicle("v2");
    const gate = loadCustodyGate(
      "Delivery",
      load({
        assignedVehicles: [vehicle("v1"), stale],
        inspections: [inspection({ vehicleId: "v1" })],
        operationsExceptions: [
          {
            vehicleId: stale.id,
            vehicleVin: VINS.v3,
            vehicleLabel: stale.vehicleInfo,
          },
        ],
      })
    );
    expect(gate).toEqual({ ok: false, reason: "inspection_missing" });
  });

  it("passes a single-vehicle legacy load with no per-vehicle inspection row", () => {
    const gate = loadCustodyGate(
      "Delivery",
      load({
        assignedVehicles: [],
        inspections: [inspection({ vehicleId: null })],
      })
    );
    expect(gate).toBeNull();
  });

  it("passes a one-car manifest whose inspection predates per-vehicle rows", () => {
    const gate = loadCustodyGate(
      "Delivery",
      load({
        assignedVehicles: [vehicle("v1")],
        inspections: [inspection({ vehicleId: null })],
      })
    );
    expect(gate).toBeNull();
  });

  it("refuses a legacy load whose only inspection is unsigned", () => {
    const gate = loadCustodyGate(
      "Pickup",
      load({
        assignedVehicles: [],
        inspections: [inspection({ vehicleId: null, pickupSignedAt: null })],
      })
    );
    expect(gate).toEqual({
      ok: false,
      reason: "inspection_unsigned",
      phase: "Pickup",
    });
  });

  it("refuses delivery when pickup was never signed, whatever delivery says", () => {
    const gate = loadCustodyGate(
      "Delivery",
      load({
        assignedVehicles: [],
        inspections: [inspection({ vehicleId: null, pickupSignedAt: null })],
      })
    );
    expect(gate).toEqual({
      ok: false,
      reason: "inspection_unsigned",
      phase: "Pickup",
    });
  });

  it("refuses when every car is waived — there is no freight to deliver", () => {
    const only = vehicle("v1");
    const gate = loadCustodyGate(
      "Delivery",
      load({
        assignedVehicles: [only],
        inspections: [],
        operationsExceptions: [
          {
            vehicleId: only.id,
            vehicleVin: only.normalizedVin,
            vehicleLabel: only.vehicleInfo,
          },
        ],
      })
    );
    expect(gate).toEqual({ ok: false, reason: "all_vehicles_waived" });
  });
});

describe("movementCustodyGate — exact Trip freight", () => {
  it("allows one inspected vehicle to move without waiting for a future stop's vehicle", () => {
    const gate = movementCustodyGate(
      "Pickup",
      movement("v1"),
      load({
        assignedVehicles: [vehicle("v1"), vehicle("v2")],
        inspections: [inspection({ vehicleId: "v1" })],
      })
    );

    expect(gate).toBeNull();
  });

  it("refuses the exact movement vehicle when only another car has evidence", () => {
    const gate = movementCustodyGate(
      "Pickup",
      movement("v2"),
      load({
        assignedVehicles: [vehicle("v1"), vehicle("v2")],
        inspections: [inspection({ vehicleId: "v1" })],
      })
    );

    expect(gate).toEqual({ ok: false, reason: "inspection_missing" });
  });

  it("never lets a legacy load-level inspection stand in for an explicit movement vehicle", () => {
    const gate = movementCustodyGate(
      "Delivery",
      movement("v1"),
      load({
        assignedVehicles: [vehicle("v1")],
        inspections: [inspection({ vehicleId: null })],
      })
    );

    expect(gate).toEqual({ ok: false, reason: "inspection_missing" });
  });

  it("refuses a movement whose vehicle is no longer on the active manifest", () => {
    expect(
      movementCustodyGate(
        "Pickup",
        movement("v2"),
        load({ assignedVehicles: [vehicle("v1")] })
      )
    ).toEqual({ ok: false, reason: "movement_vehicle_missing" });
  });

  it("refuses to record physical movement for a vehicle dispatch waived away", () => {
    const waived = vehicle("v1");
    expect(
      movementCustodyGate(
        "Pickup",
        movement(waived.id),
        load({
          assignedVehicles: [waived],
          inspections: [inspection({ vehicleId: waived.id })],
          operationsExceptions: [
            {
              vehicleId: waived.id,
              vehicleVin: waived.normalizedVin,
              vehicleLabel: waived.vehicleInfo,
            },
          ],
        })
      )
    ).toEqual({ ok: false, reason: "movement_vehicle_waived" });
  });

  it("applies delivery evidence semantics to the exact movement vehicle", () => {
    const gate = movementCustodyGate(
      "Delivery",
      movement("v1"),
      load({
        assignedVehicles: [vehicle("v1")],
        inspections: [
          inspection({ vehicleId: "v1", deliverySignedAt: null }),
        ],
      })
    );

    expect(gate).toEqual({
      ok: false,
      reason: "inspection_unsigned",
      phase: "Delivery",
    });
  });

  it("refuses signed evidence from another Trip movement or stop", () => {
    const wrong = inspection({ vehicleId: "v1" });
    wrong.pickupExecutionScope = {
      kind: "Trip",
      driverId: "driver-1",
      loadId: "load-1",
      vehicleId: "v1",
      tripId: "trip-1",
      stopId: "v1-pickup-stop",
      movementId: "other-movement",
    };

    expect(
      movementCustodyGate(
        "Pickup",
        movement("v1"),
        load({
          assignedVehicles: [vehicle("v1")],
          inspections: [wrong],
        })
      )
    ).toEqual({
      ok: false,
      reason: "inspection_scope_mismatch",
      phase: "Pickup",
    });
  });

  it("refuses legacy-unscoped pickup evidence before accepting a scoped delivery", () => {
    const mixed = inspection({ vehicleId: "v1" });
    mixed.pickupExecutionScope = null;

    expect(
      movementCustodyGate(
        "Delivery",
        movement("v1"),
        load({
          assignedVehicles: [vehicle("v1")],
          inspections: [mixed],
        })
      )
    ).toEqual({
      ok: false,
      reason: "inspection_scope_mismatch",
      phase: "Pickup",
    });
  });

  it("requires each final-load vehicle to carry its own exact Trip scope", () => {
    const second = inspection({ vehicleId: "v2" });
    second.deliveryExecutionScope = {
      kind: "Trip",
      driverId: "driver-1",
      loadId: "load-1",
      vehicleId: "v2",
      tripId: "trip-1",
      movementId: "v2-movement",
      stopId: "v1-delivery-stop",
    };
    const movements = ["v1", "v2"].map((vehicleId) => {
      const scope = movement(vehicleId);
      return {
        movementId: scope.movementId,
        vehicleId: scope.vehicleId,
        pickupStopId: scope.pickupStopId,
        deliveryStopId: scope.deliveryStopId,
      };
    });

    expect(
      tripLoadCustodyGate(
        "Delivery",
        "trip-1",
        "driver-1",
        "load-1",
        movements,
        "v2-movement",
        load({
          assignedVehicles: [vehicle("v1"), vehicle("v2")],
          inspections: [inspection({ vehicleId: "v1" }), second],
        })
      )
    ).toEqual({
      ok: false,
      reason: "inspection_scope_mismatch",
      phase: "Delivery",
    });
  });

});

describe("codGate — cash owed at the door", () => {
  it("refuses a COD load with no CodCollection row", () => {
    expect(codGate({ paymentMethod: "COD", codCollection: null })).toEqual({
      ok: false,
      reason: "cod_unresolved",
    });
  });

  it("allows a COD load once the driver reported an outcome", () => {
    expect(codGate({ paymentMethod: "COD", codCollection: { id: "cod-1" } })).toBeNull();
  });

  it("leaves a BILL load alone in both directions", () => {
    expect(codGate({ paymentMethod: "BILL", codCollection: null })).toBeNull();
    expect(codGate({ paymentMethod: "BILL", codCollection: { id: "cod-1" } })).toBeNull();
  });
});

describe("loadCustodyGate — where COD applies", () => {
  const fullyInspected = {
    assignedVehicles: [vehicle("v1")],
    inspections: [inspection({ vehicleId: "v1" })],
  };

  it("refuses delivery of an unresolved COD load that is otherwise complete", () => {
    const gate = loadCustodyGate(
      "Delivery",
      load({ ...fullyInspected, paymentMethod: "COD", codCollection: null })
    );
    expect(gate).toEqual({ ok: false, reason: "cod_unresolved" });
  });

  it("allows delivery of a COD load once collection is recorded", () => {
    const gate = loadCustodyGate(
      "Delivery",
      load({
        ...fullyInspected,
        paymentMethod: "COD",
        codCollection: {
          driverId: "driver-1",
          collectionStage: "Delivery",
          id: "cod-1",
          tripId: null,
          stopId: null,
          movementId: null,
        },
      })
    );
    expect(gate).toBeNull();
  });


  it("does NOT ask about cash at pickup — the door is the delivery end", () => {
    const gate = loadCustodyGate(
      "Pickup",
      load({ ...fullyInspected, paymentMethod: "COD", codCollection: null })
    );
    expect(gate).toBeNull();
  });

  it("reports missing evidence before cash, so the driver fixes the first thing first", () => {
    const gate = loadCustodyGate(
      "Delivery",
      load({
        assignedVehicles: [vehicle("v1"), vehicle("v2")],
        inspections: [inspection({ vehicleId: "v1" })],
        paymentMethod: "COD",
        codCollection: null,
      })
    );
    expect(gate).toEqual({ ok: false, reason: "inspection_missing" });
  });
});

describe("custodyGateMessage", () => {
  it("keeps the sentence a driver already knows for the pre-existing refusals", () => {
    const fallback = "Sign the complete pickup inspection before starting transit.";
    expect(
      custodyGateMessage({ ok: false, reason: "inspection_missing" }, fallback)
    ).toBe(fallback);
    expect(
      custodyGateMessage(
        { ok: false, reason: "inspection_unsigned", phase: "Pickup" },
        fallback
      )
    ).toBe(fallback);
  });

  it("names the missing photos rather than a bare failure", () => {
    const message = custodyGateMessage(
      {
        ok: false,
        reason: "insufficient_evidence",
        phase: "Delivery",
        missingAngles: ["odometer", "vin"],
      },
      "fallback"
    );
    expect(message).toContain("Odometer");
    expect(message).toContain("VIN number");
  });

  it("tells a COD driver what is actually owed", () => {
    const message = custodyGateMessage({ ok: false, reason: "cod_unresolved" }, "fallback");
    expect(message).toContain("collection outcome");
    expect(message).not.toBe("fallback");
  });

  it("sends an all-waived load back to dispatch", () => {
    const message = custodyGateMessage({ ok: false, reason: "all_vehicles_waived" }, "fallback");
    expect(message).toContain("Dispatch");
    expect(message).not.toBe("fallback");
  });

  it("always produces a non-empty sentence for every refusal the gate can emit", () => {
    // The Mini App's only error channel is `toast.error(error.message)`. An
    // empty message would render an empty toast, which reads as "nothing
    // happened" to a driver standing at a gate.
    const failures: WorkflowFailure[] = [
      { ok: false, reason: "inspection_missing" },
      { ok: false, reason: "inspection_unsigned", phase: "Pickup" },
      { ok: false, reason: "inspection_unsigned", phase: "Delivery" },
      {
        ok: false,
        reason: "insufficient_evidence",
        phase: "Pickup",
        missingAngles: ["keys"],
      },
      { ok: false, reason: "all_vehicles_waived" },
      { ok: false, reason: "cod_unresolved" },
    ];
    for (const failure of failures) {
      expect(custodyGateMessage(failure, "fallback").length).toBeGreaterThan(0);
    }
  });
});
