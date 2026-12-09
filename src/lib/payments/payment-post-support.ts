/** Internal transactional support for post-payment.ts. SERVER-ONLY. */
import { isDriverCollectionMethod } from "@/lib/collection-method";
import "server-only";
import { isBilled } from "@/lib/invoice-status";
import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { PostPaymentError } from "@/lib/payments/payment-errors";
import type { ValidatedPostPaymentArgs } from "@/lib/payments/payment-input";
import { ACTIVE_EVIDENCE_STATUSES } from "@/lib/recon-agent/constants";

const activeEvidenceStatusSet = new Set<string>(ACTIVE_EVIDENCE_STATUSES);

/**
 * The first ACC-1 deployment is intentionally read-only for payment mutations.
 * The database gate is authoritative in every environment: CLI processes and
 * workers do not necessarily carry VERCEL_ENV, and must not bypass cutover.
 */
export async function assertCanonicalPaymentWritesEnabledTx(
  tx: Prisma.TransactionClient,
): Promise<void> {
  const gate = await tx.$queryRawUnsafe<Array<{ enabled: boolean }>>(
    "SELECT public.acc1_canonical_writes_enabled() AS enabled",
  );
  if (gate[0]?.enabled !== true) {
    throw new PostPaymentError(
      "cutover_pending",
      "Payment posting is briefly paused while the ledger cutover finishes",
    );
  }
}

/**
 * Mark this transaction as an ACC-1-aware writer only after the database gate
 * was observed enabled. PostgreSQL uses the transaction-local marker to fence
 * a rolled-back/old bundle from mutating legacy Financials payment state after
 * activation. The marker expires automatically at transaction end.
 */
export async function authorizeCanonicalPaymentWriteTx(
  tx: Prisma.TransactionClient,
): Promise<void> {
  await assertCanonicalPaymentWritesEnabledTx(tx);
  await tx.$executeRawUnsafe("SET LOCAL app.acc1_canonical_write = 'on'");
}

/** Retained metadata-only compatibility writers may run before activation, but
 * must identify the current bundle after activation so the rollback fence can
 * distinguish them from drained legacy code. */
export async function authorizeCanonicalPaymentWriteIfEnabledTx(
  tx: Prisma.TransactionClient,
): Promise<boolean> {
  const gate = await tx.$queryRawUnsafe<Array<{ enabled: boolean }>>(
    "SELECT public.acc1_canonical_writes_enabled() AS enabled",
  );
  if (gate[0]?.enabled !== true) return false;
  await tx.$executeRawUnsafe("SET LOCAL app.acc1_canonical_write = 'on'");
  return true;
}

/** One definition of the active economic rows that own derived invoice
 * coverage. Reversals are immutable history, not current money. */
export async function hasActiveEconomicPaymentTx(
  tx: Prisma.TransactionClient,
  orgId: string,
  financialsId: string,
): Promise<boolean> {
  const count = await tx.invoicePayment.count({
    where: {
      orgId,
      financialsId,
      voidedAt: null,
      // prisma-not-ok: InvoicePayment.direction is required; reversals are historical.
      direction: { not: "reversal" },
    },
  });
  return count > 0;
}

export interface PaymentIdentity {
  id: string;
  orgId: string;
  requestId: string;
  financialsId: string;
  amountCents: number;
  feeCents: number | null;
  direction: string;
  method: string;
  referenceNumber: string | null;
  receivedDate: Date;
  shortPayReasonCode: string | null;
  shortPayNotes: string | null;
  actorKind: string;
  postedByUserId: string | null;
  postedByEmail: string | null;
  remittanceBatchId: string | null;
  paymentEvidenceId: string | null;
  claimId: string | null;
}

const paymentIdentitySelect = {
  id: true, orgId: true, requestId: true, financialsId: true, amountCents: true,
  feeCents: true, direction: true, method: true, referenceNumber: true,
  receivedDate: true, shortPayReasonCode: true, actorKind: true,
  shortPayNotes: true, postedByUserId: true, postedByEmail: true,
  remittanceBatchId: true, paymentEvidenceId: true, claimId: true,
} satisfies Prisma.InvoicePaymentSelect;

