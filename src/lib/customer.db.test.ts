import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { randomUUID } from "node:crypto";
import { resolveCustomerId, type Db } from "@/lib/customer";

/**
 * R1-F2/R2-F1(iv) (D-2026-0829-2, C-7, fourth instance): `resolveCustomerId`'s
 * create-race recovery ran inside the CALLER's open withOrg tx with no
 * SAVEPOINT — a caught unique violation left that transaction ABORTED, so
 * the documented "loser re-reads the winner's row" recovery could never
 * execute (the re-read itself would 25P02). Fixed with the house SAVEPOINT
 * pattern (`pipeline-alarms.ts#fireAlarm`).
 *
 * Through a real db.customer table (not mocked) via its own PrismaClient
 * (compliance-restore.db.test.ts's convention), so the SAVEPOINT/ROLLBACK TO
 * raw statements hit a real Postgres connection.
 */
const URL = process.env.DATABASE_URL;
const RUN = `customer-${process.pid}-${Date.now()}-${randomUUID().slice(0, 8)}`;
const ORG_ID = `org-${RUN}`;

describe.skipIf(!URL)("resolveCustomerId in-tx create race (R1-F2/R2-F1(iv), D-2026-0829-2, C-7)", () => {
  let pool: pg.Pool;
  let prisma: PrismaClient;

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: URL, max: 4 });
    prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
    await pool.query(
      `INSERT INTO "Organization" ("id","name","createdAt","updatedAt") VALUES ($1,$2,now(),now())`,
      [ORG_ID, `Customer ${RUN}`]
    );
  });

  afterAll(async () => {
    await prisma.$disconnect();
    await pool?.end();
  });

  it("a lost create race (findUnique stubbed to null, real create 23505s) resolves to the WINNER's row, and a later statement in the SAME tx still succeeds", async () => {
    const existing = await prisma.customer.create({
      data: { orgId: ORG_ID, name: "X", paymentTerms: "Net 30" },
      select: { id: true, status: true },
    });

    const [resolved, countAfter] = await prisma.$transaction(async (tx) => {
      // Reproduces the loser's stale pre-check read: the real `tx.customer`
      // is used for every other call (including the real `create`, which
      // therefore hits the real unique index and 23505s, and the real
      // `findUniqueOrThrow` recovery read) — only `findUnique` is stubbed.
      const stubbed = {
        ...tx,
        customer: { ...tx.customer, findUnique: async () => null },
      } as unknown as Db;

      const result = await resolveCustomerId(ORG_ID, "X", stubbed);
      // Pre-fix (no SAVEPOINT), the create's caught 23505 leaves this tx
      // ABORTED — the count() below would reject with 25P02 instead of
      // returning a real count.
      const count = await tx.customer.count({ where: { orgId: ORG_ID, name: "X" } });
      return [result, count];
    });

    expect(resolved).toEqual({ id: existing.id, status: existing.status });
    expect(countAfter).toBe(1); // no duplicate row was ever committed
  });

  it("a plain second call for an existing customer returns the same id — no create, no duplicate", async () => {
    const existing = await prisma.customer.create({
      data: { orgId: ORG_ID, name: "Y", paymentTerms: "Net 30" },
      select: { id: true, status: true },
    });

    const result = await prisma.$transaction((tx) => resolveCustomerId(ORG_ID, "Y", tx));
    expect(result).toEqual({ id: existing.id, status: existing.status });

    const count = await prisma.customer.count({ where: { orgId: ORG_ID, name: "Y" } });
    expect(count).toBe(1);
  });
});
