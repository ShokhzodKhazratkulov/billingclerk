import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { resolveSubjects } from "./write-support";

function tx() {
  return {
    load: {
      findFirst: vi.fn(async () => ({
        id: "load_1",
        driverId: "driver_1",
        truckId: "truck_1",
        trailerId: "trailer_1",
      })),
    },
    driver: {
      findFirst: vi.fn(async () => ({ id: "driver_1", name: "Driver One" })),
    },
    truck: { findFirst: vi.fn(async () => ({ id: "truck_1" })) },
    trailer: { findFirst: vi.fn(async () => ({ id: "trailer_1" })) },
    trip: { findFirst: vi.fn() },
  };
}

describe("resolveSubjects create provenance", () => {
  it("derives omitted driver/truck/trailer from the load", async () => {
    const database = tx();
    await expect(
      resolveSubjects(
        database as never,
        "org_1",
        {
          driverId: undefined,
          truckId: undefined,
          trailerId: undefined,
          tripId: undefined,
          loadId: "load_1",
        },
        true
      )
    ).resolves.toEqual({
      ok: true,
      ids: {
        driverId: "driver_1",
        truckId: "truck_1",
        trailerId: "trailer_1",
        tripId: null,
        loadId: "load_1",
      },
      driverName: "Driver One",
    });
  });

  it("preserves explicit bobtail nulls instead of deriving them", async () => {
    const database = tx();
    await expect(
      resolveSubjects(
        database as never,
        "org_1",
        {
          driverId: null,
          truckId: null,
          trailerId: null,
          tripId: undefined,
          loadId: "load_1",
        },
        true
      )
    ).resolves.toEqual({
      ok: true,
      ids: {
        driverId: null,
        truckId: null,
        trailerId: null,
        tripId: null,
        loadId: "load_1",
      },
      driverName: null,
    });
    expect(database.driver.findFirst).not.toHaveBeenCalled();
    expect(database.truck.findFirst).not.toHaveBeenCalled();
    expect(database.trailer.findFirst).not.toHaveBeenCalled();
  });
});
