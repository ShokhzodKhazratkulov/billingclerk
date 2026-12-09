import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";

const OWNER_URL = process.env.DATABASE_URL?.replace(
  "sslmode=require",
  "sslmode=verify-full"
);
const APP_URL = process.env.RLS_APP_DATABASE_URL?.replace(
  "sslmode=require",
  "sslmode=verify-full"
);
const RUN = `payrls_${process.pid}_${Date.now()}_${randomUUID().slice(0, 8)}`;
const GUC = "app.current_org";
const A = {
  org: `${RUN}_a_org`,
  load: `${RUN}_a_load`,
  fin: `${RUN}_a_fin`,
};
const B = {
  org: `${RUN}_b_org`,
  load: `${RUN}_b_load`,
  fin: `${RUN}_b_fin`,
};

describe.skipIf(!OWNER_URL || !APP_URL)(
  "ACC-1 payment ledger RLS and retained-history behavior",
  () => {
    let owner: pg.Client;
    let app: pg.Client;

    const setOrg = (orgId: string) =>
      app.query(`SELECT set_config($1, $2, false)`, [GUC, orgId]);

    async function insertPayment(
      client: pg.Client,
      input: {
        id: string;
        requestId?: string;
        orgId?: string;
        financialsId?: string;
        reference?: string;
        receivedDate?: string;
        direction?: "receipt" | "reversal";
        reversesPaymentId?: string;
        voidReason?: string;
      }
    ) {
      const orgId = input.orgId ?? A.org;
      const financialsId = input.financialsId ?? A.fin;
      return client.query(
        `INSERT INTO "InvoicePayment"
          (id,"orgId","requestId","financialsId","amountCents",direction,method,
           "referenceNumber","receivedDate","actorKind","postedByUserId",
           "postedByEmail","reversesPaymentId","voidReason")
         VALUES ($1,$2,$3,$4,12345,$5,'ach',$6,$7,'user','user-a',
                 'a@example.test',$8,$9)`,
        [
          input.id,
          orgId,
          input.requestId ?? `request:${input.id}`,
          financialsId,
          input.direction ?? "receipt",
          input.reference ?? input.id,
          input.receivedDate ?? "2026-08-31T12:00:00.000Z",
          input.reversesPaymentId ?? null,
          input.voidReason ?? null,
        ]
      );
    }

    beforeAll(async () => {
      owner = new pg.Client({ connectionString: OWNER_URL });
      app = new pg.Client({ connectionString: APP_URL });
      await owner.connect();
      await app.connect();

      for (const side of [A, B]) {
        await owner.query(
          `INSERT INTO "Organization" (id,name,"createdAt","updatedAt")
           VALUES ($1,$2,now(),now())`,
          [side.org, `Payment RLS ${side.org}`]
        );
        await owner.query(
          `INSERT INTO "Load"
            (id,"orgId",status,origin,destination,"customerName","loadNumber",
             "createdAt","updatedAt")
           VALUES ($1,$2,'Delivered','Origin','Destination','RLS Broker',$3,now(),now())`,
          [side.load, side.org, side.load]
        );
        await owner.query(
          `INSERT INTO "Financials"
            (id,"orgId","loadId","grossRate","driverPay","netProfit","invoiceStatus")
           VALUES ($1,$2,$3,50000,30000,20000,'Sent')`,
          [side.fin, side.org, side.load]
        );
      }
    });

    afterAll(async () => {
      if (app) await app.query(`SELECT set_config($1, '', false)`, [GUC]);
      if (owner) {
        await owner.query(
          `DELETE FROM "InvoicePayment" WHERE "orgId" = ANY($1::text[])`,
          [[A.org, B.org]]
        );
        await owner.query(
          `DELETE FROM "RemittanceBatch" WHERE "orgId" = ANY($1::text[])`,
          [[A.org, B.org]]
        );
        await owner.query(
          `SELECT set_config('app.p6_canonical_write', 'on', false)`
        );
        await owner.query(
          `DELETE FROM "Organization" WHERE id = ANY($1::text[])`,
          [[A.org, B.org]]
        );
      }
      await Promise.all([app?.end(), owner?.end()]);
    });

    it("fails closed without a tenant GUC and shows only the selected tenant", async () => {
      await insertPayment(owner, { id: `${RUN}_visible_a` });
      await insertPayment(owner, {
        id: `${RUN}_visible_b`,
        orgId: B.org,
        financialsId: B.fin,
      });

      await setOrg("");
      expect((await app.query(`SELECT id FROM "InvoicePayment" WHERE id LIKE $1`, [`${RUN}%`])).rows).toEqual([]);
      expect((await app.query(`SELECT id FROM "RemittanceBatch" WHERE id LIKE $1`, [`${RUN}%`])).rows).toEqual([]);

      await setOrg(A.org);
      const rows = await app.query<{ id: string }>(
        `SELECT id FROM "InvoicePayment" WHERE id IN ($1,$2) ORDER BY id`,
        [`${RUN}_visible_a`, `${RUN}_visible_b`]
      );
      expect(rows.rows).toEqual([{ id: `${RUN}_visible_a` }]);
    });

    it("allows same-tenant batch/payment inserts and rejects cross-tenant inserts", async () => {
      await setOrg(A.org);
      await expect(
        app.query(
          `INSERT INTO "RemittanceBatch"
            (id,"orgId","requestId","payerLabel","receivedDate","statedTotalCents",method,status,"updatedAt")
           VALUES ($1,$2,$3,'RLS payer',now(),12345,'ach','open',now())`,
          [`${RUN}_same_batch`, A.org, `request:${RUN}:same-batch`]
        )
      ).resolves.toMatchObject({ rowCount: 1 });
      await expect(
        insertPayment(app, { id: `${RUN}_same_payment` })
      ).resolves.toMatchObject({ rowCount: 1 });
      await expect(
        app.query(
          `INSERT INTO "InvoicePayment"
            (id,"orgId","requestId","financialsId","amountCents",direction,method,
             "receivedDate","actorKind","postedByUserId")
           VALUES ($1,$2,$3,$4,1,'receipt','unknown',now(),'qbo','spoofed-user')`,
          [
            `${RUN}_spoofed_actor`,
            A.org,
            `${RUN}_spoofed_actor_request`,
            A.fin,
          ]
        )
      ).rejects.toMatchObject({ code: "23514" });

      await expect(
        insertPayment(app, {
          id: `${RUN}_cross_payment`,
          orgId: B.org,
          financialsId: B.fin,
        })
      ).rejects.toMatchObject({ code: "42501" });

      await expect(
        app.query(
          `UPDATE "RemittanceBatch" SET "statedTotalCents"=1,"updatedAt"=now()
           WHERE id=$1`,
          [`${RUN}_same_batch`]
        )
      ).rejects.toMatchObject({ code: "23514" });
      await expect(
        app.query(
          `UPDATE "RemittanceBatch" SET status='balanced',"updatedAt"=now()
           WHERE id=$1`,
          [`${RUN}_same_batch`]
        )
      ).rejects.toMatchObject({ code: "23514" });
      await expect(
        app.query(
          `INSERT INTO "RemittanceBatch"
            (id,"orgId","requestId","payerLabel","receivedDate","statedTotalCents",method,status,"updatedAt")
           VALUES ($1,$2,$3,'Cross payer',now(),1,'ach','open',now())`,
          [`${RUN}_cross_batch`, B.org, `request:${RUN}:cross-batch`]
        )
      ).rejects.toMatchObject({ code: "42501" });
    });

    it("filters a cross-tenant update and denies retained-history hard delete", async () => {
      await insertPayment(owner, {
        id: `${RUN}_other_update`,
        orgId: B.org,
        financialsId: B.fin,
      });
      await insertPayment(owner, { id: `${RUN}_retained` });
      await setOrg(A.org);

      const update = await app.query(
        `UPDATE "InvoicePayment" SET "voidedAt"=now(),"voidReason"='cross'
         WHERE id=$1`,
        [`${RUN}_other_update`]
      );
      expect(update.rowCount).toBe(0);

      try {
        const deleted = await app.query(
          `DELETE FROM "InvoicePayment" WHERE id=$1 RETURNING id`,
          [`${RUN}_retained`]
        );
        expect(deleted.rows).toEqual([]);
      } catch (error) {
        expect(error).toMatchObject({ code: "42501" });
      }
      const retained = await owner.query(
        `SELECT id FROM "InvoicePayment" WHERE id=$1`,
        [`${RUN}_retained`]
      );
      expect(retained.rowCount).toBe(1);
    });

    it("permits one soft void, freezes economic facts, and freezes reversal audit rows", async () => {
      const target = `${RUN}_immutable_target`;
      const reversal = `${RUN}_immutable_reversal`;
      await insertPayment(owner, { id: target });
      await setOrg(A.org);

      await expect(
        app.query(
          `UPDATE "InvoicePayment" SET "amountCents"=999 WHERE id=$1`,
          [target]
        )
      ).rejects.toMatchObject({ code: "23514" });
      await expect(
        app.query(
          `UPDATE "InvoicePayment" SET "voidedAt"=now(),"voidReason"='entered twice'
           WHERE id=$1`,
          [target]
        )
      ).resolves.toMatchObject({ rowCount: 1 });
      await expect(
        app.query(
          `UPDATE "InvoicePayment" SET "voidedAt"=now(),"voidReason"='again'
           WHERE id=$1`,
          [target]
        )
      ).rejects.toMatchObject({ code: "23514" });

      await insertPayment(app, {
        id: reversal,
        direction: "reversal",
        reversesPaymentId: target,
        voidReason: "entered twice",
      });
      await expect(
        app.query(
          `UPDATE "InvoicePayment" SET "voidReason"='rewritten' WHERE id=$1`,
          [reversal]
        )
      ).rejects.toMatchObject({ code: "23514" });
      await expect(
        insertPayment(app, {
          id: `${RUN}_second_reversal`,
          direction: "reversal",
          reversesPaymentId: target,
          voidReason: "duplicate reversal",
        })
      ).rejects.toMatchObject({ code: "23505" });
    });

    it("distinguishes same facts by durable request ID and never reopens a spent request key", async () => {
      const first = `${RUN}_slot_first`;
      const second = `${RUN}_slot_second`;
      const sharedRequest = `${RUN}_shared_request`;
      const facts = {
        reference: `${RUN}_same_reference`,
        receivedDate: "2026-08-31T18:00:00.000Z",
      };
      await setOrg(A.org);
      await insertPayment(app, { id: first, requestId: sharedRequest, ...facts });
      await expect(
        insertPayment(app, {
          id: `${RUN}_request_collision`,
          requestId: sharedRequest,
          ...facts,
        })
      ).rejects.toMatchObject({ code: "23505" });
      await expect(
        insertPayment(app, {
          id: second,
          requestId: `${RUN}_second_request`,
          ...facts,
        })
      ).resolves.toMatchObject({ rowCount: 1 });
      await app.query(
        `UPDATE "InvoicePayment" SET "voidedAt"=now(),"voidReason"='replace'
         WHERE id=$1`,
        [first]
      );
      await expect(
        insertPayment(app, {
          id: `${RUN}_spent_request_retry`,
          requestId: sharedRequest,
          ...facts,
        })
      ).rejects.toMatchObject({ code: "23505" });
    });
  }
);
