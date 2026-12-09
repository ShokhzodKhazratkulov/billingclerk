import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import pg from "pg";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import {
  LoadPaymentStateStaleError,
  lockAndAssertLoadPaymentStateTx,
  lockAndPrepareLoadRepriceTx,
} from "@/lib/loads/update-payment";
import { openBalanceCents } from "@/lib/money";
import { postPayment, postReversal } from "@/lib/payments/post-payment";
import { recomputePaidTx } from "@/lib/payments/recompute-paid";
import { createRemittanceBatchTx } from "@/lib/payments/remittance-batch";
import { executeInboxAction } from "@/lib/inbox/executor";

/**
 * ACC-1 PostgreSQL concurrency gate. This intentionally requires an explicit
 * disposable TEST_DATABASE_URL so a developer/CI shell carrying production
 * DATABASE_URL can never create fixtures by accident.
 *
 * Negative controls:
 * - remove the Financials FOR UPDATE lock from postPayment and the exact replay
 *   or void-wins test must fail;
 * - remove the same lock from invoice void and payment-wins can revert Paid.
 */
const DB_URL = process.env.TEST_DATABASE_URL;
const RUN = `acc1_conc_${process.pid}_${Date.now()}_${randomUUID().slice(0, 8)}`;
const ORG_ID = `${RUN}_org`;
const USER_ID = `${RUN}_owner`;
const USER_EMAIL = `${RUN}@example.test`;

let fixtureSequence = 0;
let loadId = "";
let financialsId = "";

