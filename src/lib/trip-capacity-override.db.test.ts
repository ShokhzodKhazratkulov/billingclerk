import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient, type Prisma } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";

vi.mock("server-only", () => ({}));

import { amendTrip } from "@/lib/trips/amend";
import { readTripDetail } from "@/lib/trips/read";
import { markTripReady } from "@/lib/trips/ready";
import { releaseTrip } from "@/lib/trips/release";

const databaseUrl = process.env.TEST_DATABASE_URL ?? (
  process.env.RUN_LIVE_DB_TESTS === "1" ? process.env.DATABASE_URL : undefined
);
const run = `trip_cap_override_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
const orgId = `${run}_org`;
const driverId = `${run}_driver`;
const truckId = `${run}_truck`;
const trailerId = `${run}_trailer`;
const actor = {
  orgId,
  userId: `${run}_user`,
  email: "dispatcher@example.test",
  role: "dispatcher" as const,
  driverId: null,
};
const REASON = "Owner measured the deck; the third car rides on the head rack.";

interface TripFixture {
  tripId: string;
  loadId: string;
  orderId: string;
  pickupStopId: string;
  deliveryStopId: string;
  tripLoadId: string;
}

describe.skipIf(!databaseUrl)("Trip capacity override survives to Release", () => {
  let pool: pg.Pool;
  let prisma: PrismaClient;

  const scoped = <T>(fn: (tx: Prisma.TransactionClient) => Promise<T>) =>
    prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${orgId}, true)`;
      return fn(tx);
    }, { timeout: 20_000 });

  /**
   * A Planning Trip whose active manifest (two vehicles) exceeds the trailer's
   * nominal capacity of one, so `capacity` is the ONLY readiness blocker.
   */
  async function seedOverCapacityTrip(key: string, day: string): Promise<TripFixture> {
    const fixture: TripFixture = {
      tripId: `${run}_${key}_trip`,
      loadId: `${run}_${key}_load`,
      orderId: `${run}_${key}_order`,
      pickupStopId: `${run}_${key}_pickup`,
      deliveryStopId: `${run}_${key}_delivery`,
      tripLoadId: `${run}_${key}_membership`,
    };
    await scoped(async (tx) => {
      await tx.order.create({
        data: {
          id: fixture.orderId,
          orgId,
          customerName: "Capacity Broker",
          origin: "Detroit, MI",
          destination: "Chicago, IL",
        },
      });
      await tx.load.create({
        data: {
          id: fixture.loadId,
          orgId,
          orderId: fixture.orderId,
          loadNumber: `${run}-${key}`,
          customerName: "Capacity Broker",
          origin: "Detroit, MI",
          destination: "Chicago, IL",
        },
      });
      await tx.trip.create({
        data: {
          id: fixture.tripId,
          orgId,
          tripNumber: `${run}-${key}`,
          status: "Planning",
          driverId,
          truckId,
          trailerId,
          // Distinct days: the shared driver/truck/trailer must not collide
          // with an earlier fixture's still-active reservation.
          plannedStartAt: new Date(`${day}T12:00:00.000Z`),
          plannedEndAt: new Date(`${day}T23:00:00.000Z`),
        },
      });
      await tx.tripLoad.create({
        data: {
          id: fixture.tripLoadId,
          orgId,
          tripId: fixture.tripId,
          loadId: fixture.loadId,
          addedByUserId: actor.userId,
        },
      });
      await tx.tripStop.createMany({
        data: [
          {
            id: fixture.pickupStopId,
            orgId,
            tripId: fixture.tripId,
            sequence: 1,
            name: "Detroit yard",
            purpose: "Pickup",
          },
          {
            id: fixture.deliveryStopId,
            orgId,
            tripId: fixture.tripId,
            sequence: 2,
            name: "Chicago yard",
            purpose: "Delivery",
          },
        ],
      });
      for (const position of [1, 2]) {
        await addVehicle(tx, fixture, key, position);
      }
    });
    return fixture;
  }

  async function addVehicle(
    tx: Prisma.TransactionClient,
    fixture: TripFixture,
    key: string,
    position: number
  ): Promise<void> {
    const vehicleId = `${run}_${key}_vehicle_${position}`;
    await tx.vehicle.create({
      data: {
        id: vehicleId,
        orgId,
        orderId: fixture.orderId,
        assignedLoadId: fixture.loadId,
        position,
        source: "manual",
      },
    });
    await tx.vehicleMovement.create({
      data: {
        id: `${run}_${key}_movement_${position}`,
        orgId,
        tripId: fixture.tripId,
        tripLoadId: fixture.tripLoadId,
        loadId: fixture.loadId,
        vehicleId,
        pickupStopId: fixture.pickupStopId,
        deliveryStopId: fixture.deliveryStopId,
        capacityUnits: 1,
      },
    });
  }

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: databaseUrl, max: 4 });
    prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
    await prisma.organization.create({ data: { id: orgId, name: orgId } });
    await scoped(async (tx) => {
      await tx.orgConfig.create({
        data: {
          orgId,
          key: "trips.capacityOverrideRoles",
          value: JSON.stringify(["dispatcher"]),
          isSecret: false,
        },
      });
      await tx.truck.create({ data: { id: truckId, orgId, unitNumber: `${run}-T` } });
      await tx.trailer.create({
        data: {
          id: trailerId,
          orgId,
          unitNumber: `${run}-R`,
          trailerType: "CarHauler",
          // One slot, two cars: capacity is the single readiness blocker.
          nominalVehicleCapacity: 1,
        },
      });
      await tx.driver.create({
        data: { id: driverId, orgId, name: "Override Driver", truckId, trailerId },
      });
    });
  });

  afterAll(async () => {
    if (!prisma) return;
    await prisma.organization.delete({ where: { id: orgId } }).catch(() => {});
    await prisma.$disconnect();
    await pool.end();
  });

  it("releases a Trip whose capacity blocker was overridden at Ready", async () => {
    const fixture = await seedOverCapacityTrip("release", "2026-08-25");
    const ready = await scoped((tx) => markTripReady(tx, actor, fixture.tripId, {
      requestId: `${run}_release_ready`,
      expectedVersion: 0,
      capacityOverrideReason: REASON,
    }));
    expect(ready).toMatchObject({ ok: true, receipt: { version: 1, status: "Ready" } });

    const released = await scoped((tx) => releaseTrip(tx, actor, fixture.tripId, {
      requestId: `${run}_release_release`,
      expectedVersion: 1,
    }));
    expect(released.write).toMatchObject({
      ok: true,
      receipt: { version: 2, status: "Released", effect: "released" },
    });
    expect(await scoped((tx) => tx.load.findFirstOrThrow({
      where: { id: fixture.loadId, orgId },
      select: { driverId: true, truckId: true, trailerId: true },
    }))).toEqual({ driverId, truckId, trailerId });
  });

  it("refuses release when the manifest changed after the override was accepted", async () => {
    const fixture = await seedOverCapacityTrip("drift", "2026-09-01");
    expect(await scoped((tx) => markTripReady(tx, actor, fixture.tripId, {
      requestId: `${run}_drift_ready`,
      expectedVersion: 0,
      capacityOverrideReason: REASON,
    }))).toMatchObject({ ok: true, receipt: { version: 1 } });

    // A third car joins the same load AFTER the override was accepted. Every
    // other readiness rule still passes, so only the pinned plan has moved.
    await scoped((tx) => addVehicle(tx, fixture, "drift", 3));

    const refused = await scoped((tx) => releaseTrip(tx, actor, fixture.tripId, {
      requestId: `${run}_drift_release`,
      expectedVersion: 1,
    }));
    expect(refused.write).toMatchObject({
      ok: false,
      code: "trip_capacity_override_stale",
    });
    expect(await scoped((tx) => tx.trip.findFirstOrThrow({
      where: { id: fixture.tripId, orgId },
      select: { status: true, version: true },
    }))).toEqual({ status: "Ready", version: 1 });
  });

  it("clears the pinned override when planning is reopened", async () => {
    const fixture = await seedOverCapacityTrip("reopen", "2026-09-08");
    expect(await scoped((tx) => markTripReady(tx, actor, fixture.tripId, {
      requestId: `${run}_reopen_ready`,
      expectedVersion: 0,
      capacityOverrideReason: REASON,
    }))).toMatchObject({ ok: true, receipt: { version: 1 } });
    expect(await scoped((tx) => tx.trip.findFirstOrThrow({
      where: { id: fixture.tripId, orgId },
      select: {
        capacityOverrideReason: true,
        capacityOverrideRole: true,
        capacityOverridePlanDigest: true,
      },
    }))).toMatchObject({
      capacityOverrideReason: REASON,
      capacityOverrideRole: "dispatcher",
      capacityOverridePlanDigest: expect.any(String),
    });

    expect(await scoped((tx) => amendTrip(tx, actor, fixture.tripId, {
      requestId: `${run}_reopen_amend`,
      expectedVersion: 1,
      action: "reopen_planning",
      reason: "Re-check the deck before dispatch.",
    }))).toMatchObject({ write: { ok: true, receipt: { status: "Planning", version: 2 } } });
    expect(await scoped((tx) => tx.trip.findFirstOrThrow({
      where: { id: fixture.tripId, orgId },
      select: {
        capacityOverrideReason: true,
        capacityOverrideRole: true,
        capacityOverridePlanDigest: true,
      },
    }))).toEqual({
      capacityOverrideReason: null,
      capacityOverrideRole: null,
      capacityOverridePlanDigest: null,
    });

    // Marking ready again without a reason must NOT inherit the cleared override.
    expect(await scoped((tx) => markTripReady(tx, actor, fixture.tripId, {
      requestId: `${run}_reopen_ready_again`,
      expectedVersion: 2,
    }))).toMatchObject({ ok: false, code: "trip_not_ready" });
  });

  it("refuses release when the overriding role lost the capacity-override right", async () => {
    const fixture = await seedOverCapacityTrip("role", "2026-09-15");
    expect(await scoped((tx) => markTripReady(tx, actor, fixture.tripId, {
      requestId: `${run}_role_ready`,
      expectedVersion: 0,
      capacityOverrideReason: REASON,
    }))).toMatchObject({ ok: true, receipt: { version: 1 } });

    await scoped((tx) => tx.orgConfig.update({
      where: { orgId_key: { orgId, key: "trips.capacityOverrideRoles" } },
      data: { value: JSON.stringify(["owner"]) },
    }));
    const refused = await scoped((tx) => releaseTrip(tx, actor, fixture.tripId, {
      requestId: `${run}_role_release`,
      expectedVersion: 1,
    }));
    // The plan did NOT change; saying so would send the operator to reopen
    // planning when the actual repair is in Settings → Trip Operations.
    expect(refused.write).toMatchObject({
      ok: false,
      code: "trip_capacity_override_unauthorized",
      message: expect.stringContaining("Settings → Trip Operations"),
    });
    await scoped((tx) => tx.orgConfig.update({
      where: { orgId_key: { orgId, key: "trips.capacityOverrideRoles" } },
      data: { value: JSON.stringify(["dispatcher"]) },
    }));
    expect(await scoped((tx) => releaseTrip(tx, actor, fixture.tripId, {
      requestId: `${run}_role_release_restored`,
      expectedVersion: 1,
    }))).toMatchObject({ write: { ok: true, receipt: { status: "Released", version: 2 } } });
  });

  it("names the stored role when it was never eligible to override at all", async () => {
    const fixture = await seedOverCapacityTrip("badrole", "2026-09-22");
    expect(await scoped((tx) => markTripReady(tx, actor, fixture.tripId, {
      requestId: `${run}_badrole_ready`,
      expectedVersion: 0,
      capacityOverrideReason: REASON,
    }))).toMatchObject({ ok: true, receipt: { version: 1 } });
    // Simulates a role demoted out of the vocabulary, or a hand-edited row.
    await scoped((tx) => tx.trip.update({
      where: { id: fixture.tripId },
      data: { capacityOverrideRole: "driver" },
    }));

    const refused = await scoped((tx) => releaseTrip(tx, actor, fixture.tripId, {
      requestId: `${run}_badrole_release`,
      expectedVersion: 1,
    }));
    expect(refused.write).toMatchObject({
      ok: false,
      code: "trip_capacity_override_unauthorized",
    });
    // The blocker must name the real cause, not degrade to a generic refusal.
    const details = refused.write.ok ? null : refused.write.details;
    expect(JSON.stringify(details)).toContain("the driver role that approved this override");
  });

  it("tells a retired override apart from a revoked role in the readiness snapshot", async () => {
    const fixture = await seedOverCapacityTrip("snapshot", "2026-09-29");
    expect(await scoped((tx) => markTripReady(tx, actor, fixture.tripId, {
      requestId: `${run}_snapshot_ready`,
      expectedVersion: 0,
      capacityOverrideReason: REASON,
    }))).toMatchObject({ ok: true, receipt: { version: 1 } });
    expect(await scoped((tx) => readTripDetail(tx, orgId, fixture.tripId))).toMatchObject({
      readiness: {
        ready: true,
        capacityOverride: "applied",
        capacityOverrideStale: false,
        capacityOverrideUnauthorized: false,
        capacityPlanDigest: expect.any(String),
      },
    });

    await scoped((tx) => addVehicle(tx, fixture, "snapshot", 3));
    const drifted = await scoped((tx) => readTripDetail(tx, orgId, fixture.tripId));
    expect(drifted).toMatchObject({
      readiness: {
        ready: false,
        capacityOverride: "plan_changed",
        capacityOverrideStale: true,
        capacityOverrideUnauthorized: false,
      },
    });
    expect(drifted?.readiness.blockers.find((entry) => entry.code === "capacity")?.message)
      .toContain("retired when the Trip plan changed");
  });
});
