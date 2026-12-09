import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import prisma from "@/lib/db";
import { withOrg } from "@/lib/with-org";
import { assignFactor } from "@/lib/factoring/assign";

const OWNER_URL = process.env.DATABASE_URL;
const APP_URL = process.env.RLS_APP_DATABASE_URL;
const run = `acc5_${process.pid}_${Date.now()}_${randomUUID().slice(0, 8)}`;
const ids = {
  orgA: `${run}_org_a`,
  orgB: `${run}_org_b`,
  loadA: `${run}_load_a`,
  finA: `${run}_fin_a`,
  factorA: `${run}_factor_a`,
  factorA2: `${run}_factor_a2`,
  factorB: `${run}_factor_b`,
  factorRace: `${run}_factor_race`,
};
const actor = {
  orgId: ids.orgA,
  userId: `${run}_user`,
  email: "acc5-gate@example.com",
  role: "accountant",
};

async function errorCode(runQuery: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await runQuery();
    return undefined;
  } catch (error) {
    return (error as { code?: string }).code;
  }
}

describe.skipIf(!OWNER_URL || !APP_URL)("ACC-5 factoring on production-major PostgreSQL", () => {
  let owner: pg.Pool;
  let app: pg.Pool;
  // Production-major gate (C-66): the RESTRICT SQLSTATE and ACL behaviour this
  // suite pins are PostgreSQL 18's. On any other major every case SKIPS
  // loudly (visible in the run summary) instead of failing or silently
  // passing; CI's postgres:18 service is where it must be green.
  let pgMajor = 0;
  const requirePg18 = (ctx: { skip: () => void }) => { if (pgMajor !== 18) ctx.skip(); };

  beforeAll(async () => {
    owner = new pg.Pool({ connectionString: OWNER_URL, max: 4 });
    app = new pg.Pool({ connectionString: APP_URL, max: 4 });
    const version = await owner.query<{ major: number }>(
      `SELECT current_setting('server_version_num')::int / 10000 AS major`,
    );
    pgMajor = version.rows[0].major;
    await owner.query(
      `INSERT INTO "Organization" (id,name,"updatedAt")
       VALUES ($1,'ACC-5 org A',now()),($2,'ACC-5 org B',now())`,
      [ids.orgA, ids.orgB],
    );
    await owner.query(
      `INSERT INTO "Load"
         (id,"orgId",origin,destination,"customerName","loadNumber","paymentMethod","updatedAt")
       VALUES ($1,$2,'Dallas, TX','Austin, TX','ACC-5 Broker',$1,'BILL',now())`,
      [ids.loadA, ids.orgA],
    );
    await owner.query(
      `INSERT INTO "Financials"
         (id,"orgId","loadId","grossRate","driverPay","netProfit","invoiceStatus","invoiceNumber")
       VALUES ($1,$2,$3,100000,70000,30000,'Invoiced',$4)`,
      [ids.finA, ids.orgA, ids.loadA, `INV-${run}`],
    );
    await owner.query(
      `INSERT INTO "Factor"
         (id,"orgId",name,"remitToAddress","advanceRatePercent","feePercent","updatedAt")
       VALUES
         ($1,$2,'Active Factor','PO Box A',95,3,now()),
         ($3,$4,'Other Tenant Factor','PO Box B',90,4,now()),
         ($5,$2,'Race Factor','PO Box R',92,2.5,now())`,
      [ids.factorA, ids.orgA, ids.factorB, ids.orgB, ids.factorRace],
    );
  });

  afterAll(async () => {
    if (owner) {
      const cleanup = await owner.connect();
      try {
        await cleanup.query("BEGIN");
        // The Organization cascade reaches Financials. Its P6 bridge trigger
        // accepts deletion only through the same transaction-local canonical
        // marker used by governed draft cleanup.
        await cleanup.query(`SELECT set_config('app.p6_canonical_write','on',true)`);
        await cleanup.query(`DELETE FROM "Organization" WHERE id IN ($1,$2)`, [ids.orgA, ids.orgB]);
        await cleanup.query("COMMIT");
      } catch (error) {
        await cleanup.query("ROLLBACK").catch(() => undefined);
        throw error;
      } finally {
        cleanup.release();
      }
      await owner.end();
    }
    if (app) await app.end();
    await prisma.$disconnect();
  });

  it("executes partial uniqueness and both percentage CHECKs", async (ctx) => {
    requirePg18(ctx);
    expect(await errorCode(() => owner.query(
      `INSERT INTO "Factor" (id,"orgId",name,"updatedAt") VALUES ($1,$2,'Active Factor',now())`,
      [ids.factorA2, ids.orgA],
    ))).toBe("23505");

    await owner.query(`UPDATE "Factor" SET "archivedAt"=now() WHERE id=$1`, [ids.factorA]);
    await owner.query(
      `INSERT INTO "Factor" (id,"orgId",name,"updatedAt") VALUES ($1,$2,'Active Factor',now())`,
      [ids.factorA2, ids.orgA],
    );
    expect(await errorCode(() => owner.query(
      `INSERT INTO "Factor" (id,"orgId",name,"feePercent","updatedAt") VALUES ($1,$2,'Bad Fee',-0.01,now())`,
      [`${run}_bad_fee`, ids.orgA],
    ))).toBe("23514");
    expect(await errorCode(() => owner.query(
      `INSERT INTO "Factor" (id,"orgId",name,"advanceRatePercent","updatedAt") VALUES ($1,$2,'Bad Advance',100.01,now())`,
      [`${run}_bad_advance`, ids.orgA],
    ))).toBe("23514");
  });

  it("enforces the composite tenant FK and PostgreSQL 18 RESTRICT SQLSTATE", async (ctx) => {
    requirePg18(ctx);
    expect(await errorCode(() => owner.query(
      `UPDATE "Financials" SET "assignedFactorId"=$1 WHERE id=$2`,
      [ids.factorB, ids.finA],
    ))).toBe("23503");
    await owner.query(
      `UPDATE "Financials" SET "assignedFactorId"=$1 WHERE id=$2`,
      [ids.factorA2, ids.finA],
    );
    expect(await errorCode(() => owner.query(
      `DELETE FROM "Factor" WHERE id=$1`,
      [ids.factorA2],
    ))).toBe("23001");
  });

  it("forces tenant RLS and grants rls_app no DELETE authority", async (ctx) => {
    requirePg18(ctx);
    const acl = await owner.query<{ select_ok: boolean; write_ok: boolean; delete_ok: boolean }>(`
      SELECT
        has_table_privilege('rls_app','public."Factor"','SELECT') AS select_ok,
        has_table_privilege('rls_app','public."Factor"','INSERT,UPDATE') AS write_ok,
        has_table_privilege('rls_app','public."Factor"','DELETE') AS delete_ok
    `);
    expect(acl.rows[0]).toEqual({ select_ok: true, write_ok: true, delete_ok: false });
    const client = await app.connect();
    try {
      await client.query(`SELECT set_config('app.current_org',$1,false)`, [ids.orgA]);
      const visible = await client.query<{ orgId: string }>(
        `SELECT "orgId" FROM "Factor" ORDER BY id`,
      );
      expect(new Set(visible.rows.map((row) => row.orgId))).toEqual(new Set([ids.orgA]));
      expect(await errorCode(() => client.query(
        `INSERT INTO "Factor" (id,"orgId",name,"updatedAt") VALUES ($1,$2,'Foreign',now())`,
        [`${run}_foreign`, ids.orgB],
      ))).toBe("42501");
      expect(await errorCode(() => client.query(
        `DELETE FROM "Factor" WHERE id=$1`,
        [ids.factorA2],
      ))).toBe("42501");
    } finally {
      client.release();
    }
  });

  it("serializes concurrent assignment writers and critically audits both commits", async (ctx) => {
    requirePg18(ctx);
    await owner.query(
      `UPDATE "Financials" SET "assignedFactorId"=NULL WHERE id=$1`,
      [ids.finA],
    );
    const runAssignment = (factorId: string) => withOrg(ids.orgA, (tx) =>
      assignFactor(tx, ids.orgA, ids.finA, factorId, {
        actor,
        route: "DB gate",
      }),
    );
    await Promise.all([
      runAssignment(ids.factorA2),
      runAssignment(ids.factorRace),
    ]);
    const final = await owner.query<{ assignedFactorId: string | null }>(
      `SELECT "assignedFactorId" FROM "Financials" WHERE id=$1`,
      [ids.finA],
    );
    expect([ids.factorA2, ids.factorRace]).toContain(final.rows[0].assignedFactorId);
    const audits = await owner.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM "AuditLog"
       WHERE "orgId"=$1 AND action='invoice.factor.assign' AND "entityId"=$2`,
      [ids.orgA, ids.finA],
    );
    expect(audits.rows[0].count).toBe(2);
  });
});
