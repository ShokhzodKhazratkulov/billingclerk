/** Canonical RemittanceBatch creation and balance status. SERVER-ONLY. */
import "server-only";

import type { Prisma } from "@prisma/client";
import { isUniqueViolation } from "@/lib/prisma-errors";
import { PostPaymentError } from "@/lib/payments/payment-errors";
import { assertCanonicalPaymentWritesEnabledTx } from "@/lib/payments/payment-post-support";
import {
  BATCH_STATUSES,
  PAYMENT_METHODS,
  type BatchStatus,
  type PaymentMethod,
} from "@/lib/payments/payment-vocabulary";

const POSTGRES_INT_MAX = 2_147_483_647;

export interface CreateRemittanceBatchArgs {
  requestId: string;
  customerId?: string | null;
  payerLabel: string;
  batchReference?: string | null;
  receivedDate: Date;
  statedTotalCents: number;
  method: string;
  sourceDocumentId?: string | null;
}

function optionalText(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

export async function createRemittanceBatchTx(
  tx: Prisma.TransactionClient,
  orgId: string,
  raw: CreateRemittanceBatchArgs,
) {
  await assertCanonicalPaymentWritesEnabledTx(tx);
  const requestId = optionalText(raw.requestId);
  if (!requestId || requestId.length < 8 || requestId.length > 200) {
    throw new PostPaymentError("invalid_request_id", "A durable batch request ID is required");
  }
  const payerLabel = optionalText(raw.payerLabel);
  if (!payerLabel) {
    throw new PostPaymentError("batch_mismatch", "A payer label is required");
  }
  if (
    !Number.isInteger(raw.statedTotalCents) ||
    raw.statedTotalCents <= 0 ||
    raw.statedTotalCents > POSTGRES_INT_MAX
  ) {
    throw new PostPaymentError(
      "invalid_amount",
      "Remittance stated total must be positive integer cents within PostgreSQL Int capacity",
    );
  }
  if (!(PAYMENT_METHODS as readonly string[]).includes(raw.method)) {
    throw new PostPaymentError("invalid_method", `Unknown payment method ${JSON.stringify(raw.method)}`);
  }
  if (!(raw.receivedDate instanceof Date) || !Number.isFinite(raw.receivedDate.getTime())) {
    throw new PostPaymentError("invalid_date", "Remittance receivedDate must be a valid date");
  }

  const customerId = optionalText(raw.customerId);
  const sourceDocumentId = optionalText(raw.sourceDocumentId);
  const batchReference = optionalText(raw.batchReference);
  const receivedDate = new Date(raw.receivedDate);
  const sameFacts = (existing: {
    requestId: string;
    customerId: string | null;
    payerLabel: string;
    batchReference: string | null;
    receivedDate: Date;
    statedTotalCents: number;
    method: string;
    sourceDocumentId: string | null;
  }) => existing.requestId === requestId &&
    existing.customerId === customerId &&
    existing.payerLabel === payerLabel &&
    existing.batchReference === batchReference &&
    existing.receivedDate.getTime() === receivedDate.getTime() &&
    existing.statedTotalCents === raw.statedTotalCents &&
    existing.method === raw.method &&
    existing.sourceDocumentId === sourceDocumentId;

  const replay = await tx.remittanceBatch.findFirst({ where: { orgId, requestId } });
  if (replay) {
    if (!sameFacts(replay)) {
      throw new PostPaymentError(
        "duplicate_conflict",
        "Batch request ID is already occupied by different facts",
      );
    }
    return { batch: replay, deduplicated: true };
  }

  if (customerId) {
    const customer = await tx.customer.findFirst({
      where: { id: customerId, orgId },
      select: { id: true },
    });
    if (!customer) throw new PostPaymentError("batch_mismatch", "Customer is not in this organization");
  }

  if (sourceDocumentId) {
    const document = await tx.document.findFirst({
      where: { id: sourceDocumentId, orgId },
      select: { id: true },
    });
    if (!document) {
      throw new PostPaymentError("provenance_not_found", "Source document is not in this organization");
    }
  }

  const data = {
    orgId,
    requestId,
    customerId,
    payerLabel,
    batchReference,
    receivedDate,
    statedTotalCents: raw.statedTotalCents,
    method: raw.method as PaymentMethod,
    sourceDocumentId,
  };
  await tx.$executeRawUnsafe("SAVEPOINT acc1_batch_insert");
  try {
    const batch = await tx.remittanceBatch.create({ data });
    await tx.$executeRawUnsafe("RELEASE SAVEPOINT acc1_batch_insert");
    return { batch, deduplicated: false };
  } catch (error) {
    await tx.$executeRawUnsafe("ROLLBACK TO SAVEPOINT acc1_batch_insert");
    await tx.$executeRawUnsafe("RELEASE SAVEPOINT acc1_batch_insert");
    if (!isUniqueViolation(error)) throw error;
    const winner = await tx.remittanceBatch.findFirst({ where: { orgId, requestId } });
    if (!winner || !sameFacts(winner)) {
      throw new PostPaymentError(
        "duplicate_conflict",
        "Batch request ID was concurrently occupied by different facts",
      );
    }
    return { batch: winner, deduplicated: true };
  }
}

export interface RemittanceBatchBalance {
  batchId: string;
  statedTotalCents: number;
  postedReceiptCents: number;
  activeReceiptCount: number;
  status: BatchStatus;
}

/** Caller follows the shared lock order: Financials → Payment → Batch. */
export async function recomputeRemittanceBatchTx(
  tx: Prisma.TransactionClient,
  orgId: string,
  batchId: string,
): Promise<RemittanceBatchBalance> {
  await tx.$queryRaw`
    SELECT id FROM "RemittanceBatch"
    WHERE id = ${batchId} AND "orgId" = ${orgId}
    FOR UPDATE
  `;
  const batch = await tx.remittanceBatch.findFirst({
    where: { id: batchId, orgId },
    select: { id: true, statedTotalCents: true, status: true, voidedAt: true },
  });
  if (!batch) throw new PostPaymentError("batch_not_found", "Remittance batch not found");

  const receipts = await tx.invoicePayment.aggregate({
    where: { orgId, remittanceBatchId: batchId, direction: "receipt", voidedAt: null },
    _sum: { amountCents: true },
    _count: { id: true },
  });
  const postedReceiptCents = receipts._sum.amountCents ?? 0;
  if (postedReceiptCents > POSTGRES_INT_MAX) {
    throw new PostPaymentError("invalid_amount", "Remittance receipt sum exceeds PostgreSQL Int capacity");
  }

  const activeReceiptCount = receipts._count.id;
  const status: BatchStatus = batch.voidedAt || batch.status === "voided"
    ? "voided"
    : activeReceiptCount === 0
      ? "open"
      : postedReceiptCents === batch.statedTotalCents
        ? "balanced"
        : "discrepant";
  if (!(BATCH_STATUSES as readonly string[]).includes(status)) {
    throw new PostPaymentError("batch_mismatch", `Invalid derived batch status ${status}`);
  }

  if (status !== batch.status) {
    const updated = await tx.remittanceBatch.updateMany({
      where: { id: batchId, orgId, status: batch.status },
      data: { status },
    });
    if (updated.count !== 1) {
      throw new PostPaymentError("batch_mismatch", "Remittance batch status changed concurrently");
    }
  }

  return {
    batchId,
    statedTotalCents: batch.statedTotalCents,
    postedReceiptCents,
    activeReceiptCount,
    status,
  };
}
