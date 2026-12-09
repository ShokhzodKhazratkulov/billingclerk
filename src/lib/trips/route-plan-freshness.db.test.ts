import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient, type Prisma } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";

vi.mock("server-only", () => ({}));

import {
  readTripRouteSourceTx,
  revalidateTripRouteSourceTx,
} from "./route-plan-server";

const databaseUrl = process.env.TEST_DATABASE_URL ?? (
  process.env.RUN_LIVE_DB_TESTS === "1" ? process.env.DATABASE_URL : undefined
);
const run = `trip_route_fresh_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
const ids = {
  org: `${run}_org`,
  driver: `${run}_driver`,
  trailer: `${run}_trailer`,
  trip: `${run}_trip`,
  order: `${run}_order`,
  load: `${run}_load`,
  vehicle: `${run}_vehicle`,
  membership: `${run}_membership`,
  pickup: `${run}_pickup`,
  delivery: `${run}_delivery`,
  movement: `${run}_movement`,
  compensation: `${run}_compensation`,
  policy: `${run}_policy`,
};

describe.skipIf(!databaseUrl)("paid Trip route source freshness against PostgreSQL", () => {
  let pool: pg.Pool;
  let prisma: PrismaClient;

  async function inOrg<T>(
    work: (tx: Prisma.TransactionClient) => Promise<T>
  ): Promise<T> {
    return prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${ids.org}, true)`;
      return work(tx);
    }, { timeout: 15_000, maxWait: 15_000 });
  }

  async function initialSource() {
    return inOrg(async (tx) => {
      const source = await readTripRouteSourceTx(tx, ids.org, ids.trip, 0);
      if (!source) throw new Error("Seeded Trip route source is missing");
      return source;
    });
  }

  async function acrossPaidBoundary(
    mutate: () => Promise<void>
  ): Promise<Awaited<ReturnType<typeof revalidateTripRouteSourceTx>>> {
    const reviewed = await initialSource();
    await mutate();
    return inOrg((tx) =>
      revalidateTripRouteSourceTx(tx, ids.org, ids.trip, reviewed)
    );
  }

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: databaseUrl, max: 4 });
    prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
    await inOrg(async (tx) => {
      await tx.organization.create({ data: { id: ids.org, name: ids.org } });
      await tx.driver.create({
        data: { id: ids.driver, orgId: ids.org, name: "Route Driver" },
      });
      await tx.trailer.create({
        data: {
          id: ids.trailer,
          orgId: ids.org,
          unitNumber: `${run}-trailer`,
          trailerType: "CarHauler",
          nominalVehicleCapacity: 2,
        },
      });
      await tx.trip.create({
        data: {
          id: ids.trip,
          orgId: ids.org,
          tripNumber: `${run}-trip`,
          status: "Planning",
          driverId: ids.driver,
          trailerId: ids.trailer,
          plannedStartAt: new Date("2026-08-23T08:00:00.000Z"),
        },
      });
      await tx.order.create({
        data: {
          id: ids.order,
          orgId: ids.org,
          customerName: "Route Broker",
          origin: "Detroit",
          destination: "Chicago",
        },
      });
      await tx.load.create({
        data: {
          id: ids.load,
          orgId: ids.org,
          orderId: ids.order,
          customerName: "Route Broker",
          origin: "Detroit",
          destination: "Chicago",
          vehicleCount: 1,
        },
      });
      await tx.vehicle.create({
        data: {
          id: ids.vehicle,
          orgId: ids.org,
          orderId: ids.order,
          assignedLoadId: ids.load,
          position: 1,
          source: "manual",
        },
      });
      await tx.loadCompensation.create({
        data: {
          id: ids.compensation,
          orgId: ids.org,
          orderId: ids.order,
          loadId: ids.load,
          allocatedGrossCents: 100_000,
          driverPayCents: 30_000,
          netProfitCents: 70_000,
          allocationStatus: "Confirmed",
        },
      });
      await tx.tripLoad.create({
        data: {
          id: ids.membership,
          orgId: ids.org,
          tripId: ids.trip,
          loadId: ids.load,
          addedByUserId: `${run}_dispatcher`,
        },
      });
      await tx.tripStop.createMany({ data: [
        {
          id: ids.pickup,
          orgId: ids.org,
          tripId: ids.trip,
          sequence: 1,
          purpose: "Pickup",
          name: "Detroit pickup",
          latitude: 42.3314,
          longitude: -83.0458,
        },
        {
          id: ids.delivery,
          orgId: ids.org,
          tripId: ids.trip,
          sequence: 2,
          purpose: "Delivery",
          name: "Chicago delivery",
          latitude: 41.8781,
          longitude: -87.6298,
        },
      ] });
      await tx.vehicleMovement.create({
        data: {
          id: ids.movement,
          orgId: ids.org,
          tripId: ids.trip,
          tripLoadId: ids.membership,
          loadId: ids.load,
          vehicleId: ids.vehicle,
          pickupStopId: ids.pickup,
          deliveryStopId: ids.delivery,
          capacityUnits: 1,
        },
      });
      await tx.orgConfig.create({
        data: {
          orgId: ids.org,
          key: "trips.driverPayEnabled",
          value: "true",
          isSecret: false,
        },
      });
      await tx.driverCompensationPolicy.create({
        data: {
          id: ids.policy,
          orgId: ids.org,
          driverId: ids.driver,
          executionScope: "Trip",
          basis: "PerMile",
          perMileCents: 100,
          effectiveFrom: new Date("2026-01-01T00:00:00.000Z"),
        },
      });
    });
  });

  afterAll(async () => {
    if (!prisma) return;
    await inOrg((tx) => tx.organization.delete({ where: { id: ids.org } }))
      .catch(() => undefined);
    await prisma.$disconnect();
    await pool.end();
  });

  it("returns typed stale when allocation changes without Trip.version changing", async () => {
    const before = await initialSource();
    await expect(acrossPaidBoundary(async () => {
      await inOrg(async (tx) => {
        const changed = await tx.loadCompensation.updateMany({
          where: { id: ids.compensation, orgId: ids.org },
          data: {
            allocatedGrossCents: 125_000,
            netProfitCents: 95_000,
          },
        });
        expect(changed.count).toBe(1);
      });
    })).rejects.toMatchObject({ code: "trip_route_stale" });
    const after = await initialSource();
    expect(after.tripVersion).toBe(before.tripVersion);
    expect(after.sourceFingerprint).not.toBe(before.sourceFingerprint);
  });

  it("returns typed stale when the effective pay-policy revision changes at the same Trip.version", async () => {
    const before = await initialSource();
    await expect(acrossPaidBoundary(async () => {
      await inOrg(async (tx) => {
        const effectiveFrom = new Date("2026-08-22T00:00:00.000Z");
        await tx.driverCompensationPolicy.update({
          where: { id: ids.policy },
          data: { effectiveTo: effectiveFrom },
        });
        await tx.driverCompensationPolicy.create({
          data: {
            id: `${ids.policy}_next`,
            orgId: ids.org,
            driverId: ids.driver,
            executionScope: "Trip",
            basis: "PerMile",
            perMileCents: 200,
            effectiveFrom,
          },
        });
      });
    })).rejects.toMatchObject({ code: "trip_route_stale" });
    const after = await initialSource();
    expect(after.tripVersion).toBe(before.tripVersion);
    expect(after.policy).toMatchObject({ id: `${ids.policy}_next`, perMileCents: 200 });
    expect(after.sourceFingerprint).not.toBe(before.sourceFingerprint);
  });

  it("returns typed stale when the organization driver-pay setting changes at the same Trip.version", async () => {
    const before = await initialSource();
    await expect(acrossPaidBoundary(async () => {
      await inOrg(async (tx) => {
        const changed = await tx.orgConfig.updateMany({
          where: {
            orgId: ids.org,
            key: "trips.driverPayEnabled",
            value: "true",
          },
          data: { value: "false" },
        });
        expect(changed.count).toBe(1);
      });
    })).rejects.toMatchObject({ code: "trip_route_stale" });
    const after = await initialSource();
    expect(after.tripVersion).toBe(before.tripVersion);
    expect(after.driverPayEnabled).toBe(false);
    expect(after.policy).toBeNull();
    expect(after.sourceFingerprint).not.toBe(before.sourceFingerprint);
  });
});
