import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient, type Prisma } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";

vi.mock("server-only", () => ({}));

import { beginTripCommand } from "@/lib/trips/command-store";
import { commitTripMembership } from "@/lib/trips/membership-write";
import { acceptTripOpportunity } from "@/lib/trips/opportunity-accept-server";
import { acceptTripOpportunityAlertTx } from "@/lib/trips/opportunity-watch-accept-server";
import { expireStaleTripOpportunityAlertsTx } from "@/lib/trips/opportunity-watch-alert-state";
import { prepareTripOpportunityEvaluation } from "@/lib/trips/opportunity-server";
import { readTripOpportunitySourceTx } from "@/lib/trips/opportunity-source-server";
import { takeLoadOwnerLock } from "@/lib/trips/ownership";
import { readTripRouteSourceTx } from "@/lib/trips/route-plan-server";
import { isTripWriteFailure, readPlanningTrip } from "@/lib/trips/write-core";

const databaseUrl = process.env.TEST_DATABASE_URL ?? (
  process.env.RUN_LIVE_DB_TESTS === "1" ? process.env.DATABASE_URL : undefined
);
const run = `trip_opportunity_accept_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
const ids = {
  org: `${run}_org`,
  driver: `${run}_driver`,
  truck: `${run}_truck`,
  trailer: `${run}_trailer`,
  alertDriver: `${run}_alert_driver`,
  alertTruck: `${run}_alert_truck`,
  alertTrailer: `${run}_alert_trailer`,
  trip: `${run}_trip`,
  rollbackTrip: `${run}_rollback_trip`,
  alertTrip: `${run}_alert_trip`,
  baselineOrder: `${run}_baseline_order`,
  baselineLoad: `${run}_baseline_load`,
  baselineVehicle: `${run}_baseline_vehicle`,
  baselineMembership: `${run}_baseline_membership`,
  baselinePickup: `${run}_baseline_pickup`,
  historyStop: `${run}_history`,
  baselineDelivery: `${run}_baseline_delivery`,
  rollbackStop1: `${run}_rollback_stop_1`,
  rollbackStop2: `${run}_rollback_stop_2`,
  alertMembership: `${run}_alert_membership`,
  alertPickup: `${run}_alert_pickup`,
  alertDelivery: `${run}_alert_delivery`,
  alertWatch: `${run}_alert_watch`,
  alert: `${run}_alert`,
  candidateA: `${run}_candidate_a`,
  candidateB: `${run}_candidate_b`,
  rollbackLoad: `${run}_rollback_load`,
  alertCandidate: `${run}_alert_candidate`,
};
const actor = {
  orgId: ids.org,
  userId: `${run}_user`,
  email: "dispatcher@example.test",
  role: "dispatcher",
};

describe.skipIf(!databaseUrl)("Trip opportunity acceptance against PostgreSQL", () => {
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

  async function createLoad(
    tx: Prisma.TransactionClient,
    key: string,
    input: {
      origin: string;
      destination: string;
      originLat: number;
      originLng: number;
      destLat: number;
      destLng: number;
    }
  ): Promise<{ orderId: string; loadId: string; vehicleId: string }> {
    const orderId = `${key}_order`;
    const loadId = `${key}_load`;
    const vehicleId = `${key}_vehicle`;
    await tx.order.create({
      data: {
        id: orderId,
        orgId: ids.org,
        customerName: "Opportunity Broker",
        origin: input.origin,
        destination: input.destination,
      },
    });
    await tx.load.create({
      data: {
        id: loadId,
        orgId: ids.org,
        orderId,
        loadNumber: `${key}-number`,
        customerName: "Opportunity Broker",
        origin: input.origin,
        destination: input.destination,
        originAddress: `${input.origin} address`,
        destinationAddress: `${input.destination} address`,
        originLat: input.originLat,
        originLng: input.originLng,
        destLat: input.destLat,
        destLng: input.destLng,
        pickupDate: new Date("2026-08-23T12:00:00.000Z"),
        promisedDeliveryDate: new Date("2026-08-24T12:00:00.000Z"),
        vehicleCount: 1,
      },
    });
    await tx.vehicle.create({
      data: {
        id: vehicleId,
        orgId: ids.org,
        orderId,
        assignedLoadId: loadId,
        position: 1,
        source: "manual",
      },
    });
    return { orderId, loadId, vehicleId };
  }

  async function seedTripState(tx: Prisma.TransactionClient): Promise<void> {
    await tx.tripLoad.createMany({ data: [
      { id: ids.baselineMembership, orgId: ids.org, tripId: ids.trip, loadId: `${run}_baseline_load`, addedByUserId: actor.userId },
      { id: ids.alertMembership, orgId: ids.org, tripId: ids.alertTrip, loadId: `${run}_alert_baseline_load`, addedByUserId: actor.userId },
    ] });
    await tx.tripStop.createMany({ data: [
      { id: ids.baselinePickup, orgId: ids.org, tripId: ids.trip, sequence: 1, purpose: "Pickup", name: "Detroit baseline pickup", latitude: 42.3314, longitude: -83.0458 },
      { id: ids.historyStop, orgId: ids.org, tripId: ids.trip, sequence: 2, purpose: "Waypoint", name: "Retained cancelled stop", status: "Cancelled", latitude: 42.1, longitude: -84 },
      { id: ids.baselineDelivery, orgId: ids.org, tripId: ids.trip, sequence: 3, purpose: "Delivery", name: "Chicago baseline delivery", latitude: 41.8781, longitude: -87.6298 },
      { id: ids.rollbackStop1, orgId: ids.org, tripId: ids.rollbackTrip, sequence: 1, name: "Rollback one", latitude: 40, longitude: -75 },
      { id: ids.rollbackStop2, orgId: ids.org, tripId: ids.rollbackTrip, sequence: 2, name: "Rollback two", latitude: 41, longitude: -74 },
      { id: ids.alertPickup, orgId: ids.org, tripId: ids.alertTrip, sequence: 1, purpose: "Pickup", name: "Detroit alert baseline pickup", latitude: 42.3314, longitude: -83.0458 },
      { id: ids.alertDelivery, orgId: ids.org, tripId: ids.alertTrip, sequence: 2, purpose: "Delivery", name: "Chicago alert baseline delivery", latitude: 41.8781, longitude: -87.6298 },
    ] });
    await tx.vehicleMovement.createMany({ data: [
      { id: `${run}_baseline_movement`, orgId: ids.org, tripId: ids.trip, tripLoadId: ids.baselineMembership, loadId: `${run}_baseline_load`, vehicleId: `${run}_baseline_vehicle`, pickupStopId: ids.baselinePickup, deliveryStopId: ids.baselineDelivery, capacityUnits: 1 },
      { id: `${run}_alert_baseline_movement`, orgId: ids.org, tripId: ids.alertTrip, tripLoadId: ids.alertMembership, loadId: `${run}_alert_baseline_load`, vehicleId: `${run}_alert_baseline_vehicle`, pickupStopId: ids.alertPickup, deliveryStopId: ids.alertDelivery, capacityUnits: 1 },
    ] });
  }

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: databaseUrl, max: 6 });
    prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
    await inOrg(async (tx) => {
      await tx.organization.create({ data: { id: ids.org, name: ids.org } });
      await tx.driver.create({ data: { id: ids.driver, orgId: ids.org, name: "Opportunity Driver" } });
      await tx.truck.create({ data: { id: ids.truck, orgId: ids.org, unitNumber: `${run}-truck` } });
      await tx.trailer.create({
        data: {
          id: ids.trailer,
          orgId: ids.org,
          unitNumber: `${run}-trailer`,
          trailerType: "CarHauler",
          nominalVehicleCapacity: 4,
        },
      });
      await tx.driver.create({ data: { id: ids.alertDriver, orgId: ids.org, name: "Alert Driver" } });
      await tx.truck.create({ data: { id: ids.alertTruck, orgId: ids.org, unitNumber: `${run}-alert-truck` } });
      await tx.trailer.create({ data: { id: ids.alertTrailer, orgId: ids.org, unitNumber: `${run}-alert-trailer`, trailerType: "CarHauler", nominalVehicleCapacity: 4 } });
      await tx.trip.create({
        data: {
          id: ids.trip,
          orgId: ids.org,
          tripNumber: `${run}-1`,
          status: "Planning",
          driverId: ids.driver,
          truckId: ids.truck,
          trailerId: ids.trailer,
          plannedStartAt: new Date("2026-08-23T08:00:00.000Z"),
          plannedEndAt: new Date("2026-08-24T22:00:00.000Z"),
        },
      });
      await tx.trip.create({
        data: {
          id: ids.alertTrip,
          orgId: ids.org,
          tripNumber: `${run}-3`,
          status: "Planning",
          driverId: ids.alertDriver,
          truckId: ids.alertTruck,
          trailerId: ids.alertTrailer,
          plannedStartAt: new Date("2026-08-23T08:00:00.000Z"),
          plannedEndAt: new Date("2026-08-24T22:00:00.000Z"),
        },
      });
      await tx.trip.create({
        data: {
          id: ids.rollbackTrip,
          orgId: ids.org,
          tripNumber: `${run}-2`,
          status: "Planning",
        },
      });
      await createLoad(tx, `${run}_baseline`, {
        origin: "Detroit baseline pickup",
        destination: "Chicago baseline delivery",
        originLat: 42.3314,
        originLng: -83.0458,
        destLat: 41.8781,
        destLng: -87.6298,
      });
      await createLoad(tx, ids.candidateA, {
        origin: "Toledo candidate A pickup",
        destination: "Gary candidate A delivery",
        originLat: 41.6528,
        originLng: -83.5379,
        destLat: 41.5934,
        destLng: -87.3464,
      });
      await createLoad(tx, ids.candidateB, {
        origin: "Ann Arbor candidate B pickup",
        destination: "South Bend candidate B delivery",
        originLat: 42.2808,
        originLng: -83.743,
        destLat: 41.6764,
        destLng: -86.252,
      });
      await createLoad(tx, ids.rollbackLoad, {
        origin: "Rollback pickup",
        destination: "Rollback delivery",
        originLat: 40.1,
        originLng: -74.9,
        destLat: 40.9,
        destLng: -74.1,
      });
      await createLoad(tx, `${run}_alert_baseline`, {
        origin: "Detroit alert baseline pickup",
        destination: "Chicago alert baseline delivery",
        originLat: 42.3314,
        originLng: -83.0458,
        destLat: 41.8781,
        destLng: -87.6298,
      });
      await createLoad(tx, ids.alertCandidate, {
        origin: "Toledo alert candidate pickup",
        destination: "Gary alert candidate delivery",
        originLat: 41.6528,
        originLng: -83.5379,
        destLat: 41.5934,
        destLng: -87.3464,
      });
      await seedTripState(tx);
    });
  });

  beforeEach(async () => {
    await inOrg(async (tx) => {
      await tx.tripOpportunityAlert.deleteMany({ where: { orgId: ids.org } });
      await tx.tripOpportunityWatch.deleteMany({ where: { orgId: ids.org } });
      await tx.vehicleMovement.deleteMany({ where: { orgId: ids.org } });
      await tx.tripLoad.deleteMany({ where: { orgId: ids.org } });
      await tx.tripStop.deleteMany({ where: { orgId: ids.org } });
      await tx.tripCommand.deleteMany({ where: { orgId: ids.org } });
      await tx.auditLog.deleteMany({ where: { orgId: ids.org } });
      await tx.trip.updateMany({ where: { orgId: ids.org }, data: { status: "Planning", version: 0 } });
      await tx.orgConfig.upsert({
        where: { orgId_key: { orgId: ids.org, key: "trips.enabled" } },
        create: { orgId: ids.org, key: "trips.enabled", value: "true", isSecret: false },
        update: { value: "true", isSecret: false },
      });
      await seedTripState(tx);
    });
  });

  afterAll(async () => {
    if (!prisma) return;
    await inOrg(async (tx) => {
      await tx.organization.delete({ where: { id: ids.org } });
    }).catch(() => {});
    await prisma.$disconnect();
    await pool.end();
  });

  async function reviewed(loadId: string, version: number) {
    return inOrg(async (tx) => {
      const source = await readTripOpportunitySourceTx(tx, ids.org, ids.trip, version);
      if (!source) throw new Error("Opportunity source missing");
      const evaluation = prepareTripOpportunityEvaluation(source);
      if ("status" in evaluation) throw new Error("Opportunity source unexpectedly unavailable");
      const prepared = evaluation.shortlisted.find(({ load }) => load.loadId === loadId);
      if (!prepared) throw new Error(`Load ${loadId} was not shortlisted`);
      return { source, prepared };
    });
  }

  async function seedAlert(): Promise<void> {
    const loadId = `${ids.alertCandidate}_load`;
    await inOrg(async (tx) => {
      const source = await readTripOpportunitySourceTx(tx, ids.org, ids.alertTrip, 0);
      if (!source) throw new Error("Alert opportunity source missing");
      const evaluation = prepareTripOpportunityEvaluation(source);
      if ("status" in evaluation) throw new Error("Alert opportunity source unavailable");
      if (!evaluation.shortlisted.some(({ load }) => load.loadId === loadId)) {
        throw new Error("Alert candidate was not shortlisted");
      }
      await tx.tripOpportunityWatch.create({ data: {
        id: ids.alertWatch,
        orgId: ids.org,
        tripId: ids.alertTrip,
        createdByUserId: actor.userId,
        updatedByUserId: actor.userId,
      } });
      await tx.tripOpportunityAlert.create({ data: {
        id: ids.alert,
        orgId: ids.org,
        watchId: ids.alertWatch,
        tripId: ids.alertTrip,
        loadId,
        watchVersion: 1,
        tripVersion: 0,
        alertFingerprint: "c".repeat(64),
        sourceFingerprint: source.sourceFingerprint,
        rank: 1,
        pickupInsertIndex: 1,
        deliveryInsertIndex: 2,
        incrementalDistanceMeters: 10_000,
        incrementalDurationSeconds: 600,
        confirmedGrossCents: 80_000,
        grossPerIncrementalMileCents: 1_000,
        expiresAt: new Date(Date.now() + 86_400_000),
      } });
    });
  }

  it("rolls back the real Trip write when a concurrent alert transition wins the final CAS", async () => {
    await seedAlert();
    let releaseBlocker = () => {};
    let markLocked = () => {};
    const locked = new Promise<void>((resolve) => { markLocked = resolve; });
    const release = new Promise<void>((resolve) => { releaseBlocker = resolve; });
    const blocker = prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${ids.org}, true)`;
      await tx.$queryRaw`SELECT "id" FROM "TripOpportunityAlert" WHERE "orgId" = ${ids.org} AND "id" = ${ids.alert} FOR UPDATE`;
      markLocked();
      await release;
      await tx.tripOpportunityAlert.updateMany({
        where: { id: ids.alert, orgId: ids.org, version: 1, status: "New" },
        data: { status: "Viewed", viewedAt: new Date(), statusChangedByUserId: actor.userId, version: { increment: 1 } },
      });
    }, { timeout: 30_000, maxWait: 15_000 });
    await locked;

    let acceptingPid = 0;
    const acceptance = prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${ids.org}, true)`;
      const [pid] = await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid()::int AS pid`;
      acceptingPid = pid.pid;
      return acceptTripOpportunityAlertTx(tx, actor, ids.alert, {
        requestId: `${run}_alert_accept_rollback`,
        expectedVersion: 1,
      });
    }, { timeout: 30_000, maxWait: 15_000 });

    let waiting = false;
    for (let attempt = 0; attempt < 200; attempt += 1) {
      if (acceptingPid !== 0) {
        const state = await pool.query<{ wait_event_type: string | null }>(
          "SELECT wait_event_type FROM pg_stat_activity WHERE pid = $1",
          [acceptingPid]
        );
        if (state.rows[0]?.wait_event_type === "Lock") {
          waiting = true;
          break;
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(waiting).toBe(true);
    releaseBlocker();
    await blocker;
    await expect(acceptance).rejects.toMatchObject({ code: "alert_stale" });

    const after = await inOrg(async (tx) => ({
      trip: await tx.trip.findFirst({ where: { id: ids.alertTrip, orgId: ids.org }, select: { version: true } }),
      membership: await tx.tripLoad.count({ where: { orgId: ids.org, tripId: ids.alertTrip, loadId: `${ids.alertCandidate}_load`, removedAt: null } }),
      command: await tx.tripCommand.count({ where: { orgId: ids.org, requestId: `${run}_alert_accept_rollback` } }),
      alert: await tx.tripOpportunityAlert.findFirst({ where: { id: ids.alert, orgId: ids.org }, select: { status: true, version: true } }),
    }));
    expect(after).toEqual({
      trip: { version: 0 },
      membership: 0,
      command: 0,
      alert: { status: "Viewed", version: 2 },
    });
    await inOrg((tx) => tx.tripOpportunityAlert.update({
      where: { id: ids.alert },
      data: { status: "New", version: 1, viewedAt: null, statusChangedByUserId: null },
    }));
  });

  it("replays a committed combined alert receipt after a lost ACK", async () => {
    await seedAlert();
    const input = { requestId: `${run}_alert_accept`, expectedVersion: 1 };
    const first = await inOrg((tx) =>
      acceptTripOpportunityAlertTx(tx, actor, ids.alert, input)
    );
    const replay = await inOrg((tx) =>
      acceptTripOpportunityAlertTx(tx, actor, ids.alert, input)
    );
    expect(first).toMatchObject({
      ok: true,
      receipt: { trip: { effect: "load_added", version: 1 }, alert: { status: "Accepted", version: 2 } },
    });
    expect(replay).toEqual(first);
    const collision = await inOrg((tx) => acceptTripOpportunityAlertTx(
      tx,
      actor,
      ids.alert,
      { requestId: `${run}_different_alert_accept`, expectedVersion: 1 }
    ));
    expect(collision).toMatchObject({ ok: false, code: "stale_version" });
  });

  it("expires a changed source snapshot and releases its active watch-load slot", async () => {
    await seedAlert();
    const statuses = await inOrg(async (tx) => {
      const original = await tx.tripOpportunityAlert.findFirstOrThrow({
        where: { id: ids.alert, orgId: ids.org },
      });
      await expect(expireStaleTripOpportunityAlertsTx(tx, {
        orgId: ids.org,
        watchId: ids.alertWatch,
        now: new Date(),
        current: { watchVersion: 1, tripVersion: 0, sourceFingerprint: "b".repeat(64) },
      })).resolves.toBe(1);
      await tx.tripOpportunityAlert.create({ data: {
        ...original,
        id: `${ids.alert}_replacement`,
        alertFingerprint: "d".repeat(64),
        sourceFingerprint: "b".repeat(64),
      } });
      return tx.tripOpportunityAlert.findMany({
        where: { orgId: ids.org, watchId: ids.alertWatch },
        orderBy: { id: "asc" },
        select: { status: true },
      });
    });
    expect(statuses).toEqual([{ status: "Expired" }, { status: "New" }]);
  });

  it("commits the reviewed insertion, route projection, replay, collision, and one receipt atomically", async () => {
    const candidateLoadId = `${ids.candidateA}_load`;
    const { source, prepared } = await reviewed(candidateLoadId, 0);
    const input = {
      requestId: `${run}_accept_a`,
      expectedVersion: 0,
      sourceFingerprint: source.sourceFingerprint,
      loadId: candidateLoadId,
    };
    const first = await inOrg((tx) => acceptTripOpportunity(tx, actor, ids.trip, input));
    expect(first).toMatchObject({ ok: true, receipt: { version: 1, effect: "load_added" } });
    const replay = await inOrg((tx) => acceptTripOpportunity(tx, actor, ids.trip, input));
    expect(replay).toEqual(first);
    const collision = await inOrg((tx) => acceptTripOpportunity(tx, actor, ids.trip, {
      ...input,
      loadId: `${ids.candidateB}_load`,
    }));
    expect(collision).toMatchObject({ ok: false, code: "idempotency_collision" });

    const snapshot = await inOrg(async (tx) => ({
      stops: await tx.tripStop.findMany({
        where: { orgId: ids.org, tripId: ids.trip },
        orderBy: { sequence: "asc" },
        select: { id: true, name: true, status: true, sequence: true },
      }),
      memberships: await tx.tripLoad.count({ where: { orgId: ids.org, tripId: ids.trip, loadId: candidateLoadId, removedAt: null } }),
      movements: await tx.vehicleMovement.count({ where: { orgId: ids.org, tripId: ids.trip, loadId: candidateLoadId, removedAt: null } }),
      commands: await tx.tripCommand.findMany({ where: { orgId: ids.org, requestId: input.requestId }, select: { result: true } }),
      audits: await tx.auditLog.count({ where: { orgId: ids.org, entityId: ids.trip, action: "trip.load.add" } }),
      route: await readTripRouteSourceTx(tx, ids.org, ids.trip, 1),
    }));
    const reviewedLabels = prepared.points
      .filter(({ kind }) => kind === "stop")
      .map(({ label }) => label);
    expect(snapshot.route?.points.filter(({ kind }) => kind === "stop").map(({ label }) => label))
      .toEqual(reviewedLabels);
    expect(snapshot.stops.map(({ sequence }) => sequence)).toEqual([1, 2, 3, 4, 5]);
    expect(snapshot.stops).toContainEqual(expect.objectContaining({
      id: ids.historyStop,
      status: "Cancelled",
    }));
    expect(snapshot.memberships).toBe(1);
    expect(snapshot.movements).toBe(1);
    expect(snapshot.commands).toHaveLength(1);
    expect(snapshot.commands[0]?.result).toMatchObject({
      sourceFingerprint: source.sourceFingerprint,
      loadId: candidateLoadId,
    });
    expect(snapshot.audits).toBe(1);
    expect(snapshot.route?.movements).toEqual(expect.arrayContaining([
      expect.objectContaining({ loadId: candidateLoadId }),
    ]));
    expect(snapshot.route?.points.filter(({ loadIds }) => loadIds.includes(candidateLoadId)))
      .toHaveLength(2);
  });

  it("serializes competing accepts so exactly one command owns the candidate", async () => {
    const candidateLoadId = `${ids.candidateB}_load`;
    const { source } = await reviewed(candidateLoadId, 0);
    const results = await Promise.all([
      inOrg((tx) => acceptTripOpportunity(tx, actor, ids.trip, {
        requestId: `${run}_accept_b_1`,
        expectedVersion: 0,
        sourceFingerprint: source.sourceFingerprint,
        loadId: candidateLoadId,
      })),
      inOrg((tx) => acceptTripOpportunity(tx, actor, ids.trip, {
        requestId: `${run}_accept_b_2`,
        expectedVersion: 0,
        sourceFingerprint: source.sourceFingerprint,
        loadId: candidateLoadId,
      })),
    ]);
    expect(results.filter(({ ok }) => ok)).toHaveLength(1);
    expect(results.filter(({ ok }) => !ok)).toEqual([
      expect.objectContaining({ code: "stale_version", currentVersion: 1 }),
    ]);
    const counts = await inOrg(async (tx) => ({
      memberships: await tx.tripLoad.count({ where: { orgId: ids.org, loadId: candidateLoadId, removedAt: null } }),
      movements: await tx.vehicleMovement.count({ where: { orgId: ids.org, loadId: candidateLoadId, removedAt: null } }),
      version: (await tx.trip.findFirst({ where: { id: ids.trip, orgId: ids.org }, select: { version: true } }))?.version,
    }));
    expect(counts).toEqual({ memberships: 1, movements: 1, version: 1 });
  });

  it("rolls back the version, parked order, membership, stops, command, and audit after a real FK failure", async () => {
    const requestId = `${run}_rollback_request`;
    const loadId = `${ids.rollbackLoad}_load`;
    await expect(inOrg(async (tx) => {
      await takeLoadOwnerLock(tx, ids.org, loadId);
      const command = await beginTripCommand(tx, {
        orgId: ids.org,
        tripId: ids.rollbackTrip,
        requestId,
        command: "add_load",
        payload: { expectedVersion: 0, loadId },
      });
      if (command.kind !== "fresh") throw new Error("Rollback command was not fresh");
      const trip = await readPlanningTrip(tx, ids.org, ids.rollbackTrip, 0);
      if (isTripWriteFailure(trip)) throw new Error(trip.message);
      return commitTripMembership(tx, actor, {
        trip,
        tripId: ids.rollbackTrip,
        loadId,
        requestId,
        expectedVersion: 0,
        command: "add_load",
        payloadHash: command.payloadHash,
        existingStops: [
          { id: ids.rollbackStop1, sequence: 1 },
          { id: ids.rollbackStop2, sequence: 2 },
        ],
        finalStopOrderIds: [`${run}_rollback_pickup`, ids.rollbackStop1, ids.rollbackStop2, `${run}_rollback_delivery`],
        newStops: [
          { id: `${run}_rollback_pickup`, sequence: 1, locationType: null, purpose: "Pickup", name: "New rollback pickup", address: null, latitude: 40.1, longitude: -74.9 },
          { id: `${run}_rollback_delivery`, sequence: 4, locationType: null, purpose: "Delivery", name: "New rollback delivery", address: null, latitude: 40.9, longitude: -74.1 },
        ],
        movements: [{
          vehicleId: `${run}_missing_vehicle`,
          pickupStopId: `${run}_rollback_pickup`,
          deliveryStopId: `${run}_rollback_delivery`,
          capacityUnits: 1,
        }],
        auditRoute: `/api/trips/${ids.rollbackTrip}/opportunities/accept`,
      });
    })).rejects.toThrow();

    const snapshot = await inOrg(async (tx) => ({
      trip: await tx.trip.findFirst({ where: { id: ids.rollbackTrip, orgId: ids.org }, select: { version: true } }),
      stops: await tx.tripStop.findMany({ where: { orgId: ids.org, tripId: ids.rollbackTrip }, orderBy: { sequence: "asc" }, select: { id: true, sequence: true } }),
      memberships: await tx.tripLoad.count({ where: { orgId: ids.org, tripId: ids.rollbackTrip } }),
      commands: await tx.tripCommand.count({ where: { orgId: ids.org, requestId } }),
      audits: await tx.auditLog.count({ where: { orgId: ids.org, entityId: ids.rollbackTrip, action: "trip.load.add" } }),
    }));
    expect(snapshot).toEqual({
      trip: { version: 0 },
      stops: [
        { id: ids.rollbackStop1, sequence: 1 },
        { id: ids.rollbackStop2, sequence: 2 },
      ],
      memberships: 0,
      commands: 0,
      audits: 0,
    });
  });
});
