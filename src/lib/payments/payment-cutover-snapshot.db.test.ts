import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import pg from "pg";
import { isLocalDisposableDatabase } from "@/lib/payments/payment-cutover.db.fixture";

const OWNER_BASE = process.env.TEST_DATABASE_URL;
const RUN = isLocalDisposableDatabase(OWNER_BASE);

describe.skipIf(!RUN)("ACC-1 migration snapshot membership (PostgreSQL 18)", () => {
  it("holds one materialized source set while a null cache becomes paid", async () => {
    const suffix = `${process.pid}_${randomUUID().replaceAll("-", "").slice(0, 10)}`;
    const orgId = `acc1_snapshot_org_${suffix}`;
    const loadId = `acc1_snapshot_load_${suffix}`;
    const financialsId = `acc1_snapshot_fin_${suffix}`;
    const snapshot = new pg.Client({
      connectionString: OWNER_BASE,
      application_name: "acc1_snapshot_reader",
    });
    const legacyWriter = new pg.Client({
      connectionString: OWNER_BASE,
      application_name: "acc1_snapshot_writer",
    });
    await snapshot.connect();
    await legacyWriter.connect();
    try {
      await snapshot.query(
        `INSERT INTO "Organization"(id,name,"createdAt","updatedAt")
         VALUES ($1,'ACC-1 snapshot',now(),now())`,
        [orgId],
      );
      await snapshot.query(
        `INSERT INTO "Load"
          (id,"orgId",status,origin,destination,"customerName","loadNumber",
           "paymentMethod","createdAt","updatedAt")
         VALUES ($1,$2,'Delivered','A','B','Snapshot',$1,'BILL',now(),now())`,
        [loadId, orgId],
      );
      await snapshot.query(
        `INSERT INTO "Financials"
          (id,"orgId","loadId","invoiceStatus","grossRate","driverPay","netProfit")
         VALUES ($1,$2,$3,'Sent',10000,7000,3000)`,
        [financialsId, orgId, loadId],
      );

      await snapshot.query("BEGIN");
      await snapshot.query("SELECT set_config('app.acc1_reconcile','on',true)");
      await snapshot.query(
        `CREATE TEMP TABLE acc1_snapshot_source (
           id text NOT NULL,
           "orgId" text NOT NULL,
           "paidAmountCents" integer NOT NULL,
           PRIMARY KEY ("orgId",id)
         ) ON COMMIT DROP`,
      );
      const locked = await snapshot.query(
        `INSERT INTO acc1_snapshot_source (id,"orgId","paidAmountCents")
         SELECT id,"orgId","paidAmountCents" FROM "Financials"
          WHERE "orgId"=$1 AND "paidAmountCents" IS NOT NULL
          ORDER BY "orgId",id FOR UPDATE`,
        [orgId],
      );
      expect(locked.rowCount).toBe(0);

      await legacyWriter.query("BEGIN");
      await legacyWriter.query("SELECT set_config('app.acc1_reconcile','on',true)");
      await legacyWriter.query(
        `UPDATE "Financials"
            SET "paidAmountCents"=5000,"paidDate"=now()
          WHERE id=$1 AND "orgId"=$2`,
        [financialsId, orgId],
      );
      await legacyWriter.query("COMMIT");

      const rescan = await snapshot.query<{ count: number }>(
        `SELECT count(*)::int AS count FROM acc1_snapshot_source`,
      );
      expect(rescan.rows[0]?.count).toBe(0);
      await snapshot.query("ROLLBACK");
    } finally {
      await snapshot.query("ROLLBACK").catch(() => undefined);
      await legacyWriter.query("ROLLBACK").catch(() => undefined);
      await snapshot.query("BEGIN").catch(() => undefined);
      await snapshot.query("SELECT set_config('app.acc1_reconcile','on',true)").catch(() => undefined);
      await snapshot.query(`DELETE FROM "Financials" WHERE "orgId"=$1`, [orgId]).catch(() => undefined);
      await snapshot.query(`DELETE FROM "Load" WHERE "orgId"=$1`, [orgId]).catch(() => undefined);
      await snapshot.query(`DELETE FROM "Organization" WHERE id=$1`, [orgId]).catch(() => undefined);
      await snapshot.query("COMMIT").catch(() => undefined);
      await legacyWriter.end().catch(() => undefined);
      await snapshot.end().catch(() => undefined);
    }
  }, 30_000);
});
