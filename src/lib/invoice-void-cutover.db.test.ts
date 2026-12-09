/** Runs before activation on a fresh disposable database in CI. */
import { randomUUID } from "node:crypto";
import pg from "pg";
import { expect, it } from "vitest";

it.skipIf(process.env.INVOICE_VOID_UNACTIVATED_TEST !== "1")("keeps the expanded schema compatible and voids disabled until owner activation", async () => {
  const url = process.env.TEST_DATABASE_URL!;
  expect(["localhost", "127.0.0.1"]).toContain(new URL(url).hostname);
  const owner = new pg.Client({ connectionString: url });
  const app = new pg.Client({ connectionString: process.env.RLS_APP_DATABASE_URL });
  await owner.connect();
  await app.connect();
  const id = `void_compat_${randomUUID()}`;
  try {
    expect((await app.query('SELECT public.invoice_void_writes_enabled() AS enabled')).rows).toEqual([{ enabled: false }]);
    await owner.query('BEGIN');
    await owner.query(`INSERT INTO "Organization" (id,name,"updatedAt") VALUES ($1,'Synthetic compatibility',now())`, [id]);
    await owner.query(`INSERT INTO "Load" (id,"orgId",origin,destination,"customerName","updatedAt") VALUES ($1,$1,'A','B','Synthetic',now())`, [id]);
    await owner.query(`INSERT INTO "Financials" (id,"orgId","loadId","grossRate","driverPay","netProfit","invoiceStatus","invoiceNumber") VALUES ($1,$1,$1,10000,0,10000,'Sent','OLD-1')`, [id]);
    // Projection and routine writes used by the old schema still work.
    expect((await owner.query(`SELECT "grossRate","invoiceStatus","invoiceNumber" FROM "Financials" WHERE id=$1`, [id])).rows).toEqual([{ grossRate: 10000, invoiceStatus: "Sent", invoiceNumber: "OLD-1" }]);
    await owner.query(`UPDATE "Financials" SET "dueDate"='2026-10-01' WHERE id=$1`, [id]);
    await owner.query('SAVEPOINT refuse_new_void');
    await owner.query("SET LOCAL app.acc1_canonical_write='on'");
    await owner.query("SET LOCAL app.invoice_void_write='on'");
    await expect(owner.query(`UPDATE "Financials" SET "invoiceStatus"='Pending',"invoiceNumber"=NULL,"invoiceVoidedAt"=now() WHERE id=$1`, [id])).rejects.toThrow('compatible activated writer');
    await owner.query('ROLLBACK TO SAVEPOINT refuse_new_void');
    expect((await owner.query(`SELECT "invoiceNumber","invoiceVoidedAt" FROM "Financials" WHERE id=$1`, [id])).rows).toEqual([{ invoiceNumber: "OLD-1", invoiceVoidedAt: null }]);
    await owner.query('ROLLBACK');
    await app.query('BEGIN');
    await app.query("SET LOCAL app.invoice_void_activate='on'");
    await expect(app.query(`INSERT INTO "AppConfig" (id,key,value,"isSecret","updatedAt") VALUES ($1,'invoice-void:compatible-writes','enabled',true,now())`, [id])).rejects.toThrow('operator-managed');
    await app.query('ROLLBACK');
  } finally {
    await owner.query('ROLLBACK');
    await app.query('ROLLBACK');
    await owner.end();
    await app.end();
  }
});
