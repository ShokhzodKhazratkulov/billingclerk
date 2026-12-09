import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";

vi.mock("server-only", () => ({}));

import { createTrip } from "@/lib/trips/create";
import { readTripList } from "@/lib/trips/read";

const databaseUrl = process.env.TEST_DATABASE_URL ?? (
  process.env.RUN_LIVE_DB_TESTS === "1" ? process.env.DATABASE_URL : undefined
);
const run = `trip_read_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
const ids = {
  org: `${run}_org`,
  driverA: `${run}_driver_a`,
  driverB: `${run}_driver_b`,
};
const actor = {
  orgId: ids.org,
  userId: `${run}_user`,
  email: "dispatcher@example.com",
  role: "dispatcher" as const,
};

describe.skipIf(!databaseUrl)("Trip workspace read gate against PostgreSQL", () => {
  let pool: pg.Pool;
  let prisma: PrismaClient;

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: databaseUrl, max: 2 });
    prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${ids.org}, true)`;
      await tx.organization.create({ data: { id: ids.org, name: ids.org } });
      await tx.driver.createMany({ data: [
        { id: ids.driverA, orgId: ids.org, name: "Driver Alpha" },
        { id: ids.driverB, orgId: ids.org, name: "Driver Bravo" },
      ] });
    });

    const specs = [
      { requestId: `${run}_one`, name: "Morning run", driverId: ids.driverA, plannedStartAt: "2026-08-21T08:00:00.000Z", plannedEndAt: "2026-08-21T12:00:00.000Z" },
      { requestId: `${run}_two`, name: "Afternoon run", driverId: ids.driverA, plannedStartAt: "2026-08-21T15:00:00.000Z", plannedEndAt: "2026-08-21T20:00:00.000Z" },
      { requestId: `${run}_three`, name: "Next-day run", driverId: ids.driverA, plannedStartAt: "2026-08-22T09:00:00.000Z", plannedEndAt: "2026-08-22T18:00:00.000Z" },
      { requestId: `${run}_four`, name: "Ready run", driverId: ids.driverB, plannedStartAt: "2026-08-23T09:00:00.000Z", plannedEndAt: "2026-08-23T18:00:00.000Z" },
    ];
    const createdIds: string[] = [];
    for (const spec of specs) {
      const created = await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.current_org', ${ids.org}, true)`;
        return createTrip(tx, actor, spec);
      });
      if (!created.ok) throw new Error(`Trip fixture creation failed: ${created.code}`);
      createdIds.push(created.receipt.tripId);
    }
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${ids.org}, true)`;
      await tx.trip.update({ where: { id: createdIds[3] }, data: { status: "Ready" } });
    });
  });

  afterAll(async () => {
    if (!prisma) return;
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${ids.org}, true)`;
      await tx.organization.delete({ where: { id: ids.org } });
      await tx.appConfig.deleteMany({ where: { key: `trip_seq:${ids.org}` } });
    }).catch(() => {});
    await prisma.$disconnect();
    await pool.end();
  });

  it("returns exactly three Planning Trips and honors driver/date filters", async () => {
    const result = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${ids.org}, true)`;
      const planning = await readTripList(tx, ids.org, { status: "Planning" });
      const driver = await readTripList(tx, ids.org, { status: "Ready", driverId: ids.driverB });
      const day = await readTripList(tx, ids.org, {
        status: "Planning",
        plannedFrom: "2026-08-21T00:00:00.000Z",
        plannedTo: "2026-08-21T23:59:59.999Z",
      });
      return { planning, driver, day };
    });

    expect(result.planning).toHaveLength(3);
    expect(result.planning.every((trip) => trip.status === "Planning")).toBe(true);
    expect(result.planning.every((trip) => trip.driver?.label === "Driver Alpha")).toBe(true);
    expect(result.driver).toHaveLength(1);
    expect(result.driver[0]).toMatchObject({ status: "Ready", driverId: ids.driverB });
    expect(result.day.map((trip) => trip.name)).toEqual(["Morning run", "Afternoon run"]);
    expect(result.day.every((trip) => trip.plannedStartAt?.startsWith("2026-08-21"))).toBe(true);
  });
});
