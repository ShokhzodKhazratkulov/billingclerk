import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient, type Prisma } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";

vi.mock("server-only", () => ({}));

import {
  confirmTripCompensationTx,
  voidTripCompensationTx,
} from "@/lib/trips/compensation-server";
import { reviseTripCompensationPolicyTx } from "@/lib/trips/compensation-policy-server";

const databaseUrl = process.env.TEST_DATABASE_URL ?? (
  process.env.RUN_LIVE_DB_TESTS === "1" ? process.env.DATABASE_URL : undefined
);
const run = `trip_comp_draft_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
const orgId = `${run}_org`;
const driverId = `${run}_driver`;
const tripId = `${run}_trip`;
const loadId = `${run}_load`;
const orderId = `${run}_order`;
const draftId = `${run}_draft`;
const completedAt = new Date("2026-08-24T12:00:00.000Z");
const actor = {
  orgId,
  userId: `${run}_user`,
  email: "office@example.test",
  role: "owner" as const,
  driverId: null,
};

/**
 * `TripCompensation.status` defaults to "Draft" in the schema. No application
 * writer produces one today, so a Draft row can only arrive from a manual
 * insert, a backfill, or a future writer — and it must not be able to wedge the
 * Trip's pay path between two guards that contradict each other.
 */
describe.skipIf(!databaseUrl)("Trip compensation Draft rows are reachable and honest", () => {
  let pool: pg.Pool;
  let prisma: PrismaClient;

  const scoped = <T>(fn: (tx: Prisma.TransactionClient) => Promise<T>) =>
    prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${orgId}, true)`;
      return fn(tx);
    }, { timeout: 20_000 });

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: databaseUrl, max: 4 });
    prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
    await prisma.organization.create({ data: { id: orgId, name: orgId } });
    await scoped(async (tx) => {
      await tx.driver.create({ data: { id: driverId, orgId, name: "Draft Driver" } });
      await tx.order.create({
        data: {
          id: orderId,
          orgId,
          customerName: "Broker",
          origin: "Atlanta, GA",
          destination: "Savannah, GA",
          allocationStatus: "Confirmed",
        },
      });
      await tx.orderFinancials.create({
        data: { id: `${run}_order_financials`, orgId, orderId, grossRate: 100_000 },
      });
      await tx.load.create({
        data: {
          id: loadId,
          orgId,
          orderId,
          customerName: "Broker",
          origin: "Atlanta, GA",
          destination: "Savannah, GA",
        },
      });
      await tx.loadCompensation.create({
        data: {
          id: `${run}_load_comp`,
          orgId,
          orderId,
          loadId,
          allocatedGrossCents: 100_000,
          driverPayCents: 70_000,
          netProfitCents: 30_000,
          allocationStatus: "Confirmed",
        },
      });
      await tx.trip.create({
        data: {
          id: tripId,
          orgId,
          tripNumber: `${run}-TRIP`,
          status: "Completed",
          driverId,
          completedAt,
          actualMiles: 210,
        },
      });
      await tx.tripLoad.create({
        data: {
          id: `${run}_membership`,
          orgId,
          tripId,
          loadId,
          addedByUserId: actor.userId,
        },
      });
      await reviseTripCompensationPolicyTx(tx, actor, {
        driverId,
        basis: "PercentGross",
        percentBps: 3_000,
        effectiveFrom: "2026-08-20T00:00:00.000Z",
      });
      // The schema default, written by nobody today.
      await tx.tripCompensation.create({
        data: {
          id: draftId,
          orgId,
          tripId,
          status: "Draft",
          grossBasisCents: 100_000,
          vehicleCount: 0,
          mileageBasisMiles: 210,
          stopCount: 0,
          driverPayCents: 30_000,
          contributionCents: 70_000,
          calculationSnapshot: { version: 1, note: "staged" },
        },
      });
    });
  });

  afterAll(async () => {
    if (!prisma) return;
    await prisma.organization.delete({ where: { id: orgId } }).catch(() => {});
    await prisma.$disconnect();
    await pool.end();
  });

  it("names the Draft state when confirmation is refused", async () => {
    const refused = await scoped((tx) => confirmTripCompensationTx(tx, actor, tripId, {
      requestId: `${run}_confirm_blocked`,
    }));
    expect(refused).toMatchObject({
      ok: false,
      code: "trip_compensation_exists",
      message: expect.stringContaining("draft"),
      details: { compensationId: draftId, status: "Draft" },
    });
  });

  it("voids a Draft row without inventing a confirmation", async () => {
    const voided = await scoped((tx) => voidTripCompensationTx(tx, actor, tripId, {
      requestId: `${run}_void_draft`,
      reason: "Discard the staged draft; it was never confirmed.",
    }));
    expect(voided).toMatchObject({
      ok: true,
      receipt: { effect: "compensation_voided", subjectId: draftId },
    });
    expect(await scoped((tx) => tx.tripCompensation.findFirstOrThrow({
      where: { id: draftId, orgId },
      select: { status: true, confirmedAt: true, voidedAt: true },
    }))).toMatchObject({
      status: "Voided",
      confirmedAt: null,
      voidedAt: expect.any(Date),
    });
  });

  it("confirms driver pay once the wedge is cleared", async () => {
    const confirmed = await scoped((tx) => confirmTripCompensationTx(tx, actor, tripId, {
      requestId: `${run}_confirm_after_void`,
    }));
    expect(confirmed).toMatchObject({
      ok: true,
      receipt: { effect: "compensation_confirmed" },
    });
    expect(await scoped((tx) => tx.tripCompensation.count({
      // prisma-not-ok: TripCompensation.status is NOT NULL.
      where: { orgId, tripId, status: { not: "Voided" } },
    }))).toBe(1);
  });

  it("names the empty state when there is nothing left to void", async () => {
    const active = await scoped((tx) => tx.tripCompensation.findFirstOrThrow({
      where: { orgId, tripId, status: "Confirmed" },
      select: { id: true },
    }));
    expect(await scoped((tx) => voidTripCompensationTx(tx, actor, tripId, {
      requestId: `${run}_void_confirmed`,
      reason: "Reissue the Trip pay from corrected gross.",
    }))).toMatchObject({ ok: true, receipt: { subjectId: active.id } });
    expect(await scoped((tx) => voidTripCompensationTx(tx, actor, tripId, {
      requestId: `${run}_void_empty`,
      reason: "Nothing left to void.",
    }))).toMatchObject({
      ok: false,
      code: "trip_compensation_not_found",
      message: "No active driver pay exists for this Trip.",
    });
  });
});
