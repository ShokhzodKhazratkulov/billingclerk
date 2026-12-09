import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";

const URL = process.env.DATABASE_URL;
const APP_URL = process.env.RLS_APP_DATABASE_URL;
const RUN = `acc6_${process.pid}_${Date.now()}_${randomUUID().slice(0, 8)}`;
const ids = {
  orgA: `${RUN}_org_a`,
  orgB: `${RUN}_org_b`,
  customerA: `${RUN}_customer_a`,
  customerB: `${RUN}_customer_b`,
  orderA: `${RUN}_order_a`,
  orderB: `${RUN}_order_b`,
  loadA: `${RUN}_load_a`,
  loadA2: `${RUN}_load_a_2`,
  loadB: `${RUN}_load_b`,
  finA: `${RUN}_fin_a`,
  finB: `${RUN}_fin_b`,
  orderFinA: `${RUN}_order_fin_a`,
  orderFinB: `${RUN}_order_fin_b`,
  vehicleA: `${RUN}_vehicle_a`,
  otherVehicleA: `${RUN}_vehicle_a_2`,
  accessorialA: `${RUN}_accessorial_a`,
  accessorialA2: `${RUN}_accessorial_a_2`,
};

async function setOrg(client: pg.PoolClient, orgId: string): Promise<void> {
  await client.query(`SELECT set_config('app.current_org',$1,false)`, [orgId]);
}

