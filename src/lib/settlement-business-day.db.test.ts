import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient, type Prisma } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ default: {} }));

import { collectDeliveredLoadPay } from "@/lib/settlement";
import { settlementEligibilityPeriod } from "@/lib/settlement-date-codec";

const databaseUrl = process.env.TEST_DATABASE_URL ?? (
  process.env.RUN_LIVE_DB_TESTS === "1" ? process.env.DATABASE_URL : undefined
);
const run = `settlement_business_day_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
const orgId = `${run}_org`;
const driverId = `${run}_driver`;

describe.skipIf(!databaseUrl)("settlement business-day eligibility against PostgreSQL", () => {
  let pool: pg.Pool;
  let prisma: PrismaClient;

  const scoped = <T>(fn: (tx: Prisma.TransactionClient) => Promise<T>) =>
    prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${orgId}, true)`;
      return fn(tx);
    });

  async function createDeliveredLoad(input: {
    suffix: string;
    pickupDate: Date | null;
    deliveryDate: Date | null;
    createdAt: Date;
  }) {
    const orderId = `${run}_order_${input.suffix}`;
    const loadId = `${run}_load_${input.suffix}`;
    await scoped(async (tx) => {
      await tx.order.create({
        data: {
          id: orderId,
          orgId,
          customerName: "Business-day fixture",
          origin: "Dallas, TX",
          destination: "Austin, TX",
          allocationStatus: "Confirmed",
        },
      });
      await tx.orderFinancials.create({
        data: {
          id: `${orderId}_financials`,
          orgId,
          orderId,
          grossRate: 10_000,
        },
      });
      await tx.load.create({
        data: {
          id: loadId,
          orgId,
          orderId,
          driverId,
          loadNumber: input.suffix,
          origin: "Dallas, TX",
          destination: "Austin, TX",
          customerName: "Business-day fixture",
          status: "Delivered",
          pickupDate: input.pickupDate,
          deliveryDate: input.deliveryDate,
          createdAt: input.createdAt,
        },
      });
      await tx.loadCompensation.create({
        data: {
          id: `${loadId}_compensation`,
          orgId,
          orderId,
          loadId,
          allocatedGrossCents: 10_000,
          driverPayCents: 3_000,
          netProfitCents: 7_000,
          allocationStatus: "Confirmed",
        },
      });
    });
    return loadId;
  }

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: databaseUrl, max: 4 });
    prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
    await prisma.organization.create({ data: { id: orgId, name: orgId } });
    await scoped((tx) => tx.driver.create({
      data: { id: driverId, orgId, name: "Business-day Driver" },
    }).then(() => undefined));
  });

  afterAll(async () => {
    if (!prisma) return;
    await prisma.organization.delete({ where: { id: orgId } }).catch(() => {});
    await prisma.$disconnect();
    await pool.end();
  });

  it("keeps semantic load dates in their UTC date-day while applying New York bounds only to timestamp fallbacks", async () => {
    const semanticStart = await createDeliveredLoad({
      suffix: "semantic_start",
      pickupDate: new Date("2026-08-01T00:00:00.000Z"),
      deliveryDate: new Date("2026-08-03T00:00:00.000Z"),
      createdAt: new Date("2026-07-20T12:00:00.000Z"),
    });
    await createDeliveredLoad({
      suffix: "semantic_after_end",
      pickupDate: new Date("2026-08-08T00:00:00.000Z"),
      deliveryDate: new Date("2026-08-08T00:00:00.000Z"),
      createdAt: new Date("2026-07-20T12:00:00.000Z"),
    });
    const deliveryFallbackStart = await createDeliveredLoad({
      suffix: "delivery_fallback_start",
      pickupDate: null,
      deliveryDate: new Date("2026-08-01T00:00:00.000Z"),
      createdAt: new Date("2026-07-20T12:00:00.000Z"),
    });
    await createDeliveredLoad({
      suffix: "delivery_fallback_after_end",
      pickupDate: null,
      deliveryDate: new Date("2026-08-08T00:00:00.000Z"),
      createdAt: new Date("2026-07-20T12:00:00.000Z"),
    });
    const lateEveningFallback = await createDeliveredLoad({
      suffix: "late_evening_fallback",
      pickupDate: null,
      deliveryDate: null,
      createdAt: new Date("2026-08-08T02:00:00.000Z"),
    });
    await createDeliveredLoad({
      suffix: "next_business_day",
      pickupDate: null,
      deliveryDate: null,
      createdAt: new Date("2026-08-08T04:00:00.000Z"),
    });
    const autoStampedLateDelivery = await createDeliveredLoad({
      suffix: "auto_stamped_late_delivery",
      pickupDate: null,
      deliveryDate: new Date("2026-08-08T02:38:35.000Z"),
      createdAt: new Date("2026-07-20T12:00:00.000Z"),
    });

    const instantPeriod = settlementEligibilityPeriod("2026-08-01", "2026-08-07")!;
    const collect = (eligibilityBasis: "pickupDate" | "deliveryDate") => scoped((tx) =>
      collectDeliveredLoadPay(
        orgId,
        driverId,
        new Date("2026-08-01T00:00:00.000Z"),
        new Date("2026-08-07T23:59:59.999Z"),
        tx,
        eligibilityBasis,
        false,
        instantPeriod
      )
    );
    const expected = [
      semanticStart,
      deliveryFallbackStart,
      lateEveningFallback,
      autoStampedLateDelivery,
    ].sort();

    expect((await collect("pickupDate")).map(({ loadId }) => loadId).sort()).toEqual(expected);
    expect((await collect("deliveryDate")).map(({ loadId }) => loadId).sort()).toEqual(expected);
  });
});