export function samePosting(row: PaymentIdentity, args: ValidatedPostPaymentArgs): boolean {
  return row.requestId === args.requestId &&
    row.financialsId === args.financialsId &&
    row.amountCents === args.amountCents &&
    row.feeCents === args.feeCents &&
    row.direction === args.direction &&
    row.method === args.method &&
    row.referenceNumber === args.referenceNumber &&
    row.receivedDate.getTime() === args.receivedDate.getTime() &&
    row.shortPayReasonCode === args.shortPayReasonCode &&
    row.shortPayNotes === args.shortPayNotes &&
    row.actorKind === args.actorKind &&
    row.postedByUserId === args.postedByUserId &&
    row.postedByEmail === args.postedByEmail &&
    row.remittanceBatchId === args.remittanceBatchId &&
    row.paymentEvidenceId === args.paymentEvidenceId &&
    row.claimId === args.claimId;
}

/**
 * Resolve a durable request replay first, even when the original posting was
 * later voided. Idempotency must outlive the state it guards. Evidence remains
 * an independent active-only uniqueness boundary for reconciliation imports.
 */
export async function findPostingReplayTx(
  tx: Prisma.TransactionClient,
  orgId: string,
  args: ValidatedPostPaymentArgs,
): Promise<PaymentIdentity | null> {
  const byRequest = await tx.invoicePayment.findFirst({
    where: { orgId, requestId: args.requestId },
    select: paymentIdentitySelect,
  });
  if (byRequest) return byRequest;

  if (args.paymentEvidenceId) {
    const byEvidence = await tx.invoicePayment.findFirst({
      where: {
        orgId,
        paymentEvidenceId: args.paymentEvidenceId,
        voidedAt: null,
        // prisma-not-ok: InvoicePayment.direction is required; reversal rows are intentionally excluded.
        direction: { not: "reversal" },
      },
      select: paymentIdentitySelect,
    });
    if (byEvidence) return byEvidence;
  }
  return null;
}

