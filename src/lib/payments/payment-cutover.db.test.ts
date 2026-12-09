import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import pg from "pg";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import { systemActor } from "@/lib/audit";
import { bookConfirmedPaymentTx } from "@/lib/payments/book-confirmed-payment";
import { readInvoicePaymentsTx, readRemittanceBatchTx } from "@/lib/payments/payment-read";
import { createRemittanceBatchTx } from "@/lib/payments/remittance-batch";
import { applyQboCollectedInferenceTx } from "@/lib/qbo/payment-inference";
import { bootstrapCutoverRuntimeGrants, databaseUrl, identifier, isLocalDisposableDatabase, jsonLines, runReconciler } from "@/lib/payments/payment-cutover.db.fixture";

const OWNER_BASE = process.env.TEST_DATABASE_URL;
const APP_BASE = process.env.RLS_APP_DATABASE_URL;
const RUN = isLocalDisposableDatabase(OWNER_BASE) && isLocalDisposableDatabase(APP_BASE);
describe.skipIf(!RUN)("ACC-1 populated migration and irreversible cutover (PostgreSQL 18)", () => {
  it("backfills, catches both-direction/reference drift, fences old writers, and enables the real writer", async () => {
    const suffix = `${process.pid}_${randomUUID().replaceAll("-", "").slice(0, 10)}`;
    const database = `billingclerk_acc1_gate_${suffix}`;
    const ownerUrl = databaseUrl(OWNER_BASE!, database);
    const appUrl = databaseUrl(APP_BASE!, database);
    const parent = new pg.Client({
      connectionString: OWNER_BASE,
      application_name: "acc1_gate_parent",
    });
    let owner: pg.Client | undefined;
    let app: pg.Client | undefined;
    let prisma: PrismaClient | undefined;
    let appPool: pg.Pool | undefined;

    await parent.connect();
    await parent.query(`CREATE DATABASE ${identifier(database)}`);
    try {
      owner = new pg.Client({
        connectionString: ownerUrl,
        application_name: "acc1_gate_owner",
      });
      await owner.connect();

      const migrationRoot = path.join(process.cwd(), "prisma", "migrations");
      const migrations = readdirSync(migrationRoot)
        .filter((entry) => statSync(path.join(migrationRoot, entry)).isDirectory())
        .sort();
      const acc1Migration = "20260831100000_acc1_payment_ledger";
      expect(migrations).toContain(acc1Migration);
      // Replay history in order: everything before acc1, the legacy seed rows
      // the populated migration must carry, acc1, then the additive migrations
      // after it so the generated Prisma client matches the database.
      const migrator = owner;
      const apply = async (names: string[]) => {
        for (const name of names) await migrator.query(readFileSync(path.join(migrationRoot, name, "migration.sql"), "utf8"));
      };
      await apply(migrations.filter((entry) => entry < acc1Migration));

      const orgId = `acc1_gate_org_${suffix}`;
      await owner.query(
        `INSERT INTO "Organization"(id,name,"createdAt","updatedAt")
         VALUES ($1,'ACC-1 populated gate',now(),now())`,
        [orgId],
      );
      const fixtures = [
        { key: "down", amount: 10_000, reference: null },
        { key: "up", amount: 6_000, reference: null },
        { key: "ref", amount: 10_000, reference: null },
      ] as const;
      for (const fixture of fixtures) {
        const loadId = `acc1_${fixture.key}_load_${suffix}`;
        const financialsId = `acc1_${fixture.key}_fin_${suffix}`;
        await owner.query(
          `INSERT INTO "Load"
            (id,"orgId",status,origin,destination,"customerName","loadNumber",
             "paymentMethod","createdAt","updatedAt")
           VALUES ($1,$2,'Delivered','Dallas TX','Miami FL','ACC-1 broker',$1,
                   'BILL',now(),now())`,
          [loadId, orgId],
        );
        await owner.query(
          `INSERT INTO "Financials"
            (id,"orgId","loadId","invoiceStatus","invoiceNumber","invoicedAt",
             "grossRate","driverPay","netProfit","paidAmountCents","paidDate",
             "paymentReference")
           VALUES ($1,$2,$3,'Paid',$4,now(),10000,7000,3000,$5,
                   '2026-08-30T12:00:00.000Z',$6)`,
          [financialsId, orgId, loadId, `INV-${fixture.key}-${suffix}`, fixture.amount, fixture.reference],
        );
      }

      await apply([acc1Migration, ...migrations.filter((entry) => entry > acc1Migration)]);
      await bootstrapCutoverRuntimeGrants(owner);

      const initial = await owner.query<{ source: number; payments: number; gate: string }>(`
        SELECT
          (SELECT count(*)::int FROM "Financials" WHERE "orgId"=$1) AS source,
          (SELECT count(*)::int FROM "InvoicePayment" WHERE "orgId"=$1) AS payments,
          (SELECT value FROM "AppConfig"
            WHERE key='acc1:payment-ledger:canonical-writes') AS gate
      `, [orgId]);
      expect(initial.rows[0]).toEqual({ source: 3, payments: 3, gate: "disabled" });

      app = new pg.Client({
        connectionString: appUrl,
        application_name: "acc1_gate_rls_app",
      });
      await app.connect();
      await app.query(`SELECT set_config('app.current_org',$1,false)`, [orgId]);
      await expect(app.query(
        `INSERT INTO "InvoicePayment"
          (id,"orgId","requestId","financialsId","amountCents",direction,
           method,"receivedDate","actorKind","postedByEmail")
         VALUES ($1,$2,$3,$4,1,'receipt','ach',now(),'user','app@example.test')`,
        [`disabled_${suffix}`, orgId, `disabled-request-${suffix}`, `acc1_down_fin_${suffix}`],
      )).rejects.toMatchObject({ code: "55000" });
      await expect(app.query(
        `UPDATE "AppConfig" SET value='enabled'
          WHERE key='acc1:payment-ledger:canonical-writes'`,
      )).rejects.toMatchObject({ code: "42501" });

      await owner.query(
        `UPDATE "Financials"
            SET "paidAmountCents"=6000,"invoiceStatus"='Sent',"paidDate"=NULL,
                "paymentReference"='DOWN-REF'
          WHERE id=$1`,
        [`acc1_down_fin_${suffix}`],
      );
      await owner.query(
        `UPDATE "Financials"
            SET "paidAmountCents"=10000,"invoiceStatus"='Paid',
                "paidDate"='2026-09-01T12:00:00.000Z',"paymentReference"='UP-REF'
          WHERE id=$1`,
        [`acc1_up_fin_${suffix}`],
      );
      await owner.query(
        `UPDATE "Financials" SET "paymentReference"='REF-ONLY'
          WHERE id=$1`,
        [`acc1_ref_fin_${suffix}`],
      );

      const dry = await runReconciler(ownerUrl, "--phase=fork");
      expect(jsonLines(dry.stdout)[0]).toMatchObject({
        mode: "dry-run",
        driftCount: 3,
      });
      const stillDry = await owner.query<{ amount: number }>(
        `SELECT "paidAmountCents" AS amount FROM "Financials" WHERE id=$1`,
        [`acc1_down_fin_${suffix}`],
      );
      expect(stillDry.rows[0]?.amount).toBe(6000);

      const write = await runReconciler(
        ownerUrl,
        "--phase=fork",
        "--write",
        "--ack=ACC1_CACHE_TO_LEDGER",
      );
      expect(jsonLines(write.stdout).at(-1)).toMatchObject({
        changed: 3,
        remainingDrift: 0,
      });
      const reconciled = await owner.query<{
        key: string;
        status: string;
        paid: number;
        paidDatePresent: boolean;
        active: string;
        reversals: number;
        references: string[];
      }>(`
        SELECT
          split_part(f.id,'_',2) AS key,
          f."invoiceStatus" AS status,
          f."paidAmountCents" AS paid,
          (f."paidDate" IS NOT NULL) AS "paidDatePresent",
          COALESCE(SUM(p."amountCents") FILTER (
            WHERE p.direction='receipt' AND p."voidedAt" IS NULL
          ),0)::text AS active,
          COUNT(*) FILTER (WHERE p.direction='reversal')::int AS reversals,
          array_remove(array_agg(p."referenceNumber") FILTER (
            WHERE p.direction='receipt' AND p."voidedAt" IS NULL
          ),NULL) AS references
        FROM "Financials" f
        LEFT JOIN "InvoicePayment" p
          ON p."orgId"=f."orgId" AND p."financialsId"=f.id
        WHERE f."orgId"=$1
        GROUP BY f.id
        ORDER BY key
      `, [orgId]);
      expect(reconciled.rows).toEqual([
        {
          key: "down",
          status: "Sent",
          paid: 6000,
          paidDatePresent: false,
          active: "6000",
          reversals: 1,
          references: ["DOWN-REF"],
        },
        {
          key: "ref",
          status: "Paid",
          paid: 10_000,
          paidDatePresent: true,
          active: "10000",
          reversals: 1,
          references: ["REF-ONLY"],
        },
        {
          key: "up",
          status: "Paid",
          paid: 10_000,
          paidDatePresent: true,
          active: "10000",
          reversals: 1,
          references: ["UP-REF"],
        },
      ]);
      expect(jsonLines((await runReconciler(ownerUrl, "--phase=fork")).stdout)[0])
        .toMatchObject({ driftCount: 0 });

      const mixedLoad = `acc1_mixed_load_${suffix}`;
      const mixedFin = `acc1_mixed_fin_${suffix}`;
      await owner.query(
        `INSERT INTO "Load"
          (id,"orgId",status,origin,destination,"customerName","loadNumber",
           "paymentMethod","createdAt","updatedAt")
         VALUES ($1,$2,'Delivered','A','B','Mixed',$1,'BILL',now(),now())`,
        [mixedLoad, orgId],
      );
      await owner.query(
        `INSERT INTO "Financials"
          (id,"orgId","loadId","invoiceStatus","invoiceNumber","invoicedAt",
           "grossRate","driverPay","netProfit","paidAmountCents","writeOffCents")
         VALUES ($1,$2,$3,'Sent',$4,now(),10000,7000,3000,6000,0)`,
        [mixedFin, orgId, mixedLoad, `INV-mixed-${suffix}`],
      );
      await owner.query("BEGIN");
      await owner.query("SELECT set_config('app.acc1_reconcile','on',true)");
      await owner.query(
        `INSERT INTO "InvoicePayment"
          (id,"orgId","requestId","financialsId","amountCents",direction,
           method,"receivedDate","actorKind","postedByEmail")
         VALUES ($1,$2,$3,$4,5000,'receipt','ach','2026-08-31','user','user@example.test')`,
        [`mixed_payment_${suffix}`, orgId, `mixed-request-${suffix}`, mixedFin],
      );
      await owner.query("COMMIT");

      let mixedFailure = "";
      try {
        await runReconciler(
          ownerUrl,
          "--phase=fork",
          "--write",
          "--ack=ACC1_CACHE_TO_LEDGER",
        );
      } catch (error) {
        mixedFailure = String((error as { stderr?: string }).stderr ?? error);
      }
      expect(mixedFailure).toContain("refuse mixed canonical/legacy receipt drift");
      const mixedAfter = await owner.query<{ paid: number; active: string; voided: Date | null }>(`
        SELECT f."paidAmountCents" AS paid,p."amountCents"::text AS active,
               p."voidedAt" AS voided
          FROM "Financials" f
          JOIN "InvoicePayment" p ON p."financialsId"=f.id AND p."orgId"=f."orgId"
         WHERE f.id=$1 AND p.id=$2
      `, [mixedFin, `mixed_payment_${suffix}`]);
      expect(mixedAfter.rows[0]).toEqual({ paid: 6000, active: "5000", voided: null });
      await owner.query(
        `UPDATE "Financials" SET "paidAmountCents"=5000 WHERE id=$1`,
        [mixedFin],
      );

      const activated = await runReconciler(
        ownerUrl,
        "--phase=fork",
        "--write",
        "--activate",
        "--ack=ACC1_CACHE_TO_LEDGER",
        "--ack-old-deployment-drained=ACC1_OLD_DEPLOYMENT_DRAINED",
      );
      expect(jsonLines(activated.stdout).at(-1)).toMatchObject({
        canonicalWrites: "enabled",
        activated: true,
      });

      await expect(app.query(
        `UPDATE "Financials" SET "paidAmountCents"=7000 WHERE id=$1`,
        [mixedFin],
      )).rejects.toMatchObject({ code: "55000" });
      await expect(app.query(
        `UPDATE "Financials" SET "invoiceStatus"='Pending',"invoiceNumber"=NULL
          WHERE id=$1`,
        [mixedFin],
      )).rejects.toMatchObject({ code: "55000" });
      await expect(app.query(
        `UPDATE "AppConfig" SET value='disabled'
          WHERE key='acc1:payment-ledger:canonical-writes'`,
      )).rejects.toMatchObject({ code: "42501" });

      const staleInsertLoad = `acc1_stale_insert_load_${suffix}`;
      const staleInsertFin = `acc1_stale_insert_fin_${suffix}`;
      await owner.query(
        `INSERT INTO "Load"
          (id,"orgId",status,origin,destination,"customerName","loadNumber",
           "paymentMethod","createdAt","updatedAt")
         VALUES ($1,$2,'Delivered','A','B','Stale insert',$1,'BILL',now(),now())`,
        [staleInsertLoad, orgId],
      );
      await expect(app.query(
        `INSERT INTO "Financials"
          (id,"orgId","loadId","invoiceStatus","grossRate","driverPay",
           "netProfit","paidAmountCents","paidDate")
         VALUES ($1,$2,$3,'Paid',10000,7000,3000,10000,now())`,
        [staleInsertFin, orgId, staleInsertLoad],
      )).rejects.toMatchObject({ code: "55000" });
      await expect(owner.query<{ count: number }>(
        `SELECT count(*)::int AS count FROM "Financials" WHERE id=$1`,
        [staleInsertFin],
      )).resolves.toMatchObject({ rows: [{ count: 0 }] });

      const firstNumberLoad = `acc1_first_number_load_${suffix}`;
      const firstNumberFin = `acc1_first_number_fin_${suffix}`;
      await owner.query("BEGIN");
      await owner.query("SELECT set_config('app.acc1_reconcile','on',true)");
      await owner.query(
        `INSERT INTO "Load"
          (id,"orgId",status,origin,destination,"customerName","loadNumber",
           "paymentMethod","createdAt","updatedAt")
         VALUES ($1,$2,'Delivered','A','B','First number',$1,'BILL',now(),now())`,
        [firstNumberLoad, orgId],
      );
      await owner.query(
        `INSERT INTO "Financials"
          (id,"orgId","loadId","invoiceStatus","grossRate","driverPay","netProfit")
         VALUES ($1,$2,$3,'Sent',10000,7000,3000)`,
        [firstNumberFin, orgId, firstNumberLoad],
      );
      await owner.query(
        `INSERT INTO "InvoicePayment"
          (id,"orgId","requestId","financialsId","amountCents",direction,
           method,"receivedDate","actorKind","postedByEmail")
         VALUES ($1,$2,$3,$4,5000,'receipt','ach',now(),'user','owner@example.test')`,
        [
          `acc1_first_number_payment_${suffix}`,
          orgId,
          `first-number-request-${suffix}`,
          firstNumberFin,
        ],
      );
      await owner.query(
        `UPDATE "Financials"
            SET "paidAmountCents"=5000,"writeOffCents"=0
          WHERE id=$1 AND "orgId"=$2`,
        [firstNumberFin, orgId],
      );
      await owner.query("COMMIT");
      await expect(app.query(
        `UPDATE "Financials"
            SET "invoiceNumber"=$1,"invoiceStatus"='Invoiced'
          WHERE id=$2 AND "orgId"=$3`,
        [`INV-FIRST-${suffix}`, firstNumberFin, orgId],
      )).resolves.toMatchObject({ rowCount: 1 });
      await expect(app.query(
        `UPDATE "Financials"
            SET "grossRate"=20000,"driverPay"=14000,"netProfit"=6000
          WHERE id=$1 AND "orgId"=$2`,
        [mixedFin, orgId],
      )).rejects.toMatchObject({ code: "55000" });

      const liveLoad = `acc1_live_load_${suffix}`;
      const liveFin = `acc1_live_fin_${suffix}`;
      await owner.query(
        `INSERT INTO "Load"
          (id,"orgId",status,origin,destination,"customerName","loadNumber",
           "paymentMethod","createdAt","updatedAt")
         VALUES ($1,$2,'Delivered','A','B','Live',$1,'BILL',now(),now())`,
        [liveLoad, orgId],
      );
      await owner.query(
        `INSERT INTO "Financials"
          (id,"orgId","loadId","invoiceStatus","invoiceNumber","invoicedAt",
           "grossRate","driverPay","netProfit")
         VALUES ($1,$2,$3,'Sent',$4,now(),10000,7000,3000)`,
        [liveFin, orgId, liveLoad, `INV-live-${suffix}`],
      );
      appPool = new pg.Pool({
        connectionString: appUrl,
        max: 2,
        application_name: "acc1_gate_prisma_app",
      });
      prisma = new PrismaClient({ adapter: new PrismaPg(appPool) });

      const qboLoad = `acc1_qbo_load_${suffix}`;
      const qboFin = `acc1_qbo_fin_${suffix}`;
      await owner.query("BEGIN");
      await owner.query("SELECT set_config('app.acc1_reconcile','on',true)");
      await owner.query(
        `INSERT INTO "Load"
          (id,"orgId",status,origin,destination,"customerName","loadNumber",
           "paymentMethod","createdAt","updatedAt")
         VALUES ($1,$2,'Delivered','A','B','QBO inference',$1,'BILL',now(),now())`,
        [qboLoad, orgId],
      );
      await owner.query(
        `INSERT INTO "Financials"
          (id,"orgId","loadId","invoiceStatus","invoiceNumber","invoicedAt",
           "grossRate","driverPay","netProfit","qboDocId","paymentReference")
         VALUES ($1,$2,$3,'Sent',$4,now(),100000,70000,30000,$5,'BANK-WINNER')`,
        [qboFin, orgId, qboLoad, `INV-qbo-${suffix}`, `QBO-${suffix}`],
      );
      await owner.query("COMMIT");
      await expect(prisma.$transaction(async (tx) => {
        await tx.$queryRawUnsafe(
          "SELECT set_config('app.current_org',$1,true)",
          orgId,
        );
        return applyQboCollectedInferenceTx(tx, orgId, {
          financialsId: qboFin,
          qboDocId: `QBO-${suffix}`,
          feeAbsorbedCents: 6_000,
          observedAt: new Date("2026-09-01T13:00:00.000Z"),
        });
      })).resolves.toEqual({
        applied: true,
        paymentReference: "BANK-WINNER · QuickPay fee $60.00 absorbed",
      });
      await expect(owner.query<{
        status: string;
        paidDatePresent: boolean;
        reference: string;
        paymentCount: number;
      }>(`
        SELECT f."invoiceStatus" AS status,
               (f."paidDate" IS NOT NULL) AS "paidDatePresent",
               f."paymentReference" AS reference,
               (SELECT count(*)::int FROM "InvoicePayment" p
                 WHERE p."orgId"=f."orgId" AND p."financialsId"=f.id) AS "paymentCount"
          FROM "Financials" f
         WHERE f.id=$1 AND f."orgId"=$2
      `, [qboFin, orgId])).resolves.toMatchObject({
        rows: [{
          status: "Paid",
          paidDatePresent: true,
          reference: "BANK-WINNER · QuickPay fee $60.00 absorbed",
          paymentCount: 0,
        }],
      });

      // Invoice void retains qboDocId as integration evidence. Reproduce that
      // exact post-void state and prove a later Balance=0 observation cannot
      // resurrect the local invoice as Paid.
      await owner.query("BEGIN");
      await owner.query("SELECT set_config('app.acc1_reconcile','on',true)");
      await owner.query(
        `UPDATE "Financials"
            SET "invoiceStatus"='Pending', "invoiceNumber"=NULL, "paidDate"=NULL
          WHERE id=$1 AND "orgId"=$2`,
        [qboFin, orgId],
      );
      await owner.query("COMMIT");
      await expect(prisma.$transaction(async (tx) => {
        await tx.$queryRawUnsafe(
          "SELECT set_config('app.current_org',$1,true)",
          orgId,
        );
        return applyQboCollectedInferenceTx(tx, orgId, {
          financialsId: qboFin,
          qboDocId: `QBO-${suffix}`,
          feeAbsorbedCents: 0,
          observedAt: new Date("2026-09-01T14:00:00.000Z"),
        });
      })).resolves.toEqual({ applied: false, reason: "sealed" });
      await expect(owner.query<{
        status: string;
        invoiceNumber: string | null;
        paidDate: Date | null;
        paymentCount: number;
      }>(`
        SELECT f."invoiceStatus" AS status,
               f."invoiceNumber" AS "invoiceNumber",
               f."paidDate" AS "paidDate",
               (SELECT count(*)::int FROM "InvoicePayment" p
                 WHERE p."orgId"=f."orgId" AND p."financialsId"=f.id) AS "paymentCount"
          FROM "Financials" f
         WHERE f.id=$1 AND f."orgId"=$2
      `, [qboFin, orgId])).resolves.toMatchObject({
        rows: [{ status: "Pending", invoiceNumber: null, paidDate: null, paymentCount: 0 }],
      });

      const batch = await prisma.$transaction(async (tx) => {
        await tx.$queryRawUnsafe(
          "SELECT set_config('app.current_org',$1,true)",
          orgId,
        );
        return createRemittanceBatchTx(tx, orgId, {
          requestId: `live-batch-request-${suffix}`,
          payerLabel: "ACC-1 live payer",
          batchReference: "LIVE-BATCH-REF",
          receivedDate: new Date("2026-09-01T12:00:00.000Z"),
          statedTotalCents: 10_000,
          method: "ach",
        });
      });
      const booking = {
        requestId: `live-request-${suffix}`,
        financialsId: liveFin,
        amountCents: 10_000,
        paidDate: new Date("2026-09-01T12:00:00.000Z"),
        paymentReference: "LIVE-REF",
        verifiedAgainst: { loadNumber: liveLoad, source: "ACC-1 cutover gate" },
      };
      const bookingActor = systemActor(orgId, "billing-audit-2026-08-03");
      const postBooking = (extra: Partial<typeof booking> & { onlyIfUnpaid?: boolean } = {}) => prisma!.$transaction(async (tx) => {
        await tx.$queryRawUnsafe(
          "SELECT set_config('app.current_org',$1,true)",
          orgId,
        );
        return bookConfirmedPaymentTx(tx, orgId, bookingActor, { ...booking, ...extra });
      });
      const posted = await postBooking();
      expect(posted).toMatchObject({ deduplicated: false });
      await expect(postBooking()).resolves.toMatchObject({
        paymentId: posted.paymentId,
        deduplicated: true,
      });
      await expect(postBooking({ requestId: `live-request-guarded-${suffix}`, onlyIfUnpaid: true })).rejects.toMatchObject({ name: "ConfirmedPaymentRefused", reason: "already_paid" }); // guarded audit path: refused on the locked live row; no second receipt or AuditLog row (counted below)
      const reads = await prisma.$transaction(async (tx) => {
        await tx.$queryRawUnsafe(
          "SELECT set_config('app.current_org',$1,true)",
          orgId,
        );
        const invoice = await readInvoicePaymentsTx(tx, orgId, liveFin);
        const remittance = await readRemittanceBatchTx(tx, orgId, batch.batch.id);
        await expect(readInvoicePaymentsTx(tx, `${orgId}_other`, liveFin))
          .rejects.toMatchObject({ reason: "not_found" });
        await expect(readRemittanceBatchTx(tx, `${orgId}_other`, batch.batch.id))
          .rejects.toMatchObject({ reason: "batch_not_found" });
        return { invoice, remittance };
      });
      expect(reads.invoice).toMatchObject({
        financials: { id: liveFin, invoiceStatus: "Paid", paidAmountCents: 10_000 },
        payments: [{ id: posted.paymentId, referenceNumber: "LIVE-REF" }],
      });
      expect(reads.remittance).toMatchObject({
        id: batch.batch.id,
        status: "open",
        payments: [],
      });
      await expect(owner.query<{ count: number }>(
        `SELECT count(*)::int AS count FROM "AuditLog"
          WHERE "orgId"=$1 AND action='financials.mark_paid' AND "entityId"=$2`,
        [orgId, liveFin],
      )).resolves.toMatchObject({ rows: [{ count: 1 }] });
      const final = await owner.query<{
        gate: string;
        status: string;
        paid: number;
        reference: string;
      }>(`
        SELECT
          (SELECT value FROM "AppConfig"
            WHERE key='acc1:payment-ledger:canonical-writes') AS gate,
          f."invoiceStatus" AS status,
          f."paidAmountCents" AS paid,
          p."referenceNumber" AS reference
        FROM "Financials" f
        JOIN "InvoicePayment" p
          ON p."financialsId"=f.id AND p."orgId"=f."orgId" AND p."voidedAt" IS NULL
        WHERE f.id=$1
      `, [liveFin]);
      expect(final.rows[0]).toEqual({
        gate: "enabled",
        status: "Paid",
        paid: 10_000,
        reference: "LIVE-REF",
      });

      await owner.query("BEGIN");
      await owner.query("SELECT set_config('app.acc1_reconcile','on',true)");
      await expect(owner.query(
        `UPDATE "AppConfig" SET value='disabled'
          WHERE key='acc1:payment-ledger:canonical-writes'`,
      )).rejects.toMatchObject({ code: "55000" });
      await owner.query("ROLLBACK");
    } finally {
      await prisma?.$disconnect().catch(() => undefined);
      await appPool?.end().catch(() => undefined);
      await app?.end().catch(() => undefined);
      await owner?.end().catch(() => undefined);
      await parent.query(`DROP DATABASE IF EXISTS ${identifier(database)} WITH (FORCE)`);
      await parent.end();
    }
  }, 180_000);

});
