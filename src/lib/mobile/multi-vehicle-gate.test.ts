import { describe, expect, it } from "vitest";

import { PHOTO_ANGLES } from "@/lib/inspection-shared";
import {
  assignedVehiclesInspectionGate,
  seedPickupSignedAt,
  waivedVehicles,
} from "./inspection-gate";

const SIGNED = new Date("2026-08-13T12:00:00.000Z");
const NONE_WAIVED: ReadonlySet<string> = new Set();

function inspection(overrides: {
  vehicleId: string | null;
  phase?: "Pickup" | "Delivery";
  pickupSignedAt?: Date | null;
  deliverySignedAt?: Date | null;
  missingAngle?: boolean;
}) {
  const phase = overrides.phase ?? "Pickup";
  const angles = overrides.missingAngle
    ? PHOTO_ANGLES.slice(0, PHOTO_ANGLES.length - 1)
    : PHOTO_ANGLES;
  return {
    vehicleId: overrides.vehicleId,
    pickupSignedAt:
      overrides.pickupSignedAt === undefined ? SIGNED : overrides.pickupSignedAt,
    deliverySignedAt:
      overrides.deliverySignedAt === undefined ? null : overrides.deliverySignedAt,
    photos: angles.map((angle) => ({ phase, angle })),
  };
}

describe("every assigned vehicle must clear the phase", () => {
  it("blocks the load when a second vehicle has no inspection at all", () => {
    const gate = assignedVehiclesInspectionGate(
      "Pickup",
      [{ id: "v1" }, { id: "v2" }],
      [inspection({ vehicleId: "v1" })],
      "v1",
      NONE_WAIVED
    );
    // Previously the inspected vehicle carried the whole manifest through.
    expect(gate).toEqual({ ok: false, reason: "inspection_missing" });
  });

  it("blocks the load when a second vehicle is inspected but unsigned", () => {
    const gate = assignedVehiclesInspectionGate(
      "Pickup",
      [{ id: "v1" }, { id: "v2" }],
      [
        inspection({ vehicleId: "v1" }),
        inspection({ vehicleId: "v2", pickupSignedAt: null }),
      ],
      "v1",
      NONE_WAIVED
    );
    expect(gate).toEqual({
      ok: false,
      reason: "inspection_unsigned",
      phase: "Pickup",
    });
  });

  it("blocks the load when a second vehicle is missing a required angle", () => {
    const gate = assignedVehiclesInspectionGate(
      "Pickup",
      [{ id: "v1" }, { id: "v2" }],
      [
        inspection({ vehicleId: "v1" }),
        inspection({ vehicleId: "v2", missingAngle: true }),
      ],
      "v1",
      NONE_WAIVED
    );
    expect(gate).not.toBeNull();
    expect(gate?.ok).toBe(false);
    expect(gate?.reason).toBe("insufficient_evidence");
  });

  it("passes once every assigned vehicle is accounted for", () => {
    const gate = assignedVehiclesInspectionGate(
      "Pickup",
      [{ id: "v1" }, { id: "v2" }],
      [inspection({ vehicleId: "v1" }), inspection({ vehicleId: "v2" })],
      "v1",
      NONE_WAIVED
    );
    expect(gate).toBeNull();
  });

  it("does not assume a fixed fleet size", () => {
    const vehicles = Array.from({ length: 3 }, (_, index) => ({
      id: `v${index + 1}`,
    }));
    const complete = vehicles.map((vehicle) =>
      inspection({ vehicleId: vehicle.id })
    );
    expect(
      assignedVehiclesInspectionGate("Pickup", vehicles, complete, "v1", NONE_WAIVED)
    ).toBeNull();
    expect(
      assignedVehiclesInspectionGate(
        "Pickup",
        vehicles,
        complete.slice(0, 2),
        "v1",
        NONE_WAIVED
      )
    ).not.toBeNull();
  });

  it("keeps legacy single-VIN loads on their existing behaviour", () => {
    // No assignedVehicles rows: the load carries one VIN on the load itself,
    // and its inspection may have a null vehicleId.
    expect(
      assignedVehiclesInspectionGate(
        "Pickup",
        [],
        [inspection({ vehicleId: null })],
        null,
        NONE_WAIVED
      )
    ).toBeNull();
    expect(assignedVehiclesInspectionGate("Pickup", [], [], null, NONE_WAIVED)).toEqual({
      ok: false,
      reason: "inspection_missing",
    });
  });

  it("accepts a one-vehicle assignment whose inspection predates per-vehicle rows", () => {
    expect(
      assignedVehiclesInspectionGate(
        "Pickup",
        [{ id: "v1" }],
        [inspection({ vehicleId: null })],
        null,
        NONE_WAIVED
      )
    ).toBeNull();
  });

  it("requires a signed pickup before any delivery vehicle can clear", () => {
    const gate = assignedVehiclesInspectionGate(
      "Delivery",
      [{ id: "v1" }],
      [
        {
          vehicleId: "v1",
          pickupSignedAt: null,
          deliverySignedAt: SIGNED,
          photos: PHOTO_ANGLES.map((angle) => ({ phase: "Delivery", angle })),
        },
      ],
      "v1",
      NONE_WAIVED
    );
    expect(gate).toEqual({
      ok: false,
      reason: "inspection_unsigned",
      phase: "Pickup",
    });
  });
});

