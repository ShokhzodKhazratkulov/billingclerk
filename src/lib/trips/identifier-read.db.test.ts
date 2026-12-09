import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient, type Prisma } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";

vi.mock("server-only", () => ({}));

import { readTripDetail } from "./read";

const databaseUrl = process.env.TEST_DATABASE_URL ?? (
  process.env.RUN_LIVE_DB_TESTS === "1" ? process.env.DATABASE_URL : undefined
);
const run = `trip_identifier_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
const orgA = `${run}_org_a`;
const orgB = `${run}_org_b`;
/** The SAME human code in both orgs — Trip numbers are per-tenant sequences. */
const sharedCode = "TRIP-000002";

describe.skipIf(!databaseUrl)("Trip deep-link identifiers against PostgreSQL", () => {
  let pool: pg.Pool;
  let prisma: PrismaClient;
  let tripAId = "";
  let tripBId = "";

  function inOrg<T>(orgId: string, work: (tx: Prisma.TransactionClient) => Promise<T>) {
    return prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${orgId}, true)`;
      return work(tx);
    }, { timeout: 20_000, maxWait: 15_000 });
  }

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: databaseUrl, max: 4 });
    prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
    await inOrg(orgA, async (tx) => {
      await tx.organization.create({ data: { id: orgA, name: orgA } });
      await tx.organization.create({ data: { id: orgB, name: orgB } });
      tripAId = (await tx.trip.create({
        data: { orgId: orgA, tripNumber: sharedCode, name: "Detroit run" },
        select: { id: true },
      })).id;
      tripBId = (await tx.trip.create({
        data: { orgId: orgB, tripNumber: sharedCode, name: "Other tenant run" },
        select: { id: true },
      })).id;
    });
  });

  afterAll(async () => {
    if (!prisma) return;
    await inOrg(orgA, (tx) => tx.organization.deleteMany({
      where: { id: { in: [orgA, orgB] } },
    })).catch(() => undefined);
    await prisma.$disconnect();
    await pool.end();
  });

  it("resolves the shared Trip code to the same detail the row id resolves", async () => {
    const byId = await inOrg(orgA, (tx) => readTripDetail(tx, orgA, tripAId));
    const byCode = await inOrg(orgA, (tx) => readTripDetail(tx, orgA, sharedCode));
    expect(byId?.id).toBe(tripAId);
    expect(byCode).toEqual(byId);
    expect(byCode?.tripNumber).toBe(sharedCode);
  });

  it("404s an unknown code rather than matching a neighbouring Trip", async () => {
    await expect(inOrg(orgA, (tx) => readTripDetail(tx, orgA, "TRIP-999999")))
      .resolves.toBeNull();
  });

  it("never resolves another tenant's identical code or row id", async () => {
    // org B holds its own TRIP-000002; each tenant resolves ONLY its own row,
    // and org A cannot reach org B's Trip by code or by row id.
    expect(tripBId).not.toBe(tripAId);
    const fromB = await inOrg(orgB, (tx) => readTripDetail(tx, orgB, sharedCode));
    expect(fromB?.id).toBe(tripBId);
    await expect(inOrg(orgA, (tx) => readTripDetail(tx, orgA, sharedCode)))
      .resolves.toMatchObject({ id: tripAId });
    await expect(inOrg(orgA, (tx) => readTripDetail(tx, orgA, tripBId)))
      .resolves.toBeNull();
  });
});
