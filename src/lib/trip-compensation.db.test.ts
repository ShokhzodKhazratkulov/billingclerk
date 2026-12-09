import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient, type Prisma } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";

vi.mock("server-only", () => ({}));

import {
  confirmTripCompensationTx,
  previewTripCompensationTx,
  voidTripCompensationTx,
} from "@/lib/trips/compensation-server";
import { reviseTripCompensationPolicyTx } from "@/lib/trips/compensation-policy-server";
import { assertTripCompensationGrossEditableTx } from "@/lib/trips/compensation-guard";

const databaseUrl = process.env.TEST_DATABASE_URL ?? (
  process.env.RUN_LIVE_DB_TESTS === "1" ? process.env.DATABASE_URL : undefined
);
const run = `trip_comp_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
const orgId = `${run}_org`;
const driverId = `${run}_driver`;
const tripId = `${run}_trip`;
const loadId = `${run}_load`;
const orderId = `${run}_order`;
const completedAt = new Date("2026-08-21T12:00:00.000Z");
const actor = {
  orgId,
  userId: `${run}_user`,
  email: "trip-test@system.local",
  role: "owner",
};

describe.skipIf(!databaseUrl)("Trip compensation service against PostgreSQL", () => {
  let pool: pg.Pool;
  let prisma: PrismaClient;

  const scoped = <T>(fn: (tx: Prisma.TransactionClient) => Promise<T>) =>
    prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${orgId}, true)`;
      return fn(tx);
    }, { timeout: 10_000 });

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: databaseUrl, max: 8 });
    prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
    await prisma.organization.create({ data: { id: orgId, name: orgId } });
    await scoped(async (tx) => {
      await tx.driver.create({ data: { id: driverId, orgId, name: "Trip Driver" } });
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
        data: {
          id: `${run}_order_financials`,
          orgId,
          orderId,
          grossRate: 100_000,
        },
      });
      await tx.load.create({
        data: {
          id: loadId,
          orgId,
          orderId,
          origin: "Atlanta, GA",
          destination: "Savannah, GA",
          customerName: "Broker",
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
          tripNumber: "TRIP-COMP-1",
          status: "Completed",
          driverId,
          completedAt,
          actualMiles: 225,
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
    });
  });

  afterAll(async () => {
    if (!prisma) return;
    await prisma.organization.delete({ where: { id: orgId } }).catch(() => {});
    await prisma.$disconnect();
    await pool.end();
  });

  it("previews and confirms from the same completed-Trip policy and gross inputs", async () => {
    const preview = await scoped((tx) => previewTripCompensationTx(tx, orgId, tripId));
    expect(preview).toMatchObject({
      tripId,
      driverId,
      completedAt: completedAt.toISOString(),
      calculation: {
        basis: "PercentGross",
        grossBasisCents: 100_000,
        driverPayCents: 30_000,
        contributionCents: 70_000,
      },
      context: { loadCount: 1, vehicleCount: 0, mileageBasisMiles: 225, stopCount: 0 },
      loads: [{ loadId, allocatedGrossCents: 100_000 }],
    });

    const first = await scoped((tx) => confirmTripCompensationTx(tx, actor, tripId, {
      requestId: `${run}_confirm_1`,
    }));
    expect(first).toMatchObject({
      ok: true,
      receipt: { effect: "compensation_confirmed", tripId },
    });
    if (!first.ok) throw new Error(first.message);

    const stored = await scoped((tx) => tx.tripCompensation.findFirstOrThrow({
      where: { orgId, tripId, status: "Confirmed" },
      include: { loads: true },
    }));
    expect(stored).toMatchObject({
      id: first.receipt.subjectId,
      grossBasisCents: 100_000,
      driverPayCents: 30_000,
      contributionCents: 70_000,
      loads: [{ loadId, allocatedGrossCentsAtConfirm: 100_000, voidedAt: null }],
    });
    const snapshot = stored.calculationSnapshot as Record<string, unknown>;
    expect(snapshot).toMatchObject({ version: 1, tripId, driverId });
  });

  it("replays the same request and refuses a different request while pay is active", async () => {
    const replay = await scoped((tx) => confirmTripCompensationTx(tx, actor, tripId, {
      requestId: `${run}_confirm_1`,
    }));
    expect(replay).toMatchObject({ ok: true, receipt: { effect: "compensation_confirmed" } });

    const duplicate = await scoped((tx) => confirmTripCompensationTx(tx, actor, tripId, {
      requestId: `${run}_confirm_2`,
    }));
    expect(duplicate).toMatchObject({ ok: false, code: "trip_compensation_exists" });
  });

  it("voids child claims and supports a clean reissue", async () => {
    const voided = await scoped((tx) => voidTripCompensationTx(tx, actor, tripId, {
      requestId: `${run}_void_1`,
      reason: "Correct the policy assignment",
    }));
    expect(voided).toMatchObject({ ok: true, receipt: { effect: "compensation_voided" } });
    if (!voided.ok) throw new Error(voided.message);
    const old = await scoped((tx) => tx.tripCompensation.findUniqueOrThrow({
      where: { id: voided.receipt.subjectId },
      include: { loads: true },
    }));
    expect(old.status).toBe("Voided");
    expect(old.voidedAt).not.toBeNull();
    expect(old.loads[0].voidedAt).not.toBeNull();

    const reissued = await scoped((tx) => confirmTripCompensationTx(tx, actor, tripId, {
      requestId: `${run}_confirm_3`,
    }));
    expect(reissued).toMatchObject({ ok: true, receipt: { effect: "compensation_confirmed" } });
    expect(reissued.ok && reissued.receipt.subjectId).not.toBe(old.id);
  });

  it("serializes concurrent confirmations so exactly one request wins", async () => {
    await scoped((tx) => voidTripCompensationTx(tx, actor, tripId, {
      requestId: `${run}_void_2`,
      reason: "Exercise the concurrency boundary",
    }));
    const [left, right] = await Promise.all([
      scoped((tx) => confirmTripCompensationTx(tx, actor, tripId, {
        requestId: `${run}_race_left`,
      })),
      scoped((tx) => confirmTripCompensationTx(tx, actor, tripId, {
        requestId: `${run}_race_right`,
      })),
    ]);
    const results = [left, right];
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results.filter((result) => !result.ok)).toEqual([
      expect.objectContaining({ code: "trip_compensation_exists" }),
    ]);
    await expect(scoped((tx) => tx.tripCompensation.count({
      where: { orgId, tripId, status: "Confirmed" },
    }))).resolves.toBe(1);
  });

  it("refuses to void confirmed pay once the Trip is on a settlement", async () => {
    const settlementId = `${run}_settlement`;
    await scoped(async (tx) => {
      await tx.settlement.create({
        data: {
          id: settlementId,
          orgId,
          driverId,
          periodStart: new Date("2026-08-17T00:00:00.000Z"),
          periodEnd: new Date("2026-08-23T00:00:00.000Z"),
          status: "Finalized",
        },
      });
      await tx.trip.update({
        where: { id: tripId },
        data: { settledOnSettlementId: settlementId },
      });
    });
    const refused = await scoped((tx) => voidTripCompensationTx(tx, actor, tripId, {
      requestId: `${run}_void_settled`,
      reason: "This must not pass the settlement boundary",
    }));
    expect(refused).toMatchObject({ ok: false, code: "trip_compensation_settled" });
    await scoped(async (tx) => {
      await tx.trip.update({
        where: { id: tripId },
        data: { settledOnSettlementId: null },
      });
      await tx.settlement.delete({ where: { id: settlementId } });
    });
  });

  it("allows AR-only rewrites but rejects a gross change after confirmation", async () => {
    await expect(scoped((tx) => assertTripCompensationGrossEditableTx(
      tx,
      orgId,
      loadId,
      100_000
    ))).resolves.toBeUndefined();
    await expect(scoped((tx) => assertTripCompensationGrossEditableTx(
      tx,
      orgId,
      loadId,
      99_999
    ))).rejects.toMatchObject({
      name: "TripCompensationSourceFrozenError",
    });
  });

  it("resolves policy by completion time and preserves a signed loss", async () => {
    const secondOrderId = `${run}_order_2`;
    const secondLoadId = `${run}_load_2`;
    const secondTripId = `${run}_trip_2`;
    await scoped(async (tx) => {
      await reviseTripCompensationPolicyTx(tx, actor, {
        driverId,
        basis: "FlatPerTrip",
        flatCents: 120_000,
        effectiveFrom: "2026-08-21T13:00:00.000Z",
      });
      await tx.order.create({
        data: {
          id: secondOrderId,
          orgId,
          customerName: "Second Broker",
          origin: "Savannah, GA",
          destination: "Jacksonville, FL",
          allocationStatus: "Confirmed",
        },
      });
      await tx.orderFinancials.create({
        data: {
          id: `${run}_order_financials_2`,
          orgId,
          orderId: secondOrderId,
          grossRate: 100_000,
        },
      });
      await tx.load.create({
        data: {
          id: secondLoadId,
          orgId,
          orderId: secondOrderId,
          origin: "Savannah, GA",
          destination: "Jacksonville, FL",
          customerName: "Second Broker",
        },
      });
      await tx.loadCompensation.create({
        data: {
          id: `${run}_load_comp_2`,
          orgId,
          orderId: secondOrderId,
          loadId: secondLoadId,
          allocatedGrossCents: 100_000,
          driverPayCents: 70_000,
          netProfitCents: 30_000,
          allocationStatus: "Confirmed",
        },
      });
      await tx.trip.create({
        data: {
          id: secondTripId,
          orgId,
          tripNumber: "TRIP-COMP-2",
          status: "Completed",
          driverId,
          completedAt: new Date("2026-08-21T14:00:00.000Z"),
        },
      });
      await tx.tripLoad.create({
        data: {
          id: `${run}_membership_2`,
          orgId,
          tripId: secondTripId,
          loadId: secondLoadId,
          addedByUserId: actor.userId,
        },
      });
    });

    const originalPreview = await scoped((tx) => previewTripCompensationTx(tx, orgId, tripId));
    expect(originalPreview.calculation.basis).toBe("PercentGross");
    const lossPreview = await scoped((tx) => previewTripCompensationTx(tx, orgId, secondTripId));
    expect(lossPreview.calculation).toMatchObject({
      basis: "FlatPerTrip",
      grossBasisCents: 100_000,
      driverPayCents: 120_000,
      contributionCents: -20_000,
    });
  });

  it("fails closed when a completed Trip load lacks confirmed allocation money", async () => {
    const badOrderId = `${run}_bad_order`;
    const badLoadId = `${run}_bad_load`;
    const badTripId = `${run}_bad_trip`;
    await scoped(async (tx) => {
      await tx.order.create({
        data: {
          id: badOrderId,
          orgId,
          customerName: "Unknown-money Broker",
          origin: "A",
          destination: "B",
          allocationStatus: "Draft",
        },
      });
      await tx.load.create({
        data: {
          id: badLoadId,
          orgId,
          orderId: badOrderId,
          origin: "A",
          destination: "B",
          customerName: "Unknown-money Broker",
        },
      });
      await tx.trip.create({
        data: {
          id: badTripId,
          orgId,
          tripNumber: "TRIP-COMP-BAD",
          status: "Completed",
          driverId,
          completedAt: new Date("2026-08-21T15:00:00.000Z"),
        },
      });
      await tx.tripLoad.create({
        data: {
          id: `${run}_bad_membership`,
          orgId,
          tripId: badTripId,
          loadId: badLoadId,
          addedByUserId: actor.userId,
        },
      });
    });
    await expect(
      scoped((tx) => previewTripCompensationTx(tx, orgId, badTripId))
    ).rejects.toMatchObject({ code: "trip_compensation_source_invalid" });
  });
});