describe("an office waiver is the other way a vehicle is accounted for", () => {
  // The dead end this closes: the driver cannot inspect a car that is not
  // there, and dispatch cannot remove it from the load either, because
  // hasProtectedEvidence refuses every removal once the load carries a single
  // inspection — which it does as soon as the other cars are done.
  it("lets the load advance when the absent vehicle is waived", () => {
    const gate = assignedVehiclesInspectionGate(
      "Pickup",
      [{ id: "v1" }, { id: "v2" }, { id: "v3" }],
      [inspection({ vehicleId: "v1" }), inspection({ vehicleId: "v2" })],
      "v1",
      new Set(["v3"])
    );
    expect(gate).toBeNull();
  });

  it("still blocks the vehicles that were not waived", () => {
    const gate = assignedVehiclesInspectionGate(
      "Pickup",
      [{ id: "v1" }, { id: "v2" }, { id: "v3" }],
      [inspection({ vehicleId: "v1" })],
      "v1",
      new Set(["v3"])
    );
    expect(gate).toEqual({ ok: false, reason: "inspection_missing" });
  });

  it("carries the waiver into delivery, since a car never picked up is never delivered", () => {
    const delivered = (vehicleId: string) => ({
      vehicleId,
      pickupSignedAt: SIGNED,
      deliverySignedAt: SIGNED,
      photos: PHOTO_ANGLES.map((angle) => ({ phase: "Delivery", angle })),
    });
    expect(
      assignedVehiclesInspectionGate(
        "Delivery",
        [{ id: "v1" }, { id: "v2" }],
        [delivered("v1")],
        "v1",
        new Set(["v2"])
      )
    ).toBeNull();
  });

  it("refuses a load whose every vehicle was waived instead of completing nothing", () => {
    const gate = assignedVehiclesInspectionGate(
      "Pickup",
      [{ id: "v1" }, { id: "v2" }],
      [],
      null,
      new Set(["v1", "v2"])
    );
    expect(gate).toEqual({ ok: false, reason: "all_vehicles_waived" });
  });

  it("ignores a waiver for a vehicle that is not on this load", () => {
    const gate = assignedVehiclesInspectionGate(
      "Pickup",
      [{ id: "v1" }, { id: "v2" }],
      [inspection({ vehicleId: "v1" })],
      "v1",
      new Set(["someone-elses-vehicle"])
    );
    expect(gate).toEqual({ ok: false, reason: "inspection_missing" });
  });

  it("seeds past pickup when the only outstanding vehicle is waived", () => {
    expect(
      seedPickupSignedAt(
        [{ id: "v1" }, { id: "v2" }],
        [inspection({ vehicleId: "v1" })],
        new Set(["v2"])
      )
    ).toEqual(SIGNED);
  });
});

