import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";

vi.mock("server-only", () => ({}));

import { assignTripResources } from "@/lib/trips/assignment";
import { cancelPlanningTrip } from "@/lib/trips/cancel";
import { createTrip } from "@/lib/trips/create";
import { addLoadToTrip } from "@/lib/trips/membership";
import { reorderTripStops } from "@/lib/trips/reorder";

const databaseUrl = process.env.TEST_DATABASE_URL ?? (
  process.env.RUN_LIVE_DB_TESTS === "1" ? process.env.DATABASE_URL : undefined
);
const run = `trip_services_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
const ids = {
  org: `${run}_org`,
  driver: `${run}_driver`,
  truck: `${run}_truck`,
  trailer: `${run}_trailer`,
  order: `${run}_order`,
  load: `${run}_load`,
  vehicle: `${run}_vehicle`,
  stop1: `${run}_stop1`,
  stop2: `${run}_stop2`,
  stop3: `${run}_stop3`,
};
const actor = {
  orgId: ids.org,
  userId: `${run}_user`,
  email: "dispatcher@example.com",
  role: "dispatcher",
};

describe.skipIf(!databaseUrl)("Trip write services against PostgreSQL", () => {
  let pool: pg.Pool;
  let prisma: PrismaClient;

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: databaseUrl, max: 4 });
    prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${ids.org}, true)`;
      await tx.organization.create({ data: { id: ids.org, name: ids.org } });
      await tx.driver.create({ data: { id: ids.driver, orgId: ids.org, name: "Trip Driver" } });
      await tx.truck.create({ data: { id: ids.truck, orgId: ids.org, unitNumber: `${run}-T` } });
      await tx.trailer.create({
        data: {
          id: ids.trailer,
          orgId: ids.org,
          unitNumber: `${run}-R`,
          trailerType: "CarHauler",
          nominalVehicleCapacity: 7,
        },
      });
      await tx.order.create({
        data: {
          id: ids.order,
          orgId: ids.org,
          customerName: "Trip Broker",
          origin: "Detroit",
          destination: "Chicago",
        },
      });
      await tx.load.create({
        data: {
          id: ids.load,
          orgId: ids.org,
          orderId: ids.order,
          customerName: "Trip Broker",
          origin: "Detroit",
          destination: "Chicago",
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

  it("creates, replays, plans, reorders, assigns, and cancels one Trip atomically", async () => {
    const createInput = {
      requestId: `${run}_create`,
      name: "Detroit day run",
      driverId: ids.driver,
      truckId: ids.truck,
      trailerId: ids.trailer,
      plannedStartAt: "2026-08-22T12:00:00.000Z",
      plannedEndAt: "2026-08-22T22:00:00.000Z",
      startAnchor: { name: "Detroit yard" },
    };
    const created = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${ids.org}, true)`;
      return createTrip(tx, actor, createInput);
    }, { timeout: 15_000 });
    expect(created).toMatchObject({ ok: true, receipt: { effect: "created", version: 0 } });
    if (!created.ok) throw new Error("Trip creation unexpectedly failed");
    const tripId = created.receipt.tripId;
    const replay = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${ids.org}, true)`;
      return createTrip(tx, actor, createInput);
    }, { timeout: 15_000 });
    expect(replay).toEqual(created);

    const added = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${ids.org}, true)`;
      return addLoadToTrip(tx, actor, tripId, {
        requestId: `${run}_add`,
        expectedVersion: 0,
        loadId: ids.load,
      });
    }, { timeout: 15_000 });
    expect(added).toMatchObject({ ok: true, receipt: { effect: "load_added", version: 1 } });
    if (!added.ok || !added.receipt.subjectId) throw new Error("Trip membership was not created");

    const generatedStops = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${ids.org}, true)`;
      const stops = await tx.tripStop.findMany({
        where: { orgId: ids.org, tripId },
        orderBy: { sequence: "asc" },
        select: { id: true, purpose: true },
      });
      expect(stops.map(({ purpose }) => purpose)).toEqual(["Pickup", "Delivery"]);
      await tx.tripStop.create({
        data: {
          id: ids.stop2,
          orgId: ids.org,
          tripId,
          sequence: 3,
          name: "Waypoint",
        },
      });
      return { pickup: stops[0]!.id, delivery: stops[1]!.id };
    });

    const invalidReorder = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${ids.org}, true)`;
      return reorderTripStops(tx, actor, tripId, {
        requestId: `${run}_invalid_reorder`,
        expectedVersion: 1,
        stopIds: [generatedStops.delivery, generatedStops.pickup, ids.stop2],
      });
    });
    expect(invalidReorder).toMatchObject({ ok: false, code: "invalid_movement_order" });

    const reordered = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${ids.org}, true)`;
      return reorderTripStops(tx, actor, tripId, {
        requestId: `${run}_reorder`,
        expectedVersion: 1,
        stopIds: [ids.stop2, generatedStops.pickup, generatedStops.delivery],
      });
    });
    expect(reordered).toMatchObject({ ok: true, receipt: { version: 2, effect: "stops_reordered" } });

    const assigned = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${ids.org}, true)`;
      return assignTripResources(tx, actor, tripId, {
        requestId: `${run}_assign`,
        expectedVersion: 2,
        driverId: ids.driver,
        truckId: ids.truck,
        trailerId: ids.trailer,
      });
    });
    expect(assigned).toMatchObject({ ok: true, receipt: { version: 3, effect: "resources_assigned" } });

    const settlementId = `${run}_settlement`;
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${ids.org}, true)`;
      await tx.settlement.create({
        data: {
          id: settlementId,
          orgId: ids.org,
          driverId: ids.driver,
          periodStart: new Date("2026-08-17T00:00:00.000Z"),
          periodEnd: new Date("2026-08-23T23:59:59.000Z"),
          status: "Draft",
        },
      });
      await tx.settlementLine.create({
        data: {
          orgId: ids.org,
          settlementId,
          kind: "load",
          loadId: ids.load,
          label: "Trip load pay",
          amountCents: 100,
        },
      });
    });
    const blockedCancel = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${ids.org}, true)`;
      return cancelPlanningTrip(tx, actor, tripId, {
        requestId: `${run}_blocked_cancel`,
        expectedVersion: 3,
        reason: "Must remain while payroll exists",
      });
    });
    expect(blockedCancel).toMatchObject({ ok: false, code: "load_settled" });
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${ids.org}, true)`;
      await tx.settlement.delete({ where: { id: settlementId } });
    });

    const cancelled = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${ids.org}, true)`;
      return cancelPlanningTrip(tx, actor, tripId, {
        requestId: `${run}_cancel`,
        expectedVersion: 3,
        reason: "Test cancellation",
      });
    });
    expect(cancelled).toMatchObject({ ok: true, receipt: { version: 4, status: "Cancelled" } });

    const final = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${ids.org}, true)`;
      return {
        trip: await tx.trip.findUnique({ where: { orgId_id: { orgId: ids.org, id: tripId } } }),
        activeMemberships: await tx.tripLoad.count({ where: { orgId: ids.org, tripId, removedAt: null } }),
        activeMovements: await tx.vehicleMovement.count({ where: { orgId: ids.org, tripId, removedAt: null } }),
        stops: await tx.tripStop.findMany({
          where: { orgId: ids.org, tripId },
          select: { id: true },
          orderBy: { sequence: "asc" },
        }),
        commands: await tx.tripCommand.count({ where: { orgId: ids.org, tripId } }),
        audits: await tx.auditLog.count({
          where: { orgId: ids.org, entityType: "Trip", entityId: tripId },
        }),
      };
    });
    expect(final.trip).toMatchObject({
      status: "Cancelled",
      version: 4,
      cancellationReason: "Test cancellation",
      cancelledAt: expect.any(Date),
    });
    expect(final.activeMemberships).toBe(0);
    expect(final.activeMovements).toBe(0);
    expect(final.stops.map((stop) => stop.id)).toEqual([
      ids.stop2,
      generatedStops.pickup,
      generatedStops.delivery,
    ]);
    expect(final.commands).toBe(5);
    expect(final.audits).toBe(5);
  });
});
