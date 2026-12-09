import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import pg from "pg";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient, type Prisma } from "@prisma/client";
import { voidInvoiceTx } from "@/lib/invoice-void";
import {
  LoadPaymentStateStaleError,
  lockAndAssertLoadPaymentStateTx,
  lockAndPrepareLoadRepriceTx,
} from "@/lib/loads/update-payment";
import { postPayment } from "@/lib/payments/post-payment";
import { reverseAllActivePaymentsTx } from "@/lib/payments/reverse-all";

const DB_URL = process.env.TEST_DATABASE_URL;
const RUN = `acc1_locking_${process.pid}_${Date.now()}_${randomUUID().slice(0, 8)}`;
const ORG_ID = `${RUN}_org`;
const USER_ID = `${RUN}_owner`;
const USER_EMAIL = `${RUN}@example.test`;

let fixtureSequence = 0;
let loadId = "";
let financialsId = "";

describe.skipIf(!DB_URL)("ACC-1 payment locking and reversal races (PostgreSQL)", () => {
  let pool: pg.Pool;
  let prisma: PrismaClient;

  beforeAll(async () => {
    pool = new pg.Pool({
      connectionString: DB_URL,
      max: 10,
      application_name: "wavec_acc1_locking_concurrency",
    });
    prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
    await prisma.$executeRawUnsafe(
      `INSERT INTO "Organization"(id,name,"createdAt","updatedAt")
       VALUES ($1,'ACC-1 locking concurrency',now(),now())`,
      ORG_ID,
    );
    await prisma.user.create({
      data: { id: USER_ID, email: USER_EMAIL, name: "ACC-1 locking owner" },
    });
    await prisma.userOrganization.create({
      data: {
        id: `${RUN}_membership`,
        userId: USER_ID,
        orgId: ORG_ID,
        role: "owner",
        status: "active",
      },
    });
  });

  afterAll(async () => {
    await prisma?.$disconnect();
    await pool?.end();
  });

  beforeEach(async () => {
    fixtureSequence += 1;
    loadId = `${RUN}_load_${fixtureSequence}`;
    financialsId = `${RUN}_fin_${fixtureSequence}`;
    await prisma.$executeRawUnsafe(
      `INSERT INTO "Load"
        (id,"orgId",status,origin,destination,"customerName","loadNumber",
         "paymentMethod","createdAt","updatedAt")
       VALUES ($1,$2,'Delivered','Dallas TX','Miami FL','ACC-1 broker',$1,
               'BILL',now(),now())`,
      loadId,
      ORG_ID,
    );
    await prisma.$executeRawUnsafe(
      `INSERT INTO "Financials"
        (id,"orgId","loadId","invoiceStatus","invoiceNumber","invoicedAt",
         "grossRate","driverPay","netProfit")
       VALUES ($1,$2,$3,'Sent',$4,now(),100000,70000,30000)`,
      financialsId,
      ORG_ID,
      loadId,
      `INV-LOCK-${fixtureSequence}`,
    );
  });

  const args = (overrides: Partial<{
    requestId: string;
    amountCents: number;
    referenceNumber: string | null;
  }> = {}) => ({
    requestId: overrides.requestId ?? `payment-locking:${financialsId}:request-1`,
    financialsId,
    amountCents: overrides.amountCents ?? 60_000,
    direction: "receipt" as const,
    method: "ach" as const,
    referenceNumber: Object.hasOwn(overrides, "referenceNumber")
      ? (overrides.referenceNumber ?? null)
      : "ACH-LOCK",
    receivedDate: new Date("2026-08-31T12:00:00.000Z"),
    actorKind: "user" as const,
    postedByEmail: USER_EMAIL,
  });

  const post = (input = args()) =>
    prisma.$transaction((tx) => postPayment(tx, ORG_ID, input), { timeout: 20_000 });

  const operatorTransaction = <T>(
    fn: (tx: Prisma.TransactionClient) => Promise<T>,
  ) => prisma.$transaction(async (tx) => {
    await tx.$executeRawUnsafe("SELECT set_config('app.acc1_reconcile','on',true)");
    return fn(tx);
  }, { timeout: 20_000 });

  async function waitForBlockedWriter(timeoutMs = 5_000, minimum = 1) {
    const started = Date.now();
    for (;;) {
      const rows = await prisma.$queryRawUnsafe<Array<{ waiting: number }>>(
        `SELECT count(*)::int AS waiting
           FROM pg_locks l
           JOIN pg_stat_activity a ON a.pid = l.pid
          WHERE NOT l.granted
            AND a.application_name = 'wavec_acc1_locking_concurrency'`,
      );
      if ((rows[0]?.waiting ?? 0) >= minimum) return;
      if (Date.now() - started > timeoutMs) {
        throw new Error("expected a Wave C transaction to block on the shared invoice lock");
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }

  async function row() {
    const [financials, paymentCount, activePaymentCount, reversalCount] = await Promise.all([
      prisma.financials.findUniqueOrThrow({
        where: { id: financialsId },
        select: {
          invoiceStatus: true,
          invoiceNumber: true,
          paidAmountCents: true,
          writeOffCents: true,
          paymentReference: true,
        },
      }),
      prisma.invoicePayment.count({ where: { orgId: ORG_ID, financialsId } }),
      prisma.invoicePayment.count({
        where: { orgId: ORG_ID, financialsId, voidedAt: null, direction: { not: "reversal" } },
      }),
      prisma.invoicePayment.count({
        where: { orgId: ORG_ID, financialsId, direction: "reversal" },
      }),
    ]);
    return { financials, paymentCount, activePaymentCount, reversalCount };
  }

  const voidArgs = () => ({
    expectedInvoiceNumber: `INV-LOCK-${fixtureSequence}`,
    loadId,
    reason: "Reissue after correction",
    actor: { userId: USER_ID, email: USER_EMAIL },
  });

  it("refuses a payment intent after a supported gross correction wins", async () => {
    let releasePayment!: () => void;
    let paymentRead!: () => void;
    const release = new Promise<void>((resolve) => { releasePayment = resolve; });
    const read = new Promise<void>((resolve) => { paymentRead = resolve; });
    const paymentIntent = prisma.$transaction(async (tx) => {
      const observed = await tx.financials.findFirstOrThrow({
        where: { id: financialsId, orgId: ORG_ID },
        select: {
          id: true,
          grossRate: true,
          driverPay: true,
          netProfit: true,
          invoiceStatus: true,
          paidAmountCents: true,
          writeOffCents: true,
          paidDate: true,
          paymentReference: true,
        },
      });
      paymentRead();
      await release;
      return lockAndAssertLoadPaymentStateTx(tx, ORG_ID, observed);
    }, { timeout: 20_000 });
    await read;

    await prisma.$transaction(async (tx) => {
      const current = await tx.financials.findFirstOrThrow({
        where: { id: financialsId, orgId: ORG_ID },
        select: {
          id: true,
          grossRate: true,
          driverPay: true,
          netProfit: true,
          invoiceStatus: true,
          paidAmountCents: true,
          writeOffCents: true,
          paidDate: true,
          paymentReference: true,
        },
      });
      await expect(lockAndPrepareLoadRepriceTx(tx, ORG_ID, current, "admin"))
        .resolves.toBe(false);
      await tx.financials.update({
        where: { id: financialsId },
        data: { grossRate: 200_000, driverPay: 140_000, netProfit: 60_000 },
      });
    });
    releasePayment();

    await expect(paymentIntent).rejects.toBeInstanceOf(LoadPaymentStateStaleError);
    await expect(prisma.financials.findUniqueOrThrow({
      where: { id: financialsId },
      select: { grossRate: true, driverPay: true, netProfit: true },
    })).resolves.toEqual({ grossRate: 200_000, driverPay: 140_000, netProfit: 60_000 });
    await expect(prisma.invoicePayment.count({ where: { orgId: ORG_ID, financialsId } }))
      .resolves.toBe(0);
  });

  it("preserves a full receipt when payment wins the shared lock", async () => {
    let releasePayment!: () => void;
    let paymentPosted!: () => void;
    const release = new Promise<void>((resolve) => { releasePayment = resolve; });
    const posted = new Promise<void>((resolve) => { paymentPosted = resolve; });
    const payment = prisma.$transaction(async (tx) => {
      const result = await postPayment(tx, ORG_ID, args({ amountCents: 100_000 }));
      paymentPosted();
      await release;
      return result;
    }, { timeout: 20_000 });
    await posted;

    const invoiceVoid = prisma.$transaction(
      (tx) => voidInvoiceTx(tx, ORG_ID, voidArgs()),
      { timeout: 20_000 },
    );
    await waitForBlockedWriter();
    releasePayment();

    const [, voidResult] = await Promise.all([payment, invoiceVoid]);
    expect(voidResult).toMatchObject({ kind: "activity_present" });
    expect(await row()).toMatchObject({
      paymentCount: 1,
      activePaymentCount: 1,
      reversalCount: 0,
      financials: {
        invoiceStatus: "Paid",
        invoiceNumber: `INV-LOCK-${fixtureSequence}`,
        paidAmountCents: 100_000,
        writeOffCents: 0,
      },
    });
  });

  it("preserves a partial receipt and refuses invoice void", async () => {
    let releasePayment!: () => void;
    let paymentPosted!: () => void;
    const release = new Promise<void>((resolve) => { releasePayment = resolve; });
    const posted = new Promise<void>((resolve) => { paymentPosted = resolve; });
    const payment = prisma.$transaction(async (tx) => {
      const result = await postPayment(tx, ORG_ID, args({ amountCents: 60_000 }));
      paymentPosted();
      await release;
      return result;
    }, { timeout: 20_000 });
    await posted;

    const invoiceVoid = prisma.$transaction(
      (tx) => voidInvoiceTx(tx, ORG_ID, voidArgs()),
      { timeout: 20_000 },
    );
    await waitForBlockedWriter();
    releasePayment();

    const [, voidResult] = await Promise.all([payment, invoiceVoid]);
    expect(voidResult).toMatchObject({ kind: "activity_present" });
    expect(await row()).toMatchObject({
      paymentCount: 1,
      activePaymentCount: 1,
      reversalCount: 0,
      financials: {
        invoiceStatus: "Sent",
        invoiceNumber: `INV-LOCK-${fixtureSequence}`,
        paidAmountCents: 60_000,
        writeOffCents: 0,
      },
    });
  });

  it("refuses a payment after invoice void wins the shared lock", async () => {
    let releaseVoid!: () => void;
    let invoiceReverted!: () => void;
    const release = new Promise<void>((resolve) => { releaseVoid = resolve; });
    const reverted = new Promise<void>((resolve) => { invoiceReverted = resolve; });
    const invoiceVoid = prisma.$transaction(async (tx) => {
      const result = await voidInvoiceTx(tx, ORG_ID, voidArgs());
      invoiceReverted();
      await release;
      return result;
    }, { timeout: 20_000 });
    await reverted;

    const payment = post(args({ amountCents: 100_000 }));
    await waitForBlockedWriter();
    releaseVoid();

    await expect(payment).rejects.toMatchObject({ reason: "invoice_sealed" });
    expect(await invoiceVoid).toMatchObject({ kind: "reverted", reversedPaymentCount: 0 });
    expect(await row()).toMatchObject({
      paymentCount: 0,
      activePaymentCount: 0,
      financials: {
        invoiceStatus: "Pending",
        invoiceNumber: null,
        paidAmountCents: null,
      },
    });
  });

  it("keeps a post-backfill old correction sweep-visible", async () => {
    const paidDate = new Date("2026-08-31T12:00:00.000Z");
    await operatorTransaction((tx) => tx.financials.update({
      where: { id: financialsId },
      data: { invoiceStatus: "Paid", paidAmountCents: 100_000, paidDate },
    }));

    let releaseBackfill!: () => void;
    let insertedBackfill!: () => void;
    const release = new Promise<void>((resolve) => { releaseBackfill = resolve; });
    const inserted = new Promise<void>((resolve) => { insertedBackfill = resolve; });
    const backfill = prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe("SELECT set_config('app.acc1_reconcile','on',true)");
      await tx.$queryRaw`
        SELECT id FROM "Financials"
        WHERE id = ${financialsId} AND "orgId" = ${ORG_ID}
        FOR UPDATE
      `;
      await tx.invoicePayment.create({
        data: {
          orgId: ORG_ID,
          requestId: `acc1-backfill:${financialsId}`,
          financialsId,
          amountCents: 100_000,
          direction: "receipt",
          method: "unknown",
          receivedDate: paidDate,
          actorKind: "backfill",
        },
      });
      insertedBackfill();
      await release;
      await tx.financials.update({
        where: { id: financialsId },
        data: { paidAmountCents: 100_000, writeOffCents: 0 },
      });
    }, { timeout: 20_000 });
    await inserted;

    const correctionClient = await pool.connect();
    try {
      const oldCorrection = (async () => {
        await correctionClient.query("BEGIN");
        await correctionClient.query("SELECT set_config('app.acc1_reconcile','on',true)");
        await correctionClient.query(
          `UPDATE "Financials" SET "paidAmountCents"=$1 WHERE id=$2 AND "orgId"=$3`,
          [80_000, financialsId, ORG_ID],
        );
        await correctionClient.query("COMMIT");
      })();
      await waitForBlockedWriter();
      releaseBackfill();
      await Promise.all([backfill, oldCorrection]);
    } finally {
      releaseBackfill();
      correctionClient.release();
    }

    const [financials, ledger] = await Promise.all([
      prisma.financials.findUniqueOrThrow({
        where: { id: financialsId },
        select: { paidAmountCents: true },
      }),
      prisma.invoicePayment.aggregate({
        where: { orgId: ORG_ID, financialsId, direction: "receipt", voidedAt: null },
        _sum: { amountCents: true },
      }),
    ]);
    expect(financials.paidAmountCents).toBe(80_000);
    expect(ledger._sum.amountCents).toBe(100_000);
  }, 20_000);

  it("reverses opposing shared-batch payment order without deadlock", async () => {
    const suffix = `${fixtureSequence}_${randomUUID().slice(0, 8)}`;
    const secondLoadId = `${RUN}_batch_load_${suffix}`;
    const secondFinancialsId = `${RUN}_batch_fin_${suffix}`;
    const batchA = `${RUN}_batch_a_${suffix}`;
    const batchB = `${RUN}_batch_b_${suffix}`;
    await prisma.$executeRawUnsafe(
      `INSERT INTO "Load"
        (id,"orgId",status,origin,destination,"customerName","loadNumber",
         "paymentMethod","createdAt","updatedAt")
       VALUES ($1,$2,'Delivered','Dallas TX','Miami FL','ACC-1 broker',$1,
               'BILL',now(),now())`,
      secondLoadId,
      ORG_ID,
    );
    const payments = [
      [`${RUN}_a_fin1_${suffix}`, financialsId, batchA, `payment-a-fin1:${suffix}`],
      [`${RUN}_z_fin1_${suffix}`, financialsId, batchB, `payment-z-fin1:${suffix}`],
      [`${RUN}_a_fin2_${suffix}`, secondFinancialsId, batchB, `payment-a-fin2:${suffix}`],
      [`${RUN}_z_fin2_${suffix}`, secondFinancialsId, batchA, `payment-z-fin2:${suffix}`],
    ];
    await operatorTransaction(async (tx) => {
      await tx.$executeRawUnsafe(
        `INSERT INTO "Financials"
          (id,"orgId","loadId","invoiceStatus","invoiceNumber","invoicedAt",
           "grossRate","driverPay","netProfit","paidAmountCents","writeOffCents")
         VALUES ($1,$2,$3,'Sent',$4,now(),100000,70000,30000,50000,0)`,
        secondFinancialsId,
        ORG_ID,
        secondLoadId,
        `INV-BATCH-${suffix}`,
      );
      await tx.financials.update({
        where: { id: financialsId },
        data: { paidAmountCents: 50_000, writeOffCents: 0 },
      });
      for (const [id, requestId] of [
        [batchA, `batch-request-a:${suffix}`],
        [batchB, `batch-request-b:${suffix}`],
      ]) {
        await tx.$executeRawUnsafe(
          `INSERT INTO "RemittanceBatch"
            (id,"orgId","requestId","payerLabel","receivedDate",
             "statedTotalCents",method,status,"createdAt","updatedAt")
           VALUES ($1,$2,$3,'ACC-1 payer','2026-08-31',50000,'ach','open',now(),now())`,
          id,
          ORG_ID,
          requestId,
        );
      }
      for (const [id, finId, batchId, requestId] of payments) {
        await tx.$executeRawUnsafe(
          `INSERT INTO "InvoicePayment"
            (id,"orgId","requestId","financialsId","remittanceBatchId",
             "amountCents",direction,method,"receivedDate","actorKind","postedByEmail","createdAt")
           VALUES ($1,$2,$3,$4,$5,25000,'receipt','ach','2026-08-31','user',
                   'owner@example.test',now())`,
          id,
          ORG_ID,
          requestId,
          finId,
          batchId,
        );
      }
    });

    const reverse = (targetFinancialsId: string) => prisma.$transaction(
      (tx) => reverseAllActivePaymentsTx(tx, ORG_ID, {
        financialsId: targetFinancialsId,
        reason: "Cross-batch correction",
        postedByUserId: USER_ID,
        postedByEmail: USER_EMAIL,
      }),
      { timeout: 20_000 },
    );
    const blocker = await pool.connect();
    try {
      await blocker.query("BEGIN");
      await blocker.query(
        `SELECT id FROM "RemittanceBatch" WHERE id=$1 FOR UPDATE`,
        [batchA],
      );
      const firstPromise = reverse(financialsId);
      const secondPromise = reverse(secondFinancialsId);
      await waitForBlockedWriter(5_000, 2);
      await blocker.query("COMMIT");
      const [first, second] = await Promise.all([firstPromise, secondPromise]);
      expect(first.reversedCount).toBe(2);
      expect(second.reversedCount).toBe(2);
    } finally {
      await blocker.query("ROLLBACK").catch(() => undefined);
      blocker.release();
    }

    const [activeCount, statuses] = await Promise.all([
      prisma.invoicePayment.count({
        where: {
          orgId: ORG_ID,
          financialsId: { in: [financialsId, secondFinancialsId] },
          direction: { not: "reversal" },
          voidedAt: null,
        },
      }),
      prisma.remittanceBatch.findMany({
        where: { id: { in: [batchA, batchB] }, orgId: ORG_ID },
        orderBy: { id: "asc" },
        select: { status: true },
      }),
    ]);
    expect(activeCount).toBe(0);
    expect(statuses.map((batch) => batch.status)).toEqual(["open", "open"]);
  });
});
