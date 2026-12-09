import { describe, it, expect, beforeAll, afterAll } from "vitest";
import pg from "pg";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import { logAction } from "./audit";
import type { OrgSession } from "./require-auth";

/**
 * D-2026-0804-1 (defect class C-7) — the regression net for the single most
 * dangerous behaviour in this file.
 *
 * `logAction` is fail-open by design and is called at 116 sites, EVERY one of
 * which correctly passes its route's transaction client. That combination used
 * to be a silent-data-loss bug: a failed audit insert leaves the whole
 * PostgreSQL transaction aborted, the eventual COMMIT is answered with ROLLBACK
 * **and no error**, and `prisma.$transaction` resolves with the callback's
 * return value. The caller's money write was discarded while every layer above
 * reported success — an operator saw "Mark paid" succeed on an invoice that was
 * never booked.
 *
 * These tests need a REAL database because the defect lives in PostgreSQL
 * transaction semantics: a mocked `tx` cannot abort, so a mock-based test would
 * pass against the broken code and prove nothing. They follow the repository's
 * live-DB convention (rls-behavior.test.ts): skip cleanly when no database is
 * configured so a DB-less developer or pipeline is never blocked.
 *
 * NEGATIVE CONTROL for whoever edits audit.ts next: delete the SAVEPOINT /
 * ROLLBACK TO SAVEPOINT handling and "the caller's write survives a failing
 * audit insert" must go RED. If it stays green, this test has stopped testing
 * the thing it is named for.
 */
const DB_URL = process.env.DATABASE_URL;

const ORG_ID = "audit_tx_test_org";
const actor: OrgSession = {
  orgId: ORG_ID,
  userId: "user_audit_tx_test",
  email: "audit-tx@test.local",
  role: "owner",
};

describe.skipIf(!DB_URL)("logAction inside a caller transaction (D-2026-0804-1)", () => {
  let pool: pg.Pool;
  let prisma: PrismaClient;

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: DB_URL });
    prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
    await prisma.$executeRawUnsafe(
      `INSERT INTO "Organization"(id,name,"createdAt","updatedAt")
       VALUES ($1,'Audit Tx Test',now(),now()) ON CONFLICT (id) DO NOTHING`,
      ORG_ID
    );
  });

  afterAll(async () => {
    await prisma.$executeRawUnsafe(`DELETE FROM "AuditLog" WHERE "orgId" = $1`, ORG_ID);
    await prisma.$executeRawUnsafe(`DELETE FROM "AgentRun" WHERE "orgId" = $1`, ORG_ID);
    await prisma.$executeRawUnsafe(`DELETE FROM "Organization" WHERE id = $1`, ORG_ID);
    await prisma.$disconnect();
    await pool.end();
  });

  /** A caller write standing in for the money write, in a table Phase 1 owns. */
  async function callerWrite(tx: Parameters<typeof logAction>[2], id: string) {
    await tx.$executeRawUnsafe(
      `INSERT INTO "AgentRun"(id,"orgId",agent,trigger,status,"startedAt","updatedAt")
       VALUES ($1,$2,'money','manual','Running',now(),now())`,
      id,
      ORG_ID
    );
  }

  async function callerWritePersisted(id: string): Promise<boolean> {
    const rows = await prisma.$queryRawUnsafe<{ n: number }[]>(
      `SELECT count(*)::int AS n FROM "AgentRun" WHERE id = $1`,
      id
    );
    return rows[0].n === 1;
  }

  it("writes the audit row and preserves the caller's write on the happy path", async () => {
    const id = "audit_tx_happy";
    const result = await prisma.$transaction(async (tx) => {
      await callerWrite(tx, id);
      await logAction(actor, { action: "test.happy", entityType: "AgentRun", entityId: id }, tx);
      return { kind: "ok" as const };
    });

    expect(result).toEqual({ kind: "ok" });
    expect(await callerWritePersisted(id)).toBe(true);

    const audit = await prisma.$queryRawUnsafe<{ n: number }[]>(
      `SELECT count(*)::int AS n FROM "AuditLog" WHERE "orgId" = $1 AND action = 'test.happy'`,
      ORG_ID
    );
    expect(audit[0].n).toBe(1);
  });

  it("preserves the caller's write when the audit insert FAILS (the D-2026-0804-1 defect)", async () => {
    const id = "audit_tx_failing";
    // Force the audit insert to fail the same way an RLS rejection or a
    // constraint violation would: a foreign key the row cannot satisfy.
    const orphanActor: OrgSession = { ...actor, orgId: "no_such_org_at_all" };

    const result = await prisma.$transaction(async (tx) => {
      await callerWrite(tx, id);
      await logAction(orphanActor, { action: "test.failing", entityType: "AgentRun" }, tx);
      return { kind: "ok" as const };
    });

    // Fail-open holds: the caller neither saw nor suffered the audit failure.
    expect(result).toEqual({ kind: "ok" });
    // THE REGRESSION: before the savepoint, this was false — the caller's write
    // was silently rolled back while the caller was told it had succeeded.
    expect(await callerWritePersisted(id)).toBe(true);
  });

  it("leaves the transaction usable for further writes after a failed audit insert", async () => {
    const first = "audit_tx_before";
    const second = "audit_tx_after";
    const orphanActor: OrgSession = { ...actor, orgId: "no_such_org_at_all" };

    await prisma.$transaction(async (tx) => {
      await callerWrite(tx, first);
      await logAction(orphanActor, { action: "test.mid", entityType: "AgentRun" }, tx);
      // Without ROLLBACK TO SAVEPOINT this throws 25P02 (transaction aborted):
      // a failed audit row would take every SUBSEQUENT statement with it too.
      await callerWrite(tx, second);
      return null;
    });

    expect(await callerWritePersisted(first)).toBe(true);
    expect(await callerWritePersisted(second)).toBe(true);
  });

  it("still records audit rows for later calls after one call has failed", async () => {
    const id = "audit_tx_recovered";
    const orphanActor: OrgSession = { ...actor, orgId: "no_such_org_at_all" };

    await prisma.$transaction(async (tx) => {
      await callerWrite(tx, id);
      await logAction(orphanActor, { action: "test.doomed", entityType: "AgentRun" }, tx);
      await logAction(actor, { action: "test.recovered", entityType: "AgentRun", entityId: id }, tx);
      return null;
    });

    const rows = await prisma.$queryRawUnsafe<{ action: string }[]>(
      `SELECT action FROM "AuditLog" WHERE "orgId" = $1 AND action IN ('test.doomed','test.recovered')`,
      ORG_ID
    );
    // The doomed row is genuinely gone (fail-open), but the transaction
    // recovered and the following audit row committed normally.
    expect(rows.map((r) => r.action)).toEqual(["test.recovered"]);
  });
});