describe.skipIf(!DB_URL)("ACC-1 payment/void concurrency (PostgreSQL)", () => {
  let pool: pg.Pool;
  let prisma: PrismaClient;

  beforeAll(async () => {
    pool = new pg.Pool({
      connectionString: DB_URL,
      max: 10,
      application_name: "wavec_acc1_concurrency",
    });
    prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
    await prisma.$executeRawUnsafe(
      `INSERT INTO "Organization"(id,name,"createdAt","updatedAt")
       VALUES ($1,'ACC-1 concurrency',now(),now())`,
      ORG_ID,
    );
    await prisma.user.create({
      data: { id: USER_ID, email: USER_EMAIL, name: "ACC-1 owner" },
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
      `INV-${fixtureSequence}`,
    );
  });

  const args = (overrides: Partial<{
    requestId: string;
    amountCents: number;
    referenceNumber: string | null;
    receivedDate: Date;
  }> = {}) => ({
    requestId: overrides.requestId ?? `payment-concurrency:${financialsId}:request-1`,
    financialsId,
    amountCents: overrides.amountCents ?? 60_000,
    direction: "receipt" as const,
    method: "ach" as const,
    referenceNumber: Object.hasOwn(overrides, "referenceNumber")
      ? (overrides.referenceNumber ?? null)
      : "ACH-EXACT",
    receivedDate: overrides.receivedDate ?? new Date("2026-08-31T12:00:00.000Z"),
    actorKind: "user" as const,
    postedByEmail: "owner@example.test",
  });

  const post = (input = args()) =>
    prisma.$transaction((tx) => postPayment(tx, ORG_ID, input), { timeout: 20_000 });

  async function acceptParsedGross(docGrossCents: number) {
    const documentId = `${RUN}_doc_${fixtureSequence}`;
    const itemId = `${RUN}_verify_item_${fixtureSequence}`;
    const fingerprint = `v1:${fixtureSequence.toString(16).padStart(64, "0")}`;
    await prisma.document.create({
      data: {
        id: documentId,
        orgId: ORG_ID,
        key: `documents/${ORG_ID}/${documentId}.pdf`,
        sha256: fixtureSequence.toString(16).padStart(64, "0"),
        filename: `${documentId}.pdf`,
        source: "web-upload",
        kind: "ratecon",
        loadId,
        parsedGrossCents: docGrossCents,
        mime: "application/pdf",
      },
    });
    await prisma.inboxItem.create({
      data: {
        id: itemId,
        orgId: ORG_ID,
        threadId: `v1:${ORG_ID}:item:${itemId}`,
        graphKey: "verifyGraph",
        graphVersion: "0.0.0-inert",
        sourceType: "load",
        sourceId: loadId,
        sourceAgent: "verify",
        sourceChannel: "agent",
        kind: "verify_gross_mismatch",
        reasonCode: "gross-mismatch",
        entityType: "Load",
        entityId: loadId,
        loadId,
        financialsId,
        proposedActionKey: "verify.accept_parsed_value",
        proposedBy: "rule",
        priorityRank: 100,
        priorityAt: new Date("2026-08-31T12:00:00.000Z"),
        exposureCents: docGrossCents,
        exposureBand: 0,
        exposureBasis: "invoice",
        sourceFingerprint: fingerprint,
      },
    });
    return executeInboxAction({
      orgId: ORG_ID,
      actor: {
        orgId: ORG_ID,
        userId: USER_ID,
        email: USER_EMAIL,
        role: "owner",
        channel: "web",
        clientId: null,
        grantId: null,
      },
      itemId,
      actionId: "verify.accept_parsed_value",
      requestId: `verify-accept:${itemId}`,
      args: {},
      expectedVersion: 1,
      expectedFingerprint: fingerprint,
      now: new Date("2026-08-31T12:05:00.000Z"),
    });
  }

  async function waitForBlockedWriter(timeoutMs = 5_000, minimum = 1) {
    const started = Date.now();
    for (;;) {
      const rows = await prisma.$queryRawUnsafe<Array<{ waiting: number }>>(
        `SELECT count(*)::int AS waiting
           FROM pg_locks l
           JOIN pg_stat_activity a ON a.pid = l.pid
          WHERE NOT l.granted
            AND a.application_name = 'wavec_acc1_concurrency'`,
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

  it("serializes an exact concurrent replay to one active payment", async () => {
    let releaseFirst!: () => void;
    let firstPosted!: () => void;
    const release = new Promise<void>((resolve) => { releaseFirst = resolve; });
    const posted = new Promise<void>((resolve) => { firstPosted = resolve; });
    const firstPromise = prisma.$transaction(async (tx) => {
      const result = await postPayment(tx, ORG_ID, args());
      firstPosted();
      await release;
      return result;
    }, { timeout: 20_000 });
    await posted;
    const secondPromise = post();
    await waitForBlockedWriter();
    releaseFirst();
    const [first, second] = await Promise.all([firstPromise, secondPromise]);
    expect(first.payment.id).toBe(second.payment.id);
    expect([first.deduplicated, second.deduplicated].sort()).toEqual([false, true]);

    expect(await row()).toMatchObject({
      paymentCount: 1,
      financials: {
        invoiceStatus: "Sent",
        paidAmountCents: 60_000,
        writeOffCents: 0,
        paymentReference: "ACH-EXACT",
      },
    });
  });

  it("serializes an exact concurrent batch-create replay to one header", async () => {
    const requestId = `batch-concurrency:${financialsId}`;
    const input = {
      requestId,
      payerLabel: "ACC-1 payer",
      receivedDate: new Date("2026-08-31T00:00:00.000Z"),
      statedTotalCents: 100_000,
      method: "ach",
    };
    const create = () => prisma.$transaction(
      (tx) => createRemittanceBatchTx(tx, ORG_ID, input),
      { timeout: 20_000 },
    );
    const lockKey = 1_700_000_000 + (process.pid % 10_000) * 100 + fixtureSequence;
    const functionName = `acc1_batch_barrier_${process.pid}_${fixtureSequence}`;
    const triggerName = `acc1_batch_barrier_trigger_${process.pid}_${fixtureSequence}`;
    const blocker = await pool.connect();
    await prisma.$executeRawUnsafe(
      `CREATE FUNCTION "${functionName}"() RETURNS trigger LANGUAGE plpgsql AS $$
       BEGIN
         PERFORM pg_advisory_xact_lock(${lockKey});
         RETURN NEW;
       END $$`,
    );
    await prisma.$executeRawUnsafe(
      `CREATE TRIGGER "${triggerName}" BEFORE INSERT ON "RemittanceBatch"
       FOR EACH ROW WHEN (NEW."requestId" = '${requestId}')
       EXECUTE FUNCTION "${functionName}"()`,
    );
    await blocker.query("SELECT pg_advisory_lock($1)", [lockKey]);
    let first: Awaited<ReturnType<typeof create>>;
    let second: Awaited<ReturnType<typeof create>>;
    try {
      const firstPromise = create();
      const secondPromise = create();
      await waitForBlockedWriter(5_000, 2);
      await blocker.query("SELECT pg_advisory_unlock($1)", [lockKey]);
      [first, second] = await Promise.all([firstPromise, secondPromise]);
    } finally {
      await blocker.query("SELECT pg_advisory_unlock($1)", [lockKey]).catch(() => undefined);
      blocker.release();
      await prisma.$executeRawUnsafe(
        `DROP TRIGGER IF EXISTS "${triggerName}" ON "RemittanceBatch"`,
      );
      await prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS "${functionName}"()`);
    }
    expect(first.batch.id).toBe(second.batch.id);
    expect([first.deduplicated, second.deduplicated].sort()).toEqual([false, true]);
    await expect(prisma.remittanceBatch.count({ where: { orgId: ORG_ID, requestId } }))
      .resolves.toBe(1);
  });

  it("keeps two same-day same-amount null-reference receipts with different request IDs", async () => {
    await Promise.all([
      post(args({ amountCents: 50_000, referenceNumber: null })),
      post(args({
        requestId: `payment-concurrency:${financialsId}:request-2`,
        amountCents: 50_000,
        referenceNumber: null,
      })),
    ]);

    const actual = await row();
    expect(actual.paymentCount).toBe(2);
    expect(actual.financials).toMatchObject({
      invoiceStatus: "Paid",
      paidAmountCents: 100_000,
      writeOffCents: 0,
    });
    expect(actual.financials.paymentReference).toBeNull();
  });

  it("persists the 9688 receipt plus 312 damage short-pay example and reopens on receipt reversal", async () => {
    await prisma.financials.update({
      where: { id: financialsId },
      data: { grossRate: 1_000_000, driverPay: 700_000, netProfit: 300_000 },
    });

    const receipt = await prisma.$transaction((tx) => postPayment(tx, ORG_ID, {
      requestId: `payment-b2:${financialsId}:receipt`,
      financialsId,
      amountCents: 968_800,
      direction: "receipt",
      method: "ach",
      referenceNumber: "ACH-B2-EXAMPLE",
      receivedDate: new Date("2026-08-31T12:00:00.000Z"),
      actorKind: "user",
      postedByEmail: "owner@example.test",
    }));
    await prisma.$transaction((tx) => postPayment(tx, ORG_ID, {
      requestId: `payment-b2:${financialsId}:damage-shortpay`,
      financialsId,
      amountCents: 31_200,
      direction: "shortpay",
      method: "offset",
      receivedDate: new Date("2026-08-31T12:00:00.000Z"),
      shortPayReasonCode: "damage-chargeback",
      shortPayNotes: "Carrier damage deduction",
      actorKind: "user",
      postedByEmail: "owner@example.test",
    }));

    const closed = await prisma.financials.findUniqueOrThrow({
      where: { id: financialsId },
      select: {
        grossRate: true,
        invoiceStatus: true,
        paidAmountCents: true,
        writeOffCents: true,
        paidDate: true,
      },
    });
    expect(closed).toMatchObject({
      invoiceStatus: "Paid",
      paidAmountCents: 968_800,
      writeOffCents: 31_200,
    });
    expect(closed.paidDate).not.toBeNull();
    expect(openBalanceCents(
      closed.grossRate,
      closed.paidAmountCents!,
      closed.writeOffCents!,
    )).toBe(0);
    await expect(prisma.invoicePayment.findFirstOrThrow({
      where: {
        orgId: ORG_ID,
        financialsId,
        direction: "shortpay",
        voidedAt: null,
      },
      select: { amountCents: true, shortPayReasonCode: true },
    })).resolves.toEqual({
      amountCents: 31_200,
      shortPayReasonCode: "damage-chargeback",
    });

    await prisma.$transaction((tx) => postReversal(tx, ORG_ID, {
      financialsId,
      reversesPaymentId: receipt.payment.id,
      voidReason: "Receipt was applied to the wrong invoice",
      method: "ach",
      actorKind: "user",
      postedByEmail: "owner@example.test",
    }));

    const reopened = await prisma.financials.findUniqueOrThrow({
      where: { id: financialsId },
      select: {
        grossRate: true,
        invoiceStatus: true,
        paidAmountCents: true,
        writeOffCents: true,
        paidDate: true,
      },
    });
    expect(reopened).toMatchObject({
      invoiceStatus: "Sent",
      paidAmountCents: 0,
      writeOffCents: 31_200,
      paidDate: null,
    });
    expect(openBalanceCents(
      reopened.grossRate,
      reopened.paidAmountCents!,
      reopened.writeOffCents!,
    )).toBe(968_800);
    await expect(prisma.invoicePayment.findMany({
      where: { orgId: ORG_ID, financialsId },
      select: {
        direction: true,
        amountCents: true,
        voidedAt: true,
        reversesPaymentId: true,
      },
    })).resolves.toEqual(expect.arrayContaining([
      expect.objectContaining({
        direction: "receipt",
        amountCents: 968_800,
        voidedAt: expect.any(Date),
        reversesPaymentId: null,
      }),
      expect.objectContaining({
        direction: "shortpay",
        amountCents: 31_200,
        voidedAt: null,
        reversesPaymentId: null,
      }),
      expect.objectContaining({
        direction: "reversal",
        amountCents: 968_800,
        voidedAt: null,
        reversesPaymentId: receipt.payment.id,
      }),
    ]));
    await expect(prisma.invoicePayment.count({
      where: { orgId: ORG_ID, financialsId },
    })).resolves.toBe(3);
  });

  it("recomputes the paid lifecycle atomically when a supported gross edit changes coverage", async () => {
    await post(args({ amountCents: 100_000, referenceNumber: "ACH-REPRICE" }));
    const observed = await prisma.financials.findFirstOrThrow({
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

    await prisma.$transaction(async (tx) => {
      await expect(lockAndPrepareLoadRepriceTx(tx, ORG_ID, observed, "admin"))
        .resolves.toBe(true);
      await tx.financials.update({
        where: { id: financialsId },
        data: { grossRate: 200_000, driverPay: 140_000, netProfit: 60_000 },
      });
      await recomputePaidTx(tx, ORG_ID, financialsId);
    });

    await expect(prisma.financials.findUniqueOrThrow({
      where: { id: financialsId },
      select: {
        grossRate: true,
        invoiceStatus: true,
        paidAmountCents: true,
        writeOffCents: true,
        paidDate: true,
      },
    })).resolves.toEqual({
      grossRate: 200_000,
      invoiceStatus: "Sent",
      paidAmountCents: 100_000,
      writeOffCents: 0,
      paidDate: null,
    });
  });

  it("closes a partial receipt when accept-parsed-gross lowers the covered invoice", async () => {
    await post(args({ amountCents: 80_000, referenceNumber: "ACH-VERIFY-CLOSE" }));

    await expect(acceptParsedGross(80_000)).resolves.toMatchObject({
      outcome: "succeeded",
      resultCode: "ok",
      outcomeVerified: true,
      itemState: "Resolved",
    });
    const closed = await prisma.financials.findUniqueOrThrow({
      where: { id: financialsId },
      select: {
        grossRate: true,
        driverPay: true,
        netProfit: true,
        invoiceStatus: true,
        paidAmountCents: true,
        writeOffCents: true,
        paidDate: true,
      },
    });
    expect(closed).toMatchObject({
      grossRate: 80_000,
      driverPay: 70_000,
      netProfit: 10_000,
      invoiceStatus: "Paid",
      paidAmountCents: 80_000,
      writeOffCents: 0,
    });
    expect(closed.paidDate).not.toBeNull();
  });

  it("refuses a stale legacy PUT intent after a canonical payment wins", async () => {
    let releaseLegacy!: () => void;
    let legacyRead!: () => void;
    const release = new Promise<void>((resolve) => { releaseLegacy = resolve; });
    const read = new Promise<void>((resolve) => { legacyRead = resolve; });

    const legacyPut = prisma.$transaction(async (tx) => {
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
      legacyRead();
      await release;
      return lockAndAssertLoadPaymentStateTx(tx, ORG_ID, observed);
    }, { timeout: 20_000 });
    await read;

    await post(args({ amountCents: 100_000, referenceNumber: "ACH-WINNER" }));
    releaseLegacy();

    await expect(legacyPut).rejects.toBeInstanceOf(LoadPaymentStateStaleError);
    expect(await row()).toMatchObject({
      paymentCount: 1,
      activePaymentCount: 1,
      financials: {
        invoiceStatus: "Paid",
        paidAmountCents: 100_000,
        writeOffCents: 0,
        paymentReference: "ACH-WINNER",
      },
    });
  });

});
