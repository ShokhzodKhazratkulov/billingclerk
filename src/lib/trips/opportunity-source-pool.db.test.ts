import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient, type Prisma } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";

vi.mock("server-only", () => ({}));

import { readTripOpportunitySourceTx } from "./opportunity-source-server";

const databaseUrl = process.env.TEST_DATABASE_URL ?? (
  process.env.RUN_LIVE_DB_TESTS === "1" ? process.env.DATABASE_URL : undefined
);
const run = `trip_opportunity_pool_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
const ids = {
  org: `${run}_org`,
  driver: `${run}_driver`,
  truck: `${run}_truck`,
  trailer: `${run}_trailer`,
  trip: `${run}_trip`,
  order: `${run}_order`,
  eligibleLoad: `${run}_z_eligible`,
};

describe.skipIf(!databaseUrl)("Trip opportunity eligible-pool cutoff against PostgreSQL", () => {
  let pool: pg.Pool;
  let prisma: PrismaClient;

  async function inOrg<T>(work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    return prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${ids.org}, true)`;
      return work(tx);
    }, { timeout: 20_000, maxWait: 15_000 });
  }

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: databaseUrl, max: 4 });
    prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
    await inOrg(async (tx) => {
      await tx.organization.create({ data: { id: ids.org, name: ids.org } });
      await tx.driver.create({
        data: { id: ids.driver, orgId: ids.org, name: "Pool Driver" },
      });
      await tx.truck.create({
        data: { id: ids.truck, orgId: ids.org, unitNumber: `${run}-truck` },
      });
      await tx.trailer.create({
        data: {
          id: ids.trailer,
          orgId: ids.org,
          unitNumber: `${run}-trailer`,
          trailerType: "CarHauler",
          nominalVehicleCapacity: 7,
        },
      });
      await tx.trip.create({
        data: {
          id: ids.trip,
          orgId: ids.org,
          tripNumber: `${run}-trip`,
          driverId: ids.driver,
          truckId: ids.truck,
          trailerId: ids.trailer,
          plannedStartAt: new Date("2026-08-23T08:00:00.000Z"),
          plannedEndAt: new Date("2026-08-24T22:00:00.000Z"),
        },
      });
      await tx.order.createMany({
        data: Array.from({ length: 201 }, (_, index) => ({
          id: `${ids.order}_${index}`,
          orgId: ids.org,
          customerName: "Pool Broker",
          origin: "Detroit",
          destination: "Chicago",
        })),
      });
      const createdAt = new Date("2026-08-23T00:00:00.000Z");
      const rejected = Array.from({ length: 200 }, (_, index) => ({
        id: `${run}_a_rejected_${String(index).padStart(3, "0")}`,
        orgId: ids.org,
        orderId: `${ids.order}_${index}`,
        splitSequence: 1,
        loadNumber: `${run}-rejected-${index}`,
        customerName: "Pool Broker",
        origin: "Detroit",
        destination: "Chicago",
        status: "InTransit",
        pickupDate: new Date("2026-08-23T12:00:00.000Z"),
        promisedDeliveryDate: new Date("2026-08-24T12:00:00.000Z"),
        originLat: 42.3314,
        originLng: -83.0458,
        destLat: 41.8781,
        destLng: -87.6298,
        vehicleCount: 1,
        createdAt,
      }));
      await tx.load.createMany({ data: [
        ...rejected,
        {
          ...rejected[0],
          id: ids.eligibleLoad,
          orderId: `${ids.order}_200`,
          loadNumber: `${run}-eligible`,
          status: "Pending",
        },
      ] });
      await tx.vehicle.createMany({
        data: [...rejected.map(({ id, orderId }) => ({
          id: `${id}_vehicle`,
          orgId: ids.org,
          orderId,
          assignedLoadId: id,
          position: 1,
          source: "manual",
        })), {
          id: `${ids.eligibleLoad}_vehicle`,
          orgId: ids.org,
          orderId: `${ids.order}_200`,
          assignedLoadId: ids.eligibleLoad,
          position: 1,
          source: "manual",
        }],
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

  it("finds eligible row 201 after two hundred older execution-owned loads", async () => {
    const source = await inOrg((tx) =>
      readTripOpportunitySourceTx(tx, ids.org, ids.trip, 0)
    );
    expect(source?.loads.map(({ loadId }) => loadId)).toEqual([ids.eligibleLoad]);
    expect(source?.poolTruncated).toBe(false);
  });
});
