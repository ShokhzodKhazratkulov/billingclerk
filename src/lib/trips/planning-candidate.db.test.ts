import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient, type Prisma } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";

vi.mock("server-only", () => ({}));

import type { OrgSession } from "@/lib/require-auth";
import { createTripFromWire } from "./create";
import { mintTripLocationReceipt, verifyTripLocationReceipt } from "./location-receipt";
import { updateTripPlan } from "./plan-update";
import { readTripPlanningCandidate } from "./planning-candidate-read";
import {
  createTripPlanningCandidate,
  mutateTripPlanningCandidate,
} from "./planning-candidate-server";
import { readTripReadiness } from "./readiness-read";

const databaseUrl = process.env.TEST_DATABASE_URL ?? (
  process.env.RUN_LIVE_DB_TESTS === "1" ? process.env.DATABASE_URL : undefined
);
const run = `trip_candidate_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
const orgA = `${run}_org_a`;
const orgB = `${run}_org_b`;
const actorA = {
  orgId: orgA,
  userId: `${run}_user_a`,
  email: "dispatcher-a@example.test",
  role: "dispatcher",
} as OrgSession;
const actorB = {
  orgId: orgB,
  userId: `${run}_user_b`,
  email: "dispatcher-b@example.test",
  role: "dispatcher",
} as OrgSession;
const now = new Date("2026-08-24T12:00:00.000Z");
const later = new Date(now.getTime() + 31 * 60_000);
const oldSecret = process.env.BETTER_AUTH_SECRET;

describe.skipIf(!databaseUrl)("durable Trip planning candidates against PostgreSQL", () => {
  let pool: pg.Pool;
  let prisma: PrismaClient;

  function inOrg<T>(orgId: string, work: (tx: Prisma.TransactionClient) => Promise<T>) {
    return prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${orgId}, true)`;
      return work(tx);
    }, { timeout: 20_000, maxWait: 15_000 });
  }

  function locationReceipt(
    actor: OrgSession,
    mapboxId: string,
    receiptNow = now
  ) {
    return mintTripLocationReceipt({
      orgId: actor.orgId,
      userId: actor.userId,
      mapboxId,
      storage: "permanent",
      location: {
        name: mapboxId,
        address: null,
        city: null,
        state: null,
        postalCode: null,
        locationType: "place",
        latitude: mapboxId.includes("pickup") ? 42.3314 : 41.6528,
        longitude: -83.0458,
      },
      now: receiptNow,
    });
  }

  beforeAll(async () => {
    process.env.BETTER_AUTH_SECRET = "trip-candidate-live-db-secret-32";
    pool = new pg.Pool({ connectionString: databaseUrl, max: 4 });
    prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
    await inOrg(orgA, async (tx) => {
      await tx.organization.create({ data: { id: orgA, name: orgA } });
      await tx.organization.create({ data: { id: orgB, name: orgB } });
    });
  });

  afterAll(async () => {
    if (oldSecret === undefined) delete process.env.BETTER_AUTH_SECRET;
    else process.env.BETTER_AUTH_SECRET = oldSecret;
    if (!prisma) return;
    await inOrg(orgA, (tx) => tx.organization.deleteMany({
      where: { id: { in: [orgA, orgB] } },
    })).catch(() => undefined);
    await prisma.$disconnect();
    await pool.end();
  });

  it("keeps speculative facts outside freight, atomically attaches, replays, and blocks Ready", async () => {
    const before = await inOrg(orgA, async (tx) => ({
      orders: await tx.order.count({ where: { orgId: orgA } }),
      loads: await tx.load.count({ where: { orgId: orgA } }),
      memberships: await tx.tripLoad.count({ where: { orgId: orgA } }),
    }));
    const candidateInput = {
      requestId: `${run}_candidate_create`,
      tripId: null,
      label: "Detroit return idea",
      reference: "board-17",
      notes: "Planning only",
      pickupReceipt: locationReceipt(actorA, "candidate-pickup"),
      deliveryReceipt: locationReceipt(actorA, "candidate-delivery"),
      provisionalGrossCents: 85_001,
      capacityUnits: 2,
    };
    const created = await inOrg(orgA, (tx) =>
      createTripPlanningCandidate(tx, actorA, candidateInput, now)
    );
    expect(created).toMatchObject({ ok: true, receipt: { version: 1, effect: "created" } });
    if (!created.ok) throw new Error("candidate create failed");
    expect(created.receipt.candidateId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
    );

    const createReplay = await inOrg(orgA, (tx) =>
      createTripPlanningCandidate(tx, actorA, candidateInput, later)
    );
    expect(createReplay).toEqual(created);
    const candidateId = created.receipt.candidateId;
    const shellInput = {
      requestId: `${run}_shell_create`,
      name: "Candidate-only plan",
      driverId: null,
      truckId: null,
      trailerId: null,
      plannedStartAt: null,
      plannedEndAt: null,
      startAnchorReceipt: null,
      endAnchorReceipt: null,
      candidateSelections: [{ id: candidateId, expectedVersion: 1 }],
    };
    const shell = await inOrg(orgA, (tx) => createTripFromWire(tx, actorA, shellInput, now));
    expect(shell).toMatchObject({ ok: true, receipt: { status: "Planning", effect: "created" } });
    if (!shell.ok) throw new Error("shell create failed");
    const tripId = shell.receipt.tripId;

    const shellReplay = await inOrg(orgA, (tx) => createTripFromWire(tx, actorA, shellInput, later));
    expect(shellReplay).toEqual(shell);
    await expect(inOrg(orgA, (tx) => createTripFromWire(tx, actorA, {
      ...shellInput,
      name: "Collision",
    }, later))).resolves.toMatchObject({ ok: false, code: "idempotency_collision" });

    const attached = await inOrg(orgA, (tx) => tx.tripPlanningCandidate.findFirst({
      where: { orgId: orgA, id: candidateId },
      select: { tripId: true, status: true, version: true },
    }));
    expect(attached).toEqual({ tripId, status: "Active", version: 2 });
    const projection = await inOrg(orgA, (tx) =>
      readTripPlanningCandidate(tx, actorA, candidateId, later)
    );
    expect(projection?.scenarioCandidate).not.toBeNull();
    expect(verifyTripLocationReceipt(
      projection!.scenarioCandidate!.pickup.receipt,
      actorA,
      later
    )).toMatchObject({ ok: true, storage: "permanent" });

    const readiness = await inOrg(orgA, (tx) => readTripReadiness(tx, orgA, tripId));
    expect(readiness?.blockers).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "planning_candidates", entityIds: [candidateId] }),
    ]));

    const planInput = {
      requestId: `${run}_plan_update`,
      expectedVersion: 0,
      name: "Updated candidate-only plan",
      plannedStartAt: "2026-08-26T12:00:00.000Z",
      plannedEndAt: null,
      startAnchor: {
        action: "replace" as const,
        receipt: locationReceipt(actorA, "plan-pickup"),
      },
      endAnchor: { action: "clear" as const },
    };
    const planUpdated = await inOrg(orgA, (tx) =>
      updateTripPlan(tx, actorA, tripId, planInput, now)
    );
    expect(planUpdated).toMatchObject({ ok: true, receipt: { effect: "plan_updated", version: 1 } });
    await expect(inOrg(orgA, (tx) => updateTripPlan(tx, actorA, tripId, planInput, later)))
      .resolves.toEqual(planUpdated);

    await expect(inOrg(orgB, (tx) => mutateTripPlanningCandidate(
      tx,
      actorB,
      candidateId,
      { action: "dismiss", requestId: `${run}_cross_org`, expectedVersion: 2 },
      later
    ))).resolves.toMatchObject({ ok: false, code: "candidate_not_found" });
    const dismissed = await inOrg(orgA, (tx) => mutateTripPlanningCandidate(
      tx,
      actorA,
      candidateId,
      { action: "dismiss", requestId: `${run}_dismiss`, expectedVersion: 2 },
      later
    ));
    expect(dismissed).toMatchObject({ ok: true, receipt: { status: "Dismissed", version: 3 } });

    const after = await inOrg(orgA, async (tx) => ({
      orders: await tx.order.count({ where: { orgId: orgA } }),
      loads: await tx.load.count({ where: { orgId: orgA } }),
      memberships: await tx.tripLoad.count({ where: { orgId: orgA } }),
      stops: await tx.tripStop.count({ where: { orgId: orgA, tripId } }),
      movements: await tx.vehicleMovement.count({ where: { orgId: orgA, tripId } }),
      candidateCommands: await tx.tripPlanningCandidateCommand.count({
        where: { orgId: orgA, candidateId },
      }),
      audits: await tx.auditLog.count({
        where: { orgId: orgA, entityType: "TripPlanningCandidate", entityId: candidateId },
      }),
    }));
    expect(after).toMatchObject({
      ...before,
      stops: 0,
      movements: 0,
      candidateCommands: 3,
      audits: 3,
    });
  });
});
