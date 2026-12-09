import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";

vi.mock("server-only", () => ({}));

import { analyzeTripCapacity } from "@/lib/trips/capacity";
import { planDriverDayTrip } from "@/lib/trips/builder-plan";

const databaseUrl = process.env.RUN_LIVE_DB_TESTS === "1" ? process.env.DATABASE_URL : undefined;
const orgId = "org_default";
const driverId = "cmr18ibz100012mxu1c1qdp0i";

describe.skipIf(!databaseUrl)("live 2026-02-13 Trip builder acceptance census", () => {
  let pool: pg.Pool;
  let prisma: PrismaClient;

  beforeAll(() => {
    pool = new pg.Pool({ connectionString: databaseUrl, max: 2 });
    prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
  });

  afterAll(async () => {
    if (!prisma) return;
    await prisma.$disconnect();
    await pool.end();
  });

  it("plans the immutable real row as 8 movements, 11 stops, and zero final onboard", async () => {
    const rows = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${orgId}, true)`;
      return tx.load.findMany({
        where: {
          orgId,
          driverId,
          pickupDate: {
            gte: new Date("2026-02-13T00:00:00.000Z"),
            lt: new Date("2026-02-14T00:00:00.000Z"),
          },
        },
        orderBy: [{ boardPosition: "asc" }, { loadNumber: "asc" }, { id: "asc" }],
        select: {
          id: true,
          loadNumber: true,
          boardPosition: true,
          origin: true,
          originAddress: true,
          originType: true,
          originLat: true,
          originLng: true,
          destination: true,
          destinationAddress: true,
          destinationType: true,
          destLat: true,
          destLng: true,
          assignedVehicles: {
            where: { voidedAt: null },
            select: { id: true },
          },
        },
      });
    });
    expect(rows).toHaveLength(8);
    const plan = planDriverDayTrip(rows.map((row) => ({ ...row, vehicles: row.assignedVehicles })));
    expect(plan.stops).toHaveLength(11);
    expect(plan.movements).toHaveLength(8);
    const capacity = analyzeTripCapacity(
      plan.stops.map((stop) => ({ id: stop.key, sequence: stop.sequence })),
      plan.movements.map((movement, index) => ({
        id: `live-${index}`,
        vehicleId: movement.vehicleId,
        pickupStopId: movement.pickupStopKey,
        deliveryStopId: movement.deliveryStopKey,
        capacityUnits: 1,
        removedAt: null,
      })),
      null
    );
    expect(capacity).toMatchObject({ peakOnboard: 8, finalOnboard: 0, capacityStatus: "skipped" });
    expect(capacity.issues).toEqual([]);
  });
});
