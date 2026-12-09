import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";

vi.mock("server-only", () => ({}));

import { readTripPilotSummary } from "@/lib/trips/pilot";
import {
  TripOperationsDisabledError,
  requireTripWritesEnabledTx,
  updateTripSettingsTx,
} from "@/lib/trips/settings";

const databaseUrl = process.env.TEST_DATABASE_URL ?? (
  process.env.RUN_LIVE_DB_TESTS === "1" ? process.env.DATABASE_URL : undefined
);
const run = `trip_pilot_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
const orgId = `${run}_org`;

describe.skipIf(!databaseUrl)("Trip rollout controls against PostgreSQL", () => {
  let pool: pg.Pool;
  let prisma: PrismaClient;

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: databaseUrl, max: 4 });
    prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
    await prisma.organization.create({ data: { id: orgId, name: orgId } });
  });

  afterAll(async () => {
    if (!prisma) return;
    await prisma.organization.delete({ where: { id: orgId } }).catch(() => {});
    await prisma.$disconnect();
    await pool.end();
  });

  it("defaults dark, persists independent settings, and refuses later writes after disable returns", async () => {
    await expect(prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${orgId}, true)`;
      return requireTripWritesEnabledTx(tx, orgId);
    })).rejects.toBeInstanceOf(TripOperationsDisabledError);

    const enabled = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${orgId}, true)`;
      return updateTripSettingsTx(tx, orgId, {
        tripsEnabled: true,
        fleetAssetsEnabled: true,
        defaultOperationsView: "trips",
        capacityOverrideRoles: ["owner", "dispatcher"],
        requirePtiForRelease: true,
      });
    });
    expect(enabled.after).toMatchObject({
      tripsEnabled: true,
      fleetAssetsEnabled: true,
      defaultOperationsView: "trips",
      capacityOverrideRoles: ["owner", "dispatcher"],
      requirePtiForRelease: true,
    });

    let releaseWriter: (() => void) | undefined;
    let writerLocked: (() => void) | undefined;
    const holdWriter = new Promise<void>((resolve) => { releaseWriter = resolve; });
    const hasWriterLock = new Promise<void>((resolve) => { writerLocked = resolve; });
    const writer = prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${orgId}, true)`;
      await requireTripWritesEnabledTx(tx, orgId);
      writerLocked?.();
      await holdWriter;
      return "committed";
    }, { timeout: 10_000 });
    await hasWriterLock;

    let disableFinished = false;
    const disable = prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${orgId}, true)`;
      return updateTripSettingsTx(tx, orgId, { tripsEnabled: false });
    }, { timeout: 10_000 }).then((result) => {
      disableFinished = true;
      return result;
    });
    await new Promise((resolve) => setTimeout(resolve, 75));
    expect(disableFinished).toBe(false);
    releaseWriter?.();
    await expect(writer).resolves.toBe("committed");
    await expect(disable).resolves.toMatchObject({ after: { tripsEnabled: false } });

    await expect(prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${orgId}, true)`;
      return requireTripWritesEnabledTx(tx, orgId);
    })).rejects.toBeInstanceOf(TripOperationsDisabledError);
  });

  it("deduplicates pilot events and reports the fixed 28-day collection window", async () => {
    const now = new Date("2026-08-21T12:00:00.000Z");
    const result = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${orgId}, true)`;
      const first = await tx.tripPilotEvent.createMany({
        data: [{ id: `${run}_event_row`, orgId, userId: `${run}_user`, eventId: `${run}_event`, surface: "TripBoard", createdAt: now }],
        skipDuplicates: true,
      });
      const replay = await tx.tripPilotEvent.createMany({
        data: [{ id: `${run}_event_replay`, orgId, userId: `${run}_user`, eventId: `${run}_event`, surface: "TripBoard", createdAt: now }],
        skipDuplicates: true,
      });
      const secondSession = await tx.tripPilotEvent.createMany({
        data: [{ id: `${run}_event_second_session`, orgId, userId: `${run}_user`, eventId: `${run}_event_second_session`, surface: "TripBoard", createdAt: now }],
        skipDuplicates: true,
      });
      return {
        first,
        replay,
        secondSession,
        summary: await readTripPilotSummary(tx, orgId, now),
      };
    });
    expect(result.first.count).toBe(1);
    expect(result.replay.count).toBe(0);
    expect(result.secondSession.count).toBe(0);
    expect(result.summary).toMatchObject({
      status: "collecting",
      daysObserved: 1,
      medianLoadsPerTrip: null,
      adoption: null,
      tripBoardUserDays: 1,
      failures: ["no_usage"],
    });
  });

  it("declares forced tenant RLS with one policy", async () => {
    const catalog = await pool.query<{ forced: boolean; policies: number }>(`
      SELECT c.relforcerowsecurity AS forced,
             count(p.policyname)::int AS policies
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      LEFT JOIN pg_policies p ON p.schemaname = n.nspname AND p.tablename = c.relname
      WHERE n.nspname = 'public' AND c.relname = 'TripPilotEvent'
      GROUP BY c.relforcerowsecurity
    `);
    expect(catalog.rows).toEqual([{ forced: true, policies: 1 }]);
  });
});
