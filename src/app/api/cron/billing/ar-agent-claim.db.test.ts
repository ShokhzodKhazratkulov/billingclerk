import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { randomUUID } from "node:crypto";
import { withOrg } from "@/lib/with-org";
import { claimArAgentRun } from "@/lib/ar-agent/cron-claim";

/**
 * D-2026-0829-2 (C-7), third live instance found while adding
 * compliance-tx-error-swallow.test.ts: `route.ts`'s ar-agent-cron
 * per-org-per-day claim used to `create` + catch-23505 INSIDE its own
 * `withOrg` transaction — a caught unique violation still leaves the
 * transaction aborted, so any statement after the claim in the SAME
 * transaction (there was none here, which is why it "survived", but the
 * shape is identical to the compliance marker defect) would fail 25P02.
 * Fixed the same way: `createMany({ skipDuplicates: true })`.
 *
 * R2-F2: both cases below call `claimArAgentRun` (the extracted
 * `src/lib/ar-agent/cron-claim.ts` helper `route.ts` itself imports) instead
 * of re-implementing the claim inline — a regression of the route's real
 * body (back to create + catch-23505) now reds THIS file, not just the AST
 * guard. Falsify: revert `claimArAgentRun`'s body to
 * `try { await tx.notificationLog.create({ data: {...} }); return true; }
 * catch (e) { if (!isUniqueViolation(e)) throw e; return false; }` → the
 * in-tx continuation test below fails with 25P02 on the `count()` call.
 */
const URL = process.env.DATABASE_URL;
const RUN = `ar-claim-${process.pid}-${Date.now()}-${randomUUID().slice(0, 8)}`;
const ORG_ID = `org-${RUN}`;

describe.skipIf(!URL)("ar-agent-cron NotificationLog claim (D-2026-0829-2, C-7)", () => {
  let pool: pg.Pool;
  let prisma: PrismaClient;

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: URL, max: 4 });
    prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
    await pool.query(
      `INSERT INTO "Organization" ("id","name","createdAt","updatedAt") VALUES ($1,$2,now(),now())`,
      [ORG_ID, `AR claim ${RUN}`]
    );
  });

  afterAll(async () => {
    await prisma.$disconnect();
    await pool?.end();
  });

  it("a duplicate claim inside an open transaction does not abort it — a later statement in the SAME transaction still succeeds", async () => {
    const dedupeKey = "2026-08-29";
    // Pre-fix (plain create + catch-23505), the second claim's caught error
    // would leave the transaction ABORTED: the count() below would fail
    // with 25P02 instead of succeeding.
    const [first, countAfter] = await prisma.$transaction(async (tx) => {
      const r1 = await claimArAgentRun(tx, ORG_ID, dedupeKey);
      const r2 = await claimArAgentRun(tx, ORG_ID, dedupeKey);
      expect(r2).toBe(false); // duplicate, same tx
      const count = await tx.notificationLog.count({ where: { orgId: ORG_ID, kind: "ar-agent-cron" } });
      return [r1, count];
    });
    expect(first).toBe(true);
    expect(countAfter).toBe(1);
  });

  it("claimArAgentRun (via withOrg, the route's own call shape) is exactly-once per (org, kind, dedupeKey) across separate transactions", async () => {
    const dedupeKey = "2026-08-30";
    const claimOnce = (key: string) => withOrg(ORG_ID, (tx) => claimArAgentRun(tx, ORG_ID, key));
    expect(await claimOnce(dedupeKey)).toBe(true);
    expect(await claimOnce(dedupeKey)).toBe(false);
  });
});
