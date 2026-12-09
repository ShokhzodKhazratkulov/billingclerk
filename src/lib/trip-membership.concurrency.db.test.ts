import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";

vi.mock("server-only", () => ({}));

import { addLoadToTrip, removeLoadFromTrip } from "@/lib/trips/membership";
import { readActiveTripOwner, takeLoadOwnerLock } from "@/lib/trips/ownership";
import { buildDriverDayTrip } from "@/lib/trips/builder";
import { previewTripScenario } from "@/lib/trips/scenario-server";

const databaseUrl = process.env.TEST_DATABASE_URL ?? (
  process.env.RUN_LIVE_DB_TESTS === "1" ? process.env.DATABASE_URL : undefined
);
const run = `trip_owner_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
const orgId = `${run}_org`;
const tripId = `${run}_trip`;
const loadId = `${run}_load`;
const driverId = `${run}_driver`;
const alternateDriverId = `${run}_alternate_driver`;
const orderId = `${run}_order`;
const vehicleId = `${run}_vehicle`;

describe.skipIf(!databaseUrl)("Trip membership/direct dispatch ownership concurrency", () => {
  let pool: pg.Pool;
  let prisma: PrismaClient;

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: databaseUrl, max: 4 });
    prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${orgId}, true)`;
      await tx.organization.create({ data: { id: orgId, name: orgId } });
      await tx.driver.create({ data: { id: driverId, orgId, name: "Concurrency Driver" } });
      await tx.driver.create({ data: { id: alternateDriverId, orgId, name: "Alternate Driver" } });
      await tx.trip.create({
        data: { id: tripId, orgId, tripNumber: `${run}-1`, status: "Planning" },
      });
      await tx.order.create({
        data: {
          id: orderId,
          orgId,
          origin: "Detroit",
          destination: "Chicago",
          customerName: "Concurrency Broker",
        },
      });
      await tx.load.create({
        data: {
          id: loadId,
          orgId,
          orderId,
          origin: "Detroit",
          destination: "Chicago",
          customerName: "Concurrency Broker",
          pickupDate: new Date("2026-08-26T00:00:00.000Z"),
        },
      });
      await tx.vehicle.create({
        data: {
          id: vehicleId,
          orgId,
          orderId,
          assignedLoadId: loadId,
          position: 1,
          source: "manual",
        },
      });
    });
  });

  afterAll(async () => {
    if (!prisma) return;
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${orgId}, true)`;
      await tx.organization.delete({ where: { id: orgId } });
    }).catch(() => {});
    await prisma.$disconnect();
    await pool.end();
  });

  it("refuses the second writer instead of committing two execution owners", async () => {
    let releaseDirect: (() => void) | undefined;
    let directLocked: (() => void) | undefined;
    const holdDirect = new Promise<void>((resolve) => { releaseDirect = resolve; });
    const hasDirectLock = new Promise<void>((resolve) => { directLocked = resolve; });

    const directWrite = prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${orgId}, true)`;
      await takeLoadOwnerLock(tx, orgId, loadId);
      directLocked?.();
      await holdDirect;
      const owner = await readActiveTripOwner(tx, orgId, loadId);
      if (owner) return { ok: false as const, status: 409 };
      await tx.load.update({ where: { id: loadId }, data: { driverId } });
      return { ok: true as const, status: 200 };
    }, { timeout: 15_000 });

    await hasDirectLock;
    const membershipWrite = prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${orgId}, true)`;
      return addLoadToTrip(
        tx,
        { orgId, userId: `${run}_user`, email: "test@example.com", role: "dispatcher" },
        tripId,
        { requestId: `${run}_request`, expectedVersion: 0, loadId }
      );
    }, { timeout: 15_000 });
    releaseDirect?.();

    await expect(directWrite).resolves.toEqual({ ok: true, status: 200 });
    await expect(membershipWrite).resolves.toMatchObject({
      ok: false,
      code: "load_directly_dispatched",
    });
    const { load, membershipCount, tripCount } = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${orgId}, true)`;
      return {
        load: await tx.load.findUnique({ where: { id: loadId }, select: { driverId: true } }),
        membershipCount: await tx.tripLoad.count({ where: { orgId, loadId, removedAt: null } }),
        tripCount: await tx.trip.count({ where: { orgId } }),
      };
    });
    expect(load?.driverId).toBe(driverId);
    expect(membershipCount).toBe(0);
    expect(tripCount).toBe(1);
  });

  it("replays one membership exactly, blocks direct dispatch, then releases by tombstone", async () => {
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${orgId}, true)`;
      await tx.load.update({ where: { id: loadId }, data: { driverId: null } });
    });
    const actor = {
      orgId,
      userId: `${run}_user`,
      email: "test@example.com",
      role: "dispatcher",
    };
    const addInput = {
      requestId: `${run}_add_request`,
      expectedVersion: 0,
      loadId,
    };
    const first = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${orgId}, true)`;
      return addLoadToTrip(tx, actor, tripId, addInput);
    }, { timeout: 15_000 });
    const replay = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${orgId}, true)`;
      return addLoadToTrip(tx, actor, tripId, addInput);
    }, { timeout: 15_000 });
    expect(first.ok).toBe(true);
    expect(replay).toEqual(first);

    const directAttempt = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${orgId}, true)`;
      await takeLoadOwnerLock(tx, orgId, loadId);
      const owner = await readActiveTripOwner(tx, orgId, loadId);
      if (owner) return { ok: false as const, status: 409, tripId: owner.tripId };
      await tx.load.update({ where: { id: loadId }, data: { driverId } });
      return { ok: true as const, status: 200 };
    });
    expect(directAttempt).toEqual({ ok: false, status: 409, tripId });

    const removed = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${orgId}, true)`;
      return removeLoadFromTrip(tx, actor, tripId, {
        requestId: `${run}_remove_request`,
        expectedVersion: 1,
        loadId,
        reason: "Return to direct dispatch",
      });
    }, { timeout: 15_000 });
    expect(removed).toMatchObject({ ok: true, receipt: { version: 2, effect: "load_removed" } });

    const final = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${orgId}, true)`;
      return {
        activeMemberships: await tx.tripLoad.count({ where: { orgId, loadId, removedAt: null } }),
        activeMovements: await tx.vehicleMovement.count({ where: { orgId, loadId, removedAt: null } }),
        plannedStops: await tx.tripStop.count({ where: { orgId, tripId, status: "Planned" } }),
        history: await tx.tripLoad.findMany({
          where: { orgId, loadId },
          select: { removedAt: true, removedByUserId: true, removalReason: true },
        }),
        commands: await tx.tripCommand.count({ where: { orgId, tripId } }),
      };
    });
    expect(final.activeMemberships).toBe(0);
    expect(final.activeMovements).toBe(0);
    expect(final.plannedStops).toBe(0);
    expect(final.history).toEqual([
      expect.objectContaining({
        removedAt: expect.any(Date),
        removedByUserId: actor.userId,
        removalReason: "Return to direct dispatch",
      }),
    ]);
    expect(final.commands).toBe(2);
  });

  it("serializes two driver-day builders competing for the same unassigned load", async () => {
    const actor = {
      orgId,
      userId: `${run}_builder_user`,
      email: "builder@example.com",
      role: "dispatcher",
    };
    const previewFor = (selectedDriverId: string) => prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${orgId}, true)`;
      return previewTripScenario(tx, orgId, {
        driverId: selectedDriverId,
        pickupDate: "2026-08-26",
        truckId: null,
        trailerId: null,
        loadIds: [loadId],
        candidates: [],
      }, { userId: actor.userId });
    }, { isolationLevel: "RepeatableRead" });
    const [firstPreview, secondPreview] = await Promise.all([
      previewFor(driverId),
      previewFor(alternateDriverId),
    ]);

    const buildFor = (
      selectedDriverId: string,
      bookedCommitFingerprint: string,
      requestId: string
    ) => prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${orgId}, true)`;
      return buildDriverDayTrip(tx, actor, {
        requestId,
        bookedCommitFingerprint,
        driverId: selectedDriverId,
        pickupDate: "2026-08-26",
        truckId: null,
        trailerId: null,
        loadIds: [loadId],
        candidateSelections: [],
      });
    }, { timeout: 30_000 });
    const outcomes = await Promise.all([
      buildFor(driverId, firstPreview.bookedCommitFingerprint, `${run}_builder_first`),
      buildFor(alternateDriverId, secondPreview.bookedCommitFingerprint, `${run}_builder_second`),
    ]);

    expect(outcomes.filter(({ ok }) => ok)).toHaveLength(1);
    expect(outcomes.filter(({ ok }) => !ok)).toEqual([
      expect.objectContaining({ ok: false, code: "load_in_another_trip" }),
    ]);
    const final = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${orgId}, true)`;
      return {
        activeMemberships: await tx.tripLoad.count({ where: { orgId, loadId, removedAt: null } }),
        createdTrips: await tx.trip.count({ where: { orgId, id: { not: tripId } } }),
        load: await tx.load.findFirstOrThrow({
          where: { orgId, id: loadId },
          select: { driverId: true, truckId: true, trailerId: true },
        }),
      };
    });
    expect(final).toEqual({
      activeMemberships: 1,
      createdTrips: 1,
      load: { driverId: null, truckId: null, trailerId: null },
    });
  });
});
