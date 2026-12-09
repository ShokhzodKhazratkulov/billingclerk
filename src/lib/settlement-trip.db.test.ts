import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient, type Prisma } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ default: {} }));

import { assembleConfiguredAndProposalLines } from "@/lib/settlement-assembly";
import { collectDeliveredLoadPay } from "@/lib/settlement";
import {
  claimSettlementSourcesTx,
  collectTripSettlementPayTx,
  releaseSettlementSourcesTx,
  resolveSettlementSourcesTx,
  SettlementClaimRaceError,
} from "@/lib/settlement-trip";

const databaseUrl = process.env.TEST_DATABASE_URL ?? (
  process.env.RUN_LIVE_DB_TESTS === "1" ? process.env.DATABASE_URL : undefined
);
const run = `settlement_trip_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
const orgId = `${run}_org`;
const driverId = `${run}_driver`;
const directLoadId = `${run}_direct_load`;
const tripLoadAId = `${run}_trip_load_a`;
const tripLoadBId = `${run}_trip_load_b`;
const tripId = `${run}_trip`;
const compensationId = `${run}_trip_comp`;
const completedAt = new Date("2026-08-13T18:00:00.000Z");
const periodStart = new Date("2026-08-10T00:00:00.000Z");
const periodEnd = new Date("2026-08-16T23:59:59.999Z");

describe.skipIf(!databaseUrl)("Trip settlement integration against PostgreSQL", () => {
  let pool: pg.Pool;
  let prisma: PrismaClient;
  let tripLine: Awaited<ReturnType<typeof collectTripSettlementPayTx>>["lines"][number];

  const scoped = <T>(fn: (tx: Prisma.TransactionClient) => Promise<T>) =>
    prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${orgId}, true)`;
      return fn(tx);
    }, { timeout: 10_000 });

  async function createLoad(input: {
    id: string;
    orderId: string;
    grossCents: number;
    driverPayCents: number;
    distanceMiles: number;
    paymentMethod?: "BILL" | "COD";
    claimCents?: number;
  }) {
    await scoped(async (tx) => {
      await tx.order.create({
        data: {
          id: input.orderId,
          orgId,
          customerName: "Settlement Broker",
          origin: "Dallas, TX",
          destination: "Austin, TX",
          allocationStatus: "Confirmed",
        },
      });
      await tx.orderFinancials.create({
        data: {
          id: `${input.orderId}_fin`,
          orgId,
          orderId: input.orderId,
          grossRate: input.grossCents,
        },
      });
      await tx.load.create({
        data: {
          id: input.id,
          orgId,
          orderId: input.orderId,
          driverId,
          loadNumber: input.id,
          origin: "Dallas, TX",
          destination: "Austin, TX",
          customerName: "Settlement Broker",
          status: "Delivered",
          pickupDate: new Date("2026-08-12T00:00:00.000Z"),
          deliveryDate: new Date("2026-08-13T00:00:00.000Z"),
          distanceMiles: input.distanceMiles,
          paymentMethod: input.paymentMethod ?? "BILL",
          claimCents: input.claimCents ?? 0,
        },
      });
      await tx.loadCompensation.create({
        data: {
          id: `${input.id}_comp`,
          orgId,
          orderId: input.orderId,
          loadId: input.id,
          allocatedGrossCents: input.grossCents,
          driverPayCents: input.driverPayCents,
          netProfitCents: input.grossCents - input.driverPayCents,
          allocationStatus: "Confirmed",
        },
      });
    });
  }

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: databaseUrl, max: 8 });
    prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
    await prisma.organization.create({ data: { id: orgId, name: orgId } });
    await scoped((tx) => tx.driver.create({
      data: { id: driverId, orgId, name: "Trip Settlement Driver" },
    }).then(() => undefined));
    await createLoad({
      id: directLoadId,
      orderId: `${run}_direct_order`,
      grossCents: 90_000,
      driverPayCents: 27_000,
      distanceMiles: 75,
    });
    await createLoad({
      id: tripLoadAId,
      orderId: `${run}_trip_order_a`,
      grossCents: 100_000,
      driverPayCents: 30_000,
      distanceMiles: 100,
      paymentMethod: "COD",
    });
    await createLoad({
      id: tripLoadBId,
      orderId: `${run}_trip_order_b`,
      grossCents: 80_000,
      driverPayCents: 24_000,
      distanceMiles: 50,
      claimCents: 12_500,
    });
    await scoped(async (tx) => {
      await tx.trip.create({
        data: {
          id: tripId,
          orgId,
          tripNumber: "TRIP-SETTLEMENT-1",
          status: "Completed",
          driverId,
          completedAt,
        },
      });
      await tx.tripLoad.createMany({
        data: [tripLoadAId, tripLoadBId].map((loadId, index) => ({
          id: `${run}_membership_${index}`,
          orgId,
          tripId,
          loadId,
          addedByUserId: `${run}_user`,
        })),
      });
      await tx.tripCompensation.create({
        data: {
          id: compensationId,
          orgId,
          tripId,
          status: "Confirmed",
          grossBasisCents: 180_000,
          vehicleCount: 2,
          mileageBasisMiles: 150,
          stopCount: 4,
          driverPayCents: 50_400,
          contributionCents: 129_600,
          calculationSnapshot: { version: 1, basis: "PercentGross", percentBps: 2800 },
          confirmedAt: completedAt,
        },
      });
      await tx.tripCompensationLoad.createMany({
        data: [
          { id: `${run}_comp_load_a`, loadId: tripLoadAId, gross: 100_000 },
          { id: `${run}_comp_load_b`, loadId: tripLoadBId, gross: 80_000 },
        ].map((row) => ({
          id: row.id,
          orgId,
          tripCompensationId: compensationId,
          loadId: row.loadId,
          allocatedGrossCentsAtConfirm: row.gross,
        })),
      });
      await tx.recurringDeduction.create({
        data: {
          id: `${run}_per_mile`,
          orgId,
          driverId,
          description: "Trip mileage charge",
          flatCents: 0,
          perMileCents: 10,
        },
      });
    });
    const collected = await scoped((tx) => collectTripSettlementPayTx({
      tx,
      orgId,
      driverId,
      periodStart,
      periodEnd,
      enabled: true,
    }));
    tripLine = collected.lines[0];
  });

  afterAll(async () => {
    if (!prisma) return;
    await prisma.organization.delete({ where: { id: orgId } }).catch(() => {});
    await prisma.$disconnect();
    await pool.end();
  });

  it("collects one direct earning plus one Trip earning and leaves zero-membership direct freight visible", async () => {
    const direct = await scoped((tx) => collectDeliveredLoadPay(
      orgId,
      driverId,
      periodStart,
      periodEnd,
      tx,
      "deliveryDate",
      true
    ));
    expect(direct.map(({ loadId }) => loadId)).toEqual([directLoadId]);
    expect(tripLine).toMatchObject({
      tripId,
      amountCents: 50_400,
      childLoadIds: [tripLoadAId, tripLoadBId].sort(),
    });
  });

  it("uses the union of direct and Trip-child load ids for per-mile, COD, and claim deductions", async () => {
    const assembled = await scoped((tx) => assembleConfiguredAndProposalLines({
      orgId,
      driverId,
      driverPolicy: null,
      loadIds: [directLoadId, ...tripLine.childLoadIds],
      overrides: [],
      tx,
    }));
    expect(assembled.lines.filter((line) => line.sourceType === "cod")).toHaveLength(1);
    expect(assembled.lines.filter((line) => line.sourceType === "claim")).toEqual([
      expect.objectContaining({ loadId: tripLoadBId, amountCents: 12_500 }),
    ]);
    expect(assembled.lines.filter((line) => line.sourceType === "recurring")).toEqual([
      expect.objectContaining({ amountCents: 2_250 }),
    ]);
  });

  it("finalize stamps the Trip and both child/direct Load grains; void releases both but keeps compensation frozen", async () => {
    const settlementId = `${run}_statement`;
    await scoped(async (tx) => {
      await tx.settlement.create({
        data: {
          id: settlementId,
          orgId,
          driverId,
          periodStart,
          periodEnd,
          status: "Draft",
          proposalSchemaVersion: 1,
          lines: {
            create: [
              {
                orgId,
                kind: "load",
                loadId: directLoadId,
                tripId: null,
                label: "Direct load",
                amountCents: 27_000,
                sourceType: "load-pay",
                proposedAmountCents: 27_000,
              },
              {
                orgId,
                kind: "trip",
                loadId: null,
                tripId,
                label: tripLine.label,
                amountCents: tripLine.amountCents,
                sourceType: tripLine.sourceType,
                proposedAmountCents: tripLine.proposedAmountCents,
                sourceSnapshot: tripLine.sourceSnapshot,
              },
            ],
          },
        },
      });
      const statement = await tx.settlement.findUniqueOrThrow({
        where: { id: settlementId },
        include: { lines: true },
      });
      const sources = await resolveSettlementSourcesTx({
        tx,
        orgId,
        driverId,
        periodStart,
        periodEnd,
        lines: statement.lines,
      });
      await claimSettlementSourcesTx(tx, orgId, settlementId, sources);
    });

    const stamped = await scoped(async (tx) => ({
      trip: await tx.trip.findUniqueOrThrow({ where: { id: tripId } }),
      loads: await tx.load.findMany({
        where: { id: { in: [directLoadId, tripLoadAId, tripLoadBId] } },
        orderBy: { id: "asc" },
      }),
    }));
    expect(stamped.trip.settledOnSettlementId).toBe(settlementId);
    expect(stamped.loads.every((load) => load.settledOnSettlementId === settlementId)).toBe(true);

    await scoped((tx) => releaseSettlementSourcesTx(tx, orgId, settlementId));
    const released = await scoped(async (tx) => ({
      trip: await tx.trip.findUniqueOrThrow({ where: { id: tripId } }),
      loads: await tx.load.findMany({ where: { id: { in: [directLoadId, tripLoadAId, tripLoadBId] } } }),
      compensation: await tx.tripCompensation.findUniqueOrThrow({ where: { id: compensationId } }),
    }));
    expect(released.trip.settledOnSettlementId).toBeNull();
    expect(released.loads.every((load) => load.settledOnSettlementId === null)).toBe(true);
    expect(released.compensation).toMatchObject({ status: "Confirmed", driverPayCents: 50_400 });
  });

  it("allows exactly one of two competing statements to claim the same Trip", async () => {
    const settlementIds = [`${run}_race_a`, `${run}_race_b`];
    await scoped(async (tx) => {
      for (const [index, id] of settlementIds.entries()) {
        await tx.settlement.create({
          data: {
            id,
            orgId,
            driverId,
            periodStart: new Date(`2026-0${index + 1}-01T00:00:00.000Z`),
            periodEnd: new Date(`2026-0${index + 1}-07T23:59:59.999Z`),
            status: "Draft",
          },
        });
      }
    });
    const sources = {
      directLoadIds: [directLoadId],
      tripIds: [tripId],
      tripChildLoadIds: [tripLoadAId, tripLoadBId],
      coverageLoadIds: [directLoadId, tripLoadAId, tripLoadBId],
    };
    const results = await Promise.allSettled(settlementIds.map((settlementId) =>
      scoped((tx) => claimSettlementSourcesTx(tx, orgId, settlementId, sources))
    ));
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find((result) => result.status === "rejected");
    expect(rejected).toBeDefined();
    if (rejected?.status === "rejected") {
      expect(rejected.reason).toBeInstanceOf(SettlementClaimRaceError);
    }
    const winner = await scoped((tx) => tx.trip.findUniqueOrThrow({ where: { id: tripId } }));
    expect(settlementIds).toContain(winner.settledOnSettlementId);
    await scoped((tx) => releaseSettlementSourcesTx(tx, orgId, winner.settledOnSettlementId!));
  });

  it("rejects cross-tenant Trip references at both settlement and expense foreign keys", async () => {
    const otherOrgId = `${run}_other_org`;
    const otherDriverId = `${run}_other_driver`;
    const otherTripId = `${run}_other_trip`;
    await prisma.organization.create({ data: { id: otherOrgId, name: otherOrgId } });
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${otherOrgId}, true)`;
      await tx.driver.create({ data: { id: otherDriverId, orgId: otherOrgId, name: "Other Driver" } });
      await tx.trip.create({
        data: {
          id: otherTripId,
          orgId: otherOrgId,
          tripNumber: "OTHER-TRIP",
          status: "Planning",
          driverId: otherDriverId,
        },
      });
    });
    try {
      await expect(scoped((tx) => tx.settlementLine.create({
        data: {
          orgId,
          settlementId: `${run}_statement`,
          kind: "trip",
          tripId: otherTripId,
          label: "Cross-tenant Trip",
          amountCents: 1,
          sourceType: "trip-pay",
          proposedAmountCents: 1,
          sourceSnapshot: { version: 1 },
        },
      }))).rejects.toThrow();
      await expect(scoped((tx) => tx.driverExpense.create({
        data: {
          id: `${run}_cross_expense`,
          orgId,
          driverId,
          tripId: otherTripId,
          category: "fuel",
          amountCents: 1,
          incurredOn: new Date("2026-08-13T00:00:00.000Z"),
          submittedByUserId: `${run}_user`,
        },
      }))).rejects.toThrow();
    } finally {
      await prisma.organization.delete({ where: { id: otherOrgId } });
    }
  });

  it("rejects Trip earnings with nullable provenance fields at the database boundary", async () => {
    await expect(scoped((tx) => tx.settlementLine.create({
      data: {
        orgId,
        settlementId: `${run}_statement`,
        kind: "trip",
        tripId,
        label: "Missing source type",
        amountCents: 1,
        proposedAmountCents: 1,
        sourceSnapshot: { version: 1 },
      },
    }))).rejects.toThrow();
    await expect(scoped((tx) => tx.settlementLine.create({
      data: {
        orgId,
        settlementId: `${run}_statement`,
        kind: "trip",
        tripId,
        label: "Missing proposed amount",
        amountCents: 1,
        sourceType: "trip-pay",
        sourceSnapshot: { version: 1 },
      },
    }))).rejects.toThrow();
  });

  it("preserves explicit historical manual earnings without reopening anonymous load earnings", async () => {
    const settlementId = `${run}_legacy_manual_statement`;
    await scoped((tx) => tx.settlement.create({
      data: {
        id: settlementId,
        orgId,
        driverId,
        periodStart: new Date("2026-07-01T00:00:00.000Z"),
        periodEnd: new Date("2026-07-07T23:59:59.999Z"),
        status: "Draft",
        lines: {
          create: {
            orgId,
            kind: "load",
            loadId: null,
            tripId: null,
            label: "Historical manual earning",
            amountCents: 12_345,
            sourceType: "manual",
            proposedAmountCents: 12_345,
          },
        },
      },
    }).then(() => undefined));

    await expect(scoped((tx) => tx.settlementLine.create({
      data: {
        orgId,
        settlementId,
        kind: "load",
        loadId: null,
        tripId: null,
        label: "Anonymous earning",
        amountCents: 1,
        sourceType: null,
      },
    }))).rejects.toThrow();

    await scoped((tx) => tx.settlement.delete({ where: { id: settlementId } }).then(() => undefined));
  });

  it("deleting an expense-context Trip clears only tripId and preserves tenant-owned expense history", async () => {
    const contextTripId = `${run}_expense_trip`;
    const expenseId = `${run}_expense`;
    await scoped(async (tx) => {
      await tx.trip.create({
        data: {
          id: contextTripId,
          orgId,
          tripNumber: "EXPENSE-CONTEXT",
          status: "Planning",
          driverId,
        },
      });
      await tx.driverExpense.create({
        data: {
          id: expenseId,
          orgId,
          driverId,
          tripId: contextTripId,
          category: "toll",
          amountCents: 2_500,
          incurredOn: new Date("2026-08-13T00:00:00.000Z"),
          submittedByUserId: `${run}_user`,
        },
      });
      await tx.trip.delete({ where: { id: contextTripId } });
    });
    await expect(scoped((tx) => tx.driverExpense.findUniqueOrThrow({
      where: { id: expenseId },
      select: { orgId: true, tripId: true, amountCents: true },
    }))).resolves.toEqual({ orgId, tripId: null, amountCents: 2_500 });
  });
});