describe.skipIf(!URL || !APP_URL)("ACC-6 ledger authority on PostgreSQL 18", () => {
  let owner: pg.Pool;
  let app: pg.Pool;

  beforeAll(async () => {
    owner = new pg.Pool({ connectionString: URL, max: 4 });
    app = new pg.Pool({ connectionString: APP_URL, max: 4 });

    await owner.query(
      `INSERT INTO "Organization" (id,name,"updatedAt")
       VALUES ($1,'ACC-6 A',now()),($2,'ACC-6 B',now())`,
      [ids.orgA, ids.orgB],
    );
    await owner.query(
      `INSERT INTO "Customer" (id,"orgId",name,"updatedAt")
       VALUES ($1,$2,'Broker A',now()),($3,$4,'Broker B',now())`,
      [ids.customerA, ids.orgA, ids.customerB, ids.orgB],
    );
    await owner.query(
      `INSERT INTO "Order"
         (id,"orgId","customerName","customerId",origin,destination,"updatedAt")
       VALUES
         ($1,$2,'Broker A',$3,'Dallas, TX','Austin, TX',now()),
         ($4,$5,'Broker B',$6,'Miami, FL','Tampa, FL',now())`,
      [ids.orderA, ids.orgA, ids.customerA, ids.orderB, ids.orgB, ids.customerB],
    );
    await owner.query(
      `INSERT INTO "Load"
         (id,"orderId","orgId",origin,destination,"customerName","customerId",
          status,"loadNumber","splitSequence","updatedAt")
       VALUES
         ($1,$2,$3,'Dallas, TX','Austin, TX','Broker A',$4,'Delivered',$5,1,now()),
         ($6,$2,$3,'Dallas, TX','Austin, TX','Broker A',$4,'Delivered',$7,2,now()),
         ($8,$9,$10,'Miami, FL','Tampa, FL','Broker B',$11,'Delivered',$12,1,now())`,
      [
        ids.loadA, ids.orderA, ids.orgA, ids.customerA, `${RUN}-A1`,
        ids.loadA2, `${RUN}-A2`, ids.loadB, ids.orderB, ids.orgB,
        ids.customerB, `${RUN}-B1`,
      ],
    );
    await owner.query(
      `INSERT INTO "Financials"
         (id,"orgId","loadId","grossRate","driverPay","netProfit")
       VALUES
         ($1,$2,$3,100000,70000,30000),
         ($4,$5,$6,200000,140000,60000)`,
      [ids.finA, ids.orgA, ids.loadA, ids.finB, ids.orgB, ids.loadB],
    );
    await owner.query(
      `INSERT INTO "OrderFinancials"
         (id,"orgId","orderId","grossRate","updatedAt")
       VALUES ($1,$2,$3,100000,now()),($4,$5,$6,200000,now())
       ON CONFLICT ("orderId") DO UPDATE SET "grossRate"=EXCLUDED."grossRate"`,
      [ids.orderFinA, ids.orgA, ids.orderA, ids.orderFinB, ids.orgB, ids.orderB],
    );
    await owner.query(
      `INSERT INTO "Vehicle"
         (id,"orgId","orderId","assignedLoadId",position,source,"updatedAt")
       VALUES ($1,$2,$3,$4,1,'manual',now()),($5,$2,$3,$6,2,'manual',now())`,
      [ids.vehicleA, ids.orgA, ids.orderA, ids.loadA, ids.otherVehicleA, ids.loadA2],
    );
  });

  afterAll(async () => {
    await owner.query(`DELETE FROM "Organization" WHERE id = ANY($1::text[])`, [[ids.orgA, ids.orgB]]);
    await app.end();
    await owner.end();
  });

  it("projects only active billable + broker-approved cents into both invoice views", async () => {
    const client = await app.connect();
    try {
      await setOrg(client, ids.orgA);
      await client.query(
        `INSERT INTO "LoadAccessorial"
          (id,"orgId","loadId","vehicleId",kind,"amountCents",billable,"brokerApproved","updatedAt")
         VALUES ($1,$2,$3,$4,'detention',25000,true,false,now())`,
        [ids.accessorialA, ids.orgA, ids.loadA, ids.vehicleA],
      );
      expect((await client.query<{ cents: number }>(
        `SELECT "invoiceAccessorialCents" AS cents FROM "Financials" WHERE id=$1`,
        [ids.finA],
      )).rows[0].cents).toBe(0);

      await client.query(
        `UPDATE "LoadAccessorial"
            SET "brokerApproved"=true,"approvalReference"='broker email 2026-09-01',"updatedAt"=now()
          WHERE id=$1`,
        [ids.accessorialA],
      );
      const projection = await client.query<{ load_cents: number; order_cents: number }>(
        `SELECT f."invoiceAccessorialCents" AS load_cents,
                of."invoiceAccessorialCents" AS order_cents
           FROM "Financials" f
           JOIN "OrderFinancials" of ON of."orgId"=f."orgId" AND of."orderId"=$2
          WHERE f.id=$1`,
        [ids.finA, ids.orderA],
      );
      expect(projection.rows[0]).toEqual({ load_cents: 25_000, order_cents: 25_000 });

      await client.query(
        `INSERT INTO "LoadAccessorial"
          (id,"orgId","loadId",kind,"amountCents",billable,"brokerApproved",
           "approvalReference","updatedAt")
         VALUES ($1,$2,$3,'toll',5000,true,true,'receipt',now())`,
        [ids.accessorialA2, ids.orgA, ids.loadA2],
      );
      expect((await client.query<{ cents: number }>(
        `SELECT "invoiceAccessorialCents" AS cents FROM "Financials" WHERE id=$1`,
        [ids.finA],
      )).rows[0].cents).toBe(30_000);

      await client.query(
        `UPDATE "LoadAccessorial" SET "voidedAt"=now(),"updatedAt"=now() WHERE id=$1`,
        [ids.accessorialA2],
      );
      expect((await client.query<{ cents: number }>(
        `SELECT "invoiceAccessorialCents" AS cents FROM "Financials" WHERE id=$1`,
        [ids.finA],
      )).rows[0].cents).toBe(25_000);
      await expect(client.query(
        `UPDATE "LoadAccessorial" SET "voidedAt"=NULL,"updatedAt"=now() WHERE id=$1`,
        [ids.accessorialA2],
      )).rejects.toMatchObject({ code: "23514" });
    } finally {
      client.release();
    }
  });

  it("enforces partial uniqueness, tenant scope, vehicle scope, and derived-column ACLs", async () => {
    const client = await app.connect();
    try {
      await setOrg(client, ids.orgA);
      await expect(client.query(
        `INSERT INTO "LoadAccessorial"
          (id,"orgId","loadId","vehicleId",kind,"amountCents","updatedAt")
         VALUES ($1,$2,$3,$4,'detention',1,now())`,
        [`${RUN}_duplicate`, ids.orgA, ids.loadA, ids.vehicleA],
      )).rejects.toMatchObject({ code: "23505" });

      await client.query(
        `INSERT INTO "LoadAccessorial"
          (id,"orgId","loadId",kind,"amountCents","updatedAt")
         VALUES ($1,$2,$3,'storage',1,now())`,
        [`${RUN}_null_vehicle`, ids.orgA, ids.loadA],
      );
      await expect(client.query(
        `INSERT INTO "LoadAccessorial"
          (id,"orgId","loadId",kind,"amountCents","updatedAt")
         VALUES ($1,$2,$3,'storage',1,now())`,
        [`${RUN}_null_vehicle_duplicate`, ids.orgA, ids.loadA],
      )).rejects.toMatchObject({ code: "23505" });

      await expect(client.query(
        `INSERT INTO "LoadAccessorial"
          (id,"orgId","loadId","vehicleId",kind,"amountCents","updatedAt")
         VALUES ($1,$2,$3,$4,'storage',1,now())`,
        [`${RUN}_wrong_vehicle`, ids.orgA, ids.loadA, ids.otherVehicleA],
      )).rejects.toMatchObject({ code: "23503" });

      expect((await client.query(
        `SELECT id FROM "LoadAccessorial" WHERE "orgId"=$1`,
        [ids.orgB],
      )).rowCount).toBe(0);
      await expect(client.query(
        `INSERT INTO "LoadAccessorial"
          (id,"orgId","loadId",kind,"amountCents","updatedAt")
         VALUES ($1,$2,$3,'other',1,now())`,
        [`${RUN}_cross_tenant`, ids.orgB, ids.loadB],
      // The BEFORE trigger cannot see another tenant's Financials under FORCE
      // RLS, so it fails closed as a missing commercial row before WITH CHECK.
      )).rejects.toMatchObject({ code: "23503" });

      await expect(client.query(
        `UPDATE "Financials" SET "invoiceAccessorialCents"=999 WHERE id=$1`,
        [ids.finA],
      )).rejects.toMatchObject({ code: "23514" });
      await expect(client.query(
        `DELETE FROM "LoadAccessorial" WHERE id=$1`,
        [ids.accessorialA],
      )).rejects.toMatchObject({ code: "42501" });
    } finally {
      client.release();
    }
  });

  it("serializes invoice creation against approval and freezes the ledger after billing", async () => {
    const invoice = await app.connect();
    const mutation = await app.connect();
    try {
      await setOrg(invoice, ids.orgA);
      await setOrg(mutation, ids.orgA);
      await invoice.query("BEGIN");
      await invoice.query("SET LOCAL lock_timeout='3s'");
      await invoice.query(
        `SELECT id FROM "Financials" WHERE id=$1 AND "orgId"=$2 FOR UPDATE`,
        [ids.finA, ids.orgA],
      );

      let settled = false;
      const waitingMutation = mutation.query(
        `UPDATE "LoadAccessorial" SET notes='too late',"updatedAt"=now() WHERE id=$1`,
        [ids.accessorialA],
      ).then(
        () => ({ ok: true as const }),
        (error: unknown) => ({ ok: false as const, error: error as pg.DatabaseError }),
      ).finally(() => { settled = true; });
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(settled).toBe(false);

      await invoice.query(
        `UPDATE "Financials"
            SET "invoiceStatus"='Invoiced',"invoiceNumber"=$2,"invoicedAt"=now()
          WHERE id=$1`,
        [ids.finA, `INV-${RUN}`],
      );
      await invoice.query("COMMIT");

      const result = await waitingMutation;
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe("23514");
      expect((await mutation.query<{ notes: string | null }>(
        `SELECT notes FROM "LoadAccessorial" WHERE id=$1`,
        [ids.accessorialA],
      )).rows[0].notes).toBeNull();
    } finally {
      await invoice.query("ROLLBACK").catch(() => undefined);
      await mutation.query("ROLLBACK").catch(() => undefined);
      invoice.release();
      mutation.release();
    }
  });
});
