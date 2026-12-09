import { describe, expect, it, vi } from "vitest";
import type { Prisma } from "@prisma/client";
import { readTripResourceConflicts } from "./resource-availability";

function txFixture(input?: {
  availabilityStatus?: string;
  trips?: Array<Record<string, unknown>>;
  owners?: Array<Record<string, unknown>>;
}) {
  const driverFindFirst = vi.fn().mockResolvedValue({
    availabilityStatus: input?.availabilityStatus ?? "Available",
  });
  const driverFindMany = vi.fn().mockResolvedValue(input?.owners ?? []);
  const tripFindMany = vi.fn().mockResolvedValue(input?.trips ?? []);
  return {
    tx: {
      driver: { findFirst: driverFindFirst, findMany: driverFindMany },
      trip: { findMany: tripFindMany },
    } as unknown as Prisma.TransactionClient,
    driverFindFirst,
    driverFindMany,
    tripFindMany,
  };
}

describe("Trip resource availability", () => {
  const window = {
    plannedStartAt: new Date("2026-02-13T00:00:00.000Z"),
    plannedEndAt: new Date("2026-02-13T23:59:59.999Z"),
  };

  it("surfaces off-duty, overlapping Trip, and another driver's rig ownership", async () => {
    const { tx, tripFindMany } = txFixture({
      availabilityStatus: "OffDuty",
      trips: [{
        id: "trip-2",
        tripNumber: "TRIP-000002",
        driverId: "driver-1",
        truckId: "truck-1",
        trailerId: null,
      }],
      owners: [{
        id: "driver-2",
        name: "Other Driver",
        truckId: "truck-1",
        trailerId: "trailer-1",
      }],
    });
    const result = await readTripResourceConflicts(
      tx,
      "org-a",
      { driverId: "driver-1", truckId: "truck-1", trailerId: "trailer-1" },
      window,
      "trip-1"
    );
    expect(result.map(({ resource, code }) => [resource, code])).toEqual([
      ["driver", "off_duty"],
      ["driver", "trip_overlap"],
      ["truck", "trip_overlap"],
      ["truck", "assigned_to_other_driver"],
      ["trailer", "assigned_to_other_driver"],
    ]);
    expect(tripFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        orgId: "org-a",
        id: { not: "trip-1" },
        status: { in: ["Planning", "Ready", "Released", "InProgress", "AllDelivered"] },
      }),
    }));
  });

  it("returns no invented conflict when no resource is selected", async () => {
    const { tx, tripFindMany } = txFixture();
    await expect(readTripResourceConflicts(
      tx,
      "org-a",
      { driverId: null, truckId: null, trailerId: null },
      window
    )).resolves.toEqual([]);
    expect(tripFindMany).not.toHaveBeenCalled();
  });
});
