import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";

vi.mock("server-only", () => ({}));

import { buildDriverDayTrip } from "@/lib/trips/builder";
import { readTripBuilderCandidates } from "@/lib/trips/builder-read";
import { createTrip } from "@/lib/trips/create";
import { readTripDetail } from "@/lib/trips/read";
import { reorderTripStops } from "@/lib/trips/reorder";
import { mintTripLocationReceipt } from "@/lib/trips/location-receipt";
import { previewTripScenario } from "@/lib/trips/scenario-server";
import { mutateTripPlanningCandidate } from "@/lib/trips/planning-candidate-server";

const databaseUrl = process.env.TEST_DATABASE_URL ?? (
  process.env.RUN_LIVE_DB_TESTS === "1" ? process.env.DATABASE_URL : undefined
);
const originalSigningSecret = process.env.BETTER_AUTH_SECRET;
const run = `trip_builder_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
const orgId = `${run}_org`;
const driverId = `${run}_driver`;
const truckId = `${run}_truck`;
const trailerId = `${run}_trailer`;
const actor = {
  orgId,
  userId: `${run}_user`,
  email: "dispatcher@example.com",
  role: "dispatcher",
};
const routes = [
  ["10542609807", "Johnsontown, PA", "Cranberry Twp, PA", null, null],
  ["10543261446", "Johnsontown, PA", "Cranberry Twp, PA", null, null],
  ["10543270455", "Pittsburgh, PA", "Cranberry Twp, PA", null, null],
  ["10543272549", "Heidelberg, PA", "Cranberry Twp, PA", null, null],
  ["112796", "Cranberry TWP PA", "Ephrata PA", "16066, Cranberry Township Cranberry Township, PA", "17522, Ephrata East Cocalico Township, PA"],
  ["112796-2", "Cranberry Twp, PA", "Ephrata, PA", null, null],
  ["16123081", "Fairview, PA", "White Oak, PA", null, null],
  ["16190695", "Fairview, PA", "Wexford, PA", null, null],
] as const;

describe.skipIf(!databaseUrl)("Trip builder over the measured 8-load run shape", () => {
  let pool: pg.Pool;
  let prisma: PrismaClient;
  const loadIds = routes.map((_, index) => `${run}_load_${index + 1}`);

  beforeAll(async () => {
    process.env.BETTER_AUTH_SECRET ??= "trip-builder-db-test-signing-secret";
    pool = new pg.Pool({ connectionString: databaseUrl, max: 4 });
    prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${orgId}, true)`;
      await tx.organization.create({ data: { id: orgId, name: orgId } });
      await tx.truck.create({ data: { id: truckId, orgId, unitNumber: `${run}-T` } });
      await tx.trailer.create({
        data: {
          id: trailerId,
          orgId,
          unitNumber: `${run}-R`,
          trailerType: "CarHauler",
          nominalVehicleCapacity: 9,
        },
      });
      await tx.driver.create({
        data: {
          id: driverId,
          orgId,
          name: "Reference Driver",
          truckId,
          trailerId,
        },
      });
      for (const [index, route] of routes.entries()) {
        const [loadNumber, origin, destination, originAddress, destinationAddress] = route;
        const orderId = `${run}_order_${index + 1}`;
        const loadId = loadIds[index];
        await tx.order.create({
          data: { id: orderId, orgId, customerName: `Broker ${index % 3}`, origin, destination },
        });
        await tx.load.create({
          data: {
            id: loadId,
            orgId,
            orderId,
            loadNumber,
            customerName: `Broker ${index % 3}`,
            origin,
            originAddress,
            destination,
            destinationAddress,
            pickupDate: new Date("2026-02-13T00:00:00.000Z"),
            driverId: index === routes.length - 1 ? null : driverId,
            driverAssigned: index === routes.length - 1 ? null : "Reference Driver",
            truckId: index === routes.length - 1 ? null : truckId,
            trailerId: index === routes.length - 1 ? null : trailerId,
          },
        });
        await tx.vehicle.create({
          data: {
            id: `${run}_vehicle_${index + 1}`,
            orgId,
            orderId,
            assignedLoadId: loadId,
            position: 1,
            source: "manual",
          },
        });
      }
    }, { timeout: 30_000 });
  });

  afterAll(async () => {
    if (!prisma) return;
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${orgId}, true)`;
      await tx.organization.delete({ where: { id: orgId } });
      await tx.appConfig.deleteMany({ where: { key: `trip_seq:${orgId}` } });
    }).catch(() => {});
    await prisma.$disconnect();
    await pool.end();
    if (originalSigningSecret == null) delete process.env.BETTER_AUTH_SECRET;
    else process.env.BETTER_AUTH_SECRET = originalSigningSecret;
  });

  afterEach(async () => {
    if (!prisma) return;
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${orgId}, true)`;
      await tx.trailer.updateMany({
        where: { id: trailerId, orgId },
        data: { nominalVehicleCapacity: 9 },
      });
    });
  });

  it("refuses a reviewed over-capacity scenario at the write boundary", async () => {
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${orgId}, true)`;
      await tx.trailer.updateMany({
        where: { id: trailerId, orgId },
        data: { nominalVehicleCapacity: 6 },
      });
    });
    const scenario = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${orgId}, true)`;
      return previewTripScenario(tx, orgId, {
        driverId,
        pickupDate: "2026-02-13",
        loadIds,
        truckId,
        trailerId,
        candidates: [],
      }, { userId: actor.userId });
    }, { isolationLevel: "RepeatableRead" });
    expect(scenario.plan.capacity.capacityStatus).toBe("exceeded");

    const refused = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${orgId}, true)`;
      return buildDriverDayTrip(tx, actor, {
        requestId: `${run}_over_capacity`,
        bookedCommitFingerprint: scenario.bookedCommitFingerprint,
        driverId,
        pickupDate: "2026-02-13",
        loadIds,
        candidateSelections: [],
        truckId,
        trailerId,
      });
    }, { timeout: 30_000 });
    expect(refused).toMatchObject({ ok: false, code: "invalid_movement_order" });
    const count = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${orgId}, true)`;
      return tx.trip.count({ where: { orgId } });
    });
    expect(count).toBe(0);

  });

  it("refuses a booked source that drifted after review", async () => {
    const reviewed = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${orgId}, true)`;
      return previewTripScenario(tx, orgId, {
        driverId,
        pickupDate: "2026-02-13",
        loadIds: [loadIds[0]!],
        truckId,
        trailerId,
        candidates: [],
      }, { userId: actor.userId });
    }, { isolationLevel: "RepeatableRead" });
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${orgId}, true)`;
      await tx.load.updateMany({
        where: { orgId, id: loadIds[0]! },
        data: { origin: "Booked source changed after review" },
      });
    });
    const refused = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${orgId}, true)`;
      return buildDriverDayTrip(tx, actor, {
        requestId: `${run}_booked_drift`,
        bookedCommitFingerprint: reviewed.bookedCommitFingerprint,
        driverId,
        pickupDate: "2026-02-13",
        loadIds: [loadIds[0]!],
        candidateSelections: [],
        truckId,
        trailerId,
      });
    });
    expect(refused).toMatchObject({ ok: false, code: "driver_day_changed" });
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${orgId}, true)`;
      await tx.load.updateMany({
        where: { orgId, id: loadIds[0]! },
        data: { origin: routes[0][1] },
      });
    });
  });

  it("builds an explicit 7-load subset while unrelated eligible freight remains, then survives a real permutation", async () => {
    const proposal = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${orgId}, true)`;
      return readTripBuilderCandidates(tx, orgId, {
        driverId,
        pickupDate: "2026-02-13",
        truckId,
        trailerId,
      });
    });
    expect(proposal).not.toBeNull();
    expect(proposal?.eligibleLoadIds).toHaveLength(8);
    expect(proposal?.preview.stops).toHaveLength(11);
    expect(proposal?.preview.capacity.finalOnboard).toBe(0);
    expect(proposal?.resourceConflicts).toEqual([]);
    const unassignedLoadId = loadIds.at(-1)!;
    expect(proposal?.loads.find(({ id }) => id === unassignedLoadId)).toMatchObject({
      assignmentState: "unassigned",
      eligibility: { eligible: true },
    });
    const unselectedLoadId = proposal!.eligibleLoadIds[6]!;
    const selectedLoadIds = [
      ...proposal!.eligibleLoadIds.slice(0, 6),
      unassignedLoadId,
    ];
    const candidateReceiptTime = new Date("2000-01-01T00:00:00.000Z");
    const candidateLocation = (input: {
      mapboxId: string;
      name: string;
      latitude: number;
      longitude: number;
    }) => {
      const location = {
        name: input.name,
        address: null,
        city: null,
        state: null,
        postalCode: null,
        locationType: "poi",
        latitude: input.latitude,
        longitude: input.longitude,
      };
      return {
        name: location.name,
        address: location.address,
        locationType: location.locationType,
        latitude: location.latitude,
        longitude: location.longitude,
        storage: "temporary" as const,
        receipt: mintTripLocationReceipt({
          orgId,
          userId: actor.userId,
          mapboxId: input.mapboxId,
          storage: "temporary",
          location,
          now: candidateReceiptTime,
        }),
      };
    };
    const scenario = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${orgId}, true)`;
      return previewTripScenario(tx, orgId, {
        driverId,
        pickupDate: "2026-02-13",
        loadIds: selectedLoadIds,
        truckId,
        trailerId,
        candidates: [{
          candidateId: "00000000-0000-4000-8000-000000000001",
          label: "Expired planning-only candidate",
          pickup: candidateLocation({
            mapboxId: "candidate-pickup",
            name: "Candidate pickup",
            latitude: 40,
            longitude: -80,
          }),
          delivery: candidateLocation({
            mapboxId: "candidate-delivery",
            name: "Candidate delivery",
            latitude: 41,
            longitude: -79,
          }),
          vehicleCount: 1,
          provisionalGrossCents: 50_000,
        }],
      }, { userId: actor.userId, now: candidateReceiptTime });
    }, { isolationLevel: "RepeatableRead" });
    expect(scenario.plan.candidateCount).toBe(1);

    const durableCandidateId = randomUUID();
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${orgId}, true)`;
      await tx.tripPlanningCandidate.create({
        data: {
          id: durableCandidateId,
          orgId,
          label: "Saved Pittsburgh backhaul",
          pickupMapboxId: "durable-pickup",
          pickupName: "Pittsburgh",
          pickupLatitude: 40.4406,
          pickupLongitude: -79.9959,
          deliveryMapboxId: "durable-delivery",
          deliveryName: "Erie",
          deliveryLatitude: 42.1292,
          deliveryLongitude: -80.0851,
          provisionalGrossCents: 62_500,
          capacityUnits: 1,
          createdByUserId: actor.userId,
          updatedByUserId: actor.userId,
        },
      });
    });

    const built = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${orgId}, true)`;
      return buildDriverDayTrip(tx, actor, {
        requestId: `${run}_build`,
        bookedCommitFingerprint: scenario.bookedCommitFingerprint,
        driverId,
        pickupDate: "2026-02-13",
        loadIds: selectedLoadIds,
        candidateSelections: [{ id: durableCandidateId, expectedVersion: 1 }],
        truckId,
        trailerId,
      });
    }, { timeout: 30_000 });
    expect(built).toMatchObject({ ok: true, receipt: { version: 0, effect: "created" } });
    if (!built.ok) throw new Error("Trip builder unexpectedly failed");

    const detail = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${orgId}, true)`;
      return readTripDetail(tx, orgId, built.receipt.tripId);
    }, { isolationLevel: "RepeatableRead" });
    expect(detail).not.toBeNull();
    expect(detail?.loadCount).toBe(7);
    expect(detail?.stopCount).toBe(10);
    expect(detail?.movements).toHaveLength(7);
    expect(detail?.capacity).toMatchObject({ peakOnboard: 7, finalOnboard: 0, capacityStatus: "within" });
    expect(detail?.readiness.ready).toBe(false);
    expect(detail?.readiness.blockers).toEqual(expect.arrayContaining([
      expect.objectContaining({
        code: "planning_candidates",
        entityIds: [durableCandidateId],
      }),
    ]));
    expect(detail?.readiness.checks.find(({ code }) => code === "pti")?.outcome).toBe("skipped");
    expect(await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${orgId}, true)`;
      return tx.tripPlanningCandidate.findFirst({
        where: { id: durableCandidateId, orgId },
        select: { tripId: true, version: true },
      });
    })).toEqual({ tripId: built.receipt.tripId, version: 2 });
    await expect(prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${orgId}, true)`;
      return mutateTripPlanningCandidate(tx, actor, durableCandidateId, {
        action: "dismiss",
        requestId: `${run}_dismiss_durable_candidate`,
        expectedVersion: 2,
      });
    })).resolves.toMatchObject({ ok: true, receipt: { status: "Dismissed", version: 3 } });
    expect((await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${orgId}, true)`;
      return readTripDetail(tx, orgId, built.receipt.tripId);
    }, { isolationLevel: "RepeatableRead" }))?.readiness.ready).toBe(true);
    const unselectedMembership = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${orgId}, true)`;
      return tx.tripLoad.findFirst({
        where: { orgId, loadId: unselectedLoadId, removedAt: null },
        select: { id: true },
      });
    });
    expect(unselectedMembership).toBeNull();

    const overlapping = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${orgId}, true)`;
      return createTrip(tx, actor, {
        requestId: `${run}_overlap`,
        driverId,
        truckId,
        trailerId,
        plannedStartAt: "2026-02-13T08:00:00.000Z",
        plannedEndAt: "2026-02-13T17:00:00.000Z",
      });
    });
    expect(overlapping).toMatchObject({ ok: false, code: "driver_unavailable" });

    const pickupIds = detail!.stops.filter(({ purpose }) => purpose === "Pickup").map(({ id }) => id);
    const deliveryIds = detail!.stops.filter(({ purpose }) => purpose === "Delivery").map(({ id }) => id);
    const requested = [...pickupIds].reverse().concat(deliveryIds);
    const reordered = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${orgId}, true)`;
      return reorderTripStops(tx, actor, built.receipt.tripId, {
        requestId: `${run}_reorder`,
        expectedVersion: 0,
        stopIds: requested,
      });
    }, { timeout: 30_000 });
    expect(reordered).toMatchObject({ ok: true, receipt: { version: 1, effect: "stops_reordered" } });

    const final = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${orgId}, true)`;
      return {
        memberships: await tx.tripLoad.count({ where: { orgId, tripId: built.receipt.tripId, removedAt: null } }),
        movements: await tx.vehicleMovement.count({ where: { orgId, tripId: built.receipt.tripId, removedAt: null } }),
        stops: await tx.tripStop.findMany({
          where: { orgId, tripId: built.receipt.tripId },
          orderBy: { sequence: "asc" },
          select: { id: true, sequence: true },
        }),
        directDriverCount: await tx.load.count({ where: { orgId, id: { in: loadIds }, driverId } }),
      };
    });
    expect(final.memberships).toBe(7);
    expect(final.movements).toBe(7);
    expect(final.stops.map(({ id }) => id)).toEqual(requested);
    expect(final.stops.map(({ sequence }) => sequence)).toEqual(
      Array.from({ length: 10 }, (_, index) => index + 1)
    );
    // Planning is an overlay: driver assignment for previously unassigned
    // booked freight remains deferred until release.
    expect(final.directDriverCount).toBe(7);
    expect(await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${orgId}, true)`;
      return tx.load.findFirstOrThrow({
        where: { id: unassignedLoadId, orgId },
        select: { driverId: true, truckId: true, trailerId: true },
      });
    })).toEqual({ driverId: null, truckId: null, trailerId: null });
  });
});