export async function lockFinancialsTx(
  tx: Prisma.TransactionClient,
  orgId: string,
  financialsId: string,
  allowCancelled = false,
) {
  const locked = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM "Financials"
    WHERE id = ${financialsId} AND "orgId" = ${orgId}
    FOR UPDATE
  `;
  if (locked.length !== 1) {
    throw new PostPaymentError("not_found", `Financials ${financialsId} not found in this organization`);
  }
  const fin = await tx.financials.findFirst({
    where: { id: financialsId, orgId },
    select: {
      id: true,
      loadId: true,
      grossRate: true,
      invoiceAccessorialCents: true,
      driverPay: true,
      netProfit: true,
      qboDocId: true,
      paidAmountCents: true,
      writeOffCents: true,
      invoiceStatus: true,
      invoiceNumber: true,
      invoicedAt: true,
      sentAt: true,
      dueDate: true,
      invoiceVoidedAt: true,
      paidDate: true,
      paymentReference: true,
      load: { select: { status: true, customerId: true, paymentMethod: true } },
    },
  });
  if (!fin) throw new PostPaymentError("not_found", `Financials ${financialsId} vanished after lock`);
  if (!allowCancelled && fin.invoiceVoidedAt != null) {
    throw new PostPaymentError("invoice_sealed", "This invoice was voided and must be re-issued before posting");
  }
  if (!allowCancelled && fin.load.status === "Cancelled" && !isBilled(fin.invoiceNumber, fin.invoiceStatus)) {
    throw new PostPaymentError("invoice_sealed", "An unbilled cancelled load has no invoice to settle");
  }
  if (
    !allowCancelled &&
    isDriverCollectionMethod(fin.load.paymentMethod) &&
    ["Invoiced", "Sent", "Overdue"].includes(fin.invoiceStatus)
  ) {
    throw new PostPaymentError(
      "invoice_sealed",
      `A COD load cannot receive payment while invoiceStatus is ${fin.invoiceStatus}`,
    );
  }
  if (
    !allowCancelled &&
    !isDriverCollectionMethod(fin.load.paymentMethod) &&
    fin.invoiceStatus === "Pending" &&
    fin.invoiceNumber === null &&
    fin.invoicedAt !== null
  ) {
    throw new PostPaymentError(
      "invoice_sealed",
      "This invoice was reverted and must be re-issued before a payment can be posted",
    );
  }
  return fin;
}

export async function validatePostingLinksTx(
  tx: Prisma.TransactionClient,
  orgId: string,
  fin: Awaited<ReturnType<typeof lockFinancialsTx>>,
  args: ValidatedPostPaymentArgs,
): Promise<void> {
  if (args.remittanceBatchId) {
    await tx.$queryRaw`
      SELECT id FROM "RemittanceBatch"
      WHERE id = ${args.remittanceBatchId} AND "orgId" = ${orgId}
      FOR UPDATE
    `;
    const batch = await tx.remittanceBatch.findFirst({
      where: { id: args.remittanceBatchId, orgId },
      select: { status: true, voidedAt: true, customerId: true, method: true, receivedDate: true },
    });
    if (!batch) throw new PostPaymentError("batch_not_found", "Remittance batch not found");
    if (batch.status === "voided" || batch.voidedAt) {
      throw new PostPaymentError("batch_voided", "A voided remittance batch cannot receive postings");
    }
    if (
      batch.method !== args.method ||
      batch.receivedDate.getTime() !== args.receivedDate.getTime() ||
      (batch.customerId !== null && fin.load.customerId !== null && batch.customerId !== fin.load.customerId)
    ) {
      throw new PostPaymentError("batch_mismatch", "Payment facts do not match the remittance batch");
    }
  }

  if (args.paymentEvidenceId) {
    const evidence = await tx.paymentEvidence.findFirst({
      where: { id: args.paymentEvidenceId, orgId },
      select: { status: true, matchedFinancialsId: true, amountCents: true },
    });
    if (!evidence) throw new PostPaymentError("provenance_not_found", "Payment evidence not found");
    if (
      !activeEvidenceStatusSet.has(evidence.status) ||
      (evidence.matchedFinancialsId !== null &&
        evidence.matchedFinancialsId !== args.financialsId) ||
      evidence.amountCents !== args.amountCents
    ) {
      throw new PostPaymentError("provenance_mismatch", "Payment evidence no longer matches this posting");
    }
    if (["consumed", "not_billing", "source_unavailable"].includes(evidence.status)) {
      throw new PostPaymentError("provenance_mismatch", `Payment evidence is ${evidence.status}`);
    }
  }

  if (args.claimId) {
    const claim = await tx.claim.findFirst({
      where: { id: args.claimId, orgId },
      select: { loadId: true, status: true },
    });
    if (!claim || claim.status === "Voided" || claim.loadId !== fin.loadId) {
      throw new PostPaymentError("invalid_claim_link", "Damage chargeback claim is not active on this load");
    }
  }
}

/** Bridge a payment written by an old deployment during the rolling overlap. */
export async function bridgeLegacyCacheTx(
  tx: Prisma.TransactionClient,
  orgId: string,
  fin: Awaited<ReturnType<typeof lockFinancialsTx>>,
  fallbackDate: Date,
): Promise<void> {
  const ledgerRows = await tx.invoicePayment.count({ where: { orgId, financialsId: fin.id } });
  if (ledgerRows !== 0) {
    const [receipts, reductions] = await Promise.all([
      tx.invoicePayment.aggregate({
        where: { orgId, financialsId: fin.id, direction: "receipt", voidedAt: null },
        _sum: { amountCents: true },
        _count: { id: true },
      }),
      tx.invoicePayment.aggregate({
        where: {
          orgId,
          financialsId: fin.id,
          direction: { in: ["shortpay", "adjustment"] },
          voidedAt: null,
        },
        _sum: { amountCents: true },
        _count: { id: true },
      }),
    ]);
    const economicCount = receipts._count.id + reductions._count.id;
    const expectedPaid = economicCount === 0 ? null : (receipts._sum.amountCents ?? 0);
    const expectedWriteOff = economicCount === 0 ? null : (reductions._sum.amountCents ?? 0);
    if (
      fin.paidAmountCents !== expectedPaid ||
      fin.writeOffCents !== expectedWriteOff
    ) {
      throw new PostPaymentError(
        "cutover_drift",
        "Payment cache changed outside the canonical ledger; retry after reconciliation",
      );
    }
    return;
  }
  if (fin.writeOffCents !== null) {
    throw new PostPaymentError(
      "cutover_drift",
      "Legacy payment cache contains an unsupported write-off without ledger history",
    );
  }
  if (fin.paidAmountCents === null) return;
  if (fin.paidAmountCents <= 0) {
    throw new PostPaymentError("cutover_drift", "Legacy paid cache must be positive");
  }
  await tx.invoicePayment.create({
    data: {
      orgId,
      requestId: `legacy-bridge:${createHash("sha256").update(`${orgId}:${fin.id}`).digest("hex")}`,
      financialsId: fin.id,
      amountCents: fin.paidAmountCents,
      direction: "receipt",
      method: "unknown",
      referenceNumber: fin.paymentReference,
      receivedDate: fin.paidDate ?? fallbackDate,
      actorKind: "backfill",
    },
  });
}