describe("seeding a fresh workflow cannot jump the pickup gate", () => {
  it("refuses to seed past pickup when a second vehicle has no evidence", () => {
    // The hole: the newest inspection covers v1 only, but seeding used to read
    // inspections[0] blindly, land the workflow on PickupInspected, and let
    // start-transit carry v2 into transit with nothing recorded against it.
    expect(
      seedPickupSignedAt(
        [{ id: "v1" }, { id: "v2" }],
        [inspection({ vehicleId: "v1" })],
        NONE_WAIVED
      )
    ).toBeNull();
  });

  it("refuses to seed past pickup when a second vehicle is signed but short an angle", () => {
    expect(
      seedPickupSignedAt(
        [{ id: "v1" }, { id: "v2" }],
        [
          inspection({ vehicleId: "v1" }),
          inspection({ vehicleId: "v2", missingAngle: true }),
        ],
        NONE_WAIVED
      )
    ).toBeNull();
  });

  it("seeds past pickup once every assigned vehicle has cleared", () => {
    expect(
      seedPickupSignedAt(
        [{ id: "v1" }, { id: "v2" }],
        [inspection({ vehicleId: "v1" }), inspection({ vehicleId: "v2" })],
        NONE_WAIVED
      )
    ).toEqual(SIGNED);
  });

  it("leaves single-vehicle and legacy loads on the old inference", () => {
    // A driver already mid-load must not be stranded by the stricter rule.
    expect(
      seedPickupSignedAt([{ id: "v1" }], [inspection({ vehicleId: null })], NONE_WAIVED)
    ).toEqual(SIGNED);
    expect(seedPickupSignedAt([], [inspection({ vehicleId: null })], NONE_WAIVED)).toEqual(
      SIGNED
    );
  });

  it("seeds Assigned when nothing is signed at all", () => {
    expect(
      seedPickupSignedAt(
        [{ id: "v1" }],
        [inspection({ vehicleId: "v1", pickupSignedAt: null })],
        NONE_WAIVED
      )
    ).toBeNull();
    expect(seedPickupSignedAt([{ id: "v1" }], [], NONE_WAIVED)).toBeNull();
  });
});

describe("a release names the car it was granted for", () => {
  const car = {
    id: "v2",
    rawVin: "3FA6P0H74JR147890",
    normalizedVin: "3FA6P0H74JR147890",
    vehicleInfo: "2018 Ford Fusion",
  };
  const waiver = {
    vehicleId: "v2",
    vehicleVin: "3FA6P0H74JR147890",
    vehicleLabel: "2018 Ford Fusion",
  };

  it("covers the vehicle it was granted for", () => {
    expect(waivedVehicles([car], [waiver])).toEqual(new Set(["v2"]));
  });

  it("stops covering it once the row describes a DIFFERENT car", () => {
    // p6/vehicle-writer.ts rewrites rawVin and vehicleInfo in place, keeping the
    // id. A release that followed the id alone would hand a custody exemption to
    // whatever car the row now holds.
    const corrected = {
      ...car,
      rawVin: "1G1ZD5ST8LF051234",
      normalizedVin: "1G1ZD5ST8LF051234",
      vehicleInfo: "2020 Chevrolet Malibu",
    };
    expect(waivedVehicles([corrected], [waiver]).size).toBe(0);
  });

  it("stops covering it when only the description changes", () => {
    const relabelled = { ...car, vehicleInfo: "2018 Ford Fusion SE" };
    expect(waivedVehicles([relabelled], [waiver]).size).toBe(0);
  });

  it("falls back to normalizing a raw VIN when none was stored", () => {
    const unnormalized = { ...car, normalizedVin: null };
    expect(waivedVehicles([unnormalized], [waiver])).toEqual(new Set(["v2"]));
  });

  it("covers a car that genuinely has no VIN, matching on label alone", () => {
    const noVin = {
      id: "v9",
      rawVin: null,
      normalizedVin: null,
      vehicleInfo: "Unlisted unit",
    };
    expect(
      waivedVehicles([noVin], [
        { vehicleId: "v9", vehicleVin: null, vehicleLabel: "Unlisted unit" },
      ])
    ).toEqual(new Set(["v9"]));
  });

  it("ignores a release for a car that is not on this load", () => {
    expect(waivedVehicles([car], [{ ...waiver, vehicleId: "somewhere-else" }]).size).toBe(0);
  });
});
