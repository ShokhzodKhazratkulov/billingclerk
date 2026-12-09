import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";

vi.mock("server-only", () => ({}));

import { reportCodCollection } from "@/lib/mobile/cod-server";
import type { MobileContext } from "@/lib/mobile/context";
import { lockOrderThenLoadTx } from "@/lib/p6/load-update-guard";
import { requireTripWritesEnabledTx } from "@/lib/trips/settings";

/**
 * REAL two-transaction interleaving for the COD/Trip lock cycle.
 *
 * A mocked order pin proves the sequence a single path issues; only PostgreSQL
 * can prove the two paths no longer form a cycle. T2 holds the org-wide
 * `trip-feature:<orgId>` advisory lock (what every dispatcher Trip route takes
 * first) and then reaches for the load's Order/Load rows, exactly as
 * `POST/DELETE /api/trips/[id]/loads` -> `membership.ts` does. T1 is the REAL
 * `reportCodCollection` with a Trip scope.
 *
 * Measured on postgres:16 (2026-08-25):
 *   - pre-fix (feature lock taken AFTER the rows): T1 grabs Driver/Order/Load,
 *     T2 asks for the Load row, and the server aborts one transaction with
 *     40P01 "deadlock detected".
 *   - post-fix: T1 blocks on the feature lock holding NO rows, T2 commits, T1
 *     then proceeds. Both transactions finish; no deadlock.
 */
const databaseUrl = process.env.TEST_DATABASE_URL ?? (
  process.env.RUN_LIVE_DB_TESTS === "1" ? process.env.DATABASE_URL : undefined
);
const run = `cod_lock_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
const orgId = `${run}_org`;
const driverId = `${run}_driver`;
const orderId = `${run}_order`;
const loadId = `${run}_load`;
const tripId = `${run}_trip`;

const actor = {
  userId: `${run}_user`,
  email: "driver@example.com",
  orgId,
  role: "driver",
  driverId,
} as unknown as MobileContext;

describe.skipIf(!databaseUrl)("Trip-scoped COD vs dispatcher Trip membership lock order", () => {
  let pool: pg.Pool;
  let prisma: PrismaClient;

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: databaseUrl, max: 4 });
    prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${orgId}, true)`;
      await tx.organization.create({ data: { id: orgId, name: orgId } });
      await tx.orgConfig.create({
        data: { orgId, key: "trips.enabled", value: "true", isSecret: false },
      });
      await tx.driver.create({ data: { id: driverId, orgId, name: "COD Driver" } });
      await tx.trip.create({
        data: { id: tripId, orgId, tripNumber: `${run}-1`, status: "InProgress", driverId },
      });
      await tx.order.create({
        data: { id: orderId, orgId, origin: "Detroit", destination: "Chicago", customerName: "Broker" },
      });
      await tx.load.create({
        data: {
          id: loadId,
          orgId,
          orderId,
          driverId,
          paymentMethod: "COD",
          origin: "Detroit",
          destination: "Chicago",
          customerName: "Broker",
          pickupDate: new Date("2026-08-25T00:00:00.000Z"),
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

  it("does not deadlock a driver COD report against a dispatcher Trip membership write", async () => {
    const finished: string[] = [];
    let featureLockHeld: (() => void) | undefined;
    const gateTaken = new Promise<void>((resolve) => { featureLockHeld = resolve; });

    // T2: the dispatcher shape — feature gate first, Order -> Load rows after.
    const dispatcher = prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${orgId}, true)`;
      await requireTripWritesEnabledTx(tx, orgId);
      featureLockHeld?.();
      // Give T1 time to take every row lock it is going to take before this
      // transaction asks for the same rows. Pre-fix that is Driver/Order/Load;
      // post-fix it is nothing, because T1 is parked on the feature lock.
      await new Promise((resolve) => setTimeout(resolve, 750));
      await lockOrderThenLoadTx(tx, orgId, loadId, orderId);
      finished.push("dispatcher");
      return "dispatcher-committed";
    }, { timeout: 30_000 });

    await gateTaken;
    // T1: the real driver COD write, Trip-scoped. The scope check runs after
    // every lock, so `scope_conflict` still proves both lock steps executed.
    const codReport = prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${orgId}, true)`;
      const result = await reportCodCollection(
        actor,
        loadId,
        {
          requestId: `${run}_cod_request`,
          amountCents: 10_000,
          outcome: "full",
          collectedOn: "2026-08-25",
          tripScope: { tripId, stopId: `${run}_stop`, movementId: `${run}_movement` },
        },
        {},
        tx,
        new Date("2026-08-25T12:00:00.000Z")
      );
      finished.push("cod");
      return result;
    }, { timeout: 30_000 });

    const [dispatcherOutcome, codOutcome] = await Promise.all([dispatcher, codReport]);

    expect(dispatcherOutcome).toBe("dispatcher-committed");
    expect(codOutcome).toEqual({ ok: false, reason: "scope_conflict" });
    // The COD writer waited for the coarse lock instead of racing it, so the
    // dispatcher transaction is the one that finished first.
    expect(finished).toEqual(["dispatcher", "cod"]);
  }, 60_000);
});
