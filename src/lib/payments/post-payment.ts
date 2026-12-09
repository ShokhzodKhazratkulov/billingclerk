/** Canonical ACC-1 posting/reversal core. SERVER-ONLY. */
import "server-only";
import type { Prisma } from "@prisma/client";
import { invoiceArBalanceCents } from "@/lib/payments/payment-view";
import { isUniqueViolation } from "@/lib/prisma-errors";
import { PostPaymentError } from "@/lib/payments/payment-errors";
import {
  validatePostPaymentArgs,
  validatePostReversalArgs,
  type PostPaymentArgs,
  type PostReversalArgs,
  type ValidatedPostPaymentArgs,
} from "@/lib/payments/payment-input";
import {
  authorizeCanonicalPaymentWriteTx,
  bridgeLegacyCacheTx,
  findPostingReplayTx,
  lockFinancialsTx,
  samePosting,
  validatePostingLinksTx,
  type PaymentIdentity,
} from "@/lib/payments/payment-post-support";
import { recomputePaidTx, type RecomputeResult } from "@/lib/payments/recompute-paid";
import { recomputeRemittanceBatchTx } from "@/lib/payments/remittance-batch";

export { PostPaymentError } from "@/lib/payments/payment-errors";
export type { PostPaymentArgs, PostReversalArgs } from "@/lib/payments/payment-input";

export interface PostPaymentResult {
  payment: { id: string; orgId: string; financialsId: string };
  recompute: RecomputeResult;
  deduplicated: boolean;
}

async function duplicateResult(
  tx: Prisma.TransactionClient,
  orgId: string,
  args: ValidatedPostPaymentArgs,
  row: PaymentIdentity,
): Promise<PostPaymentResult> {
  if (!samePosting(row, args)) {
    throw new PostPaymentError(
      "duplicate_conflict",
      `postPayment: dedupe identity is occupied by payment ${row.id} with different facts`,
    );
  }
  const recompute = await recomputePaidTx(tx, orgId, args.financialsId, {
    transitionDate: args.receivedDate,
  });
  if (args.remittanceBatchId) {
    await recomputeRemittanceBatchTx(tx, orgId, args.remittanceBatchId);
  }
  return {
    payment: { id: row.id, orgId: row.orgId, financialsId: row.financialsId },
    recompute,
    deduplicated: true,
  };
}

/** Post one economic row under the canonical Financials lock. */
export async function postPayment(
  tx: Prisma.TransactionClient,
  orgId: string,
  rawArgs: PostPaymentArgs,
): Promise<PostPaymentResult> {
  const args = validatePostPaymentArgs(rawArgs);
  await authorizeCanonicalPaymentWriteTx(tx);
  const fin = await lockFinancialsTx(tx, orgId, args.financialsId);
  await bridgeLegacyCacheTx(tx, orgId, fin, args.receivedDate);

  const existing = await findPostingReplayTx(tx, orgId, args);
  if (existing) return duplicateResult(tx, orgId, args, existing);

  if (args.direction !== "receipt") {
    if (!args.shortPayNotes) {
      throw new PostPaymentError("invalid_adjustment_reason", "A credit or write-off requires an explicit reason");
    }
    const remaining = invoiceArBalanceCents(fin.grossRate, fin.paidAmountCents,
      fin.writeOffCents, fin.invoiceAccessorialCents);
    if (args.amountCents > remaining || fin.invoiceStatus === "Paid") {
      throw new PostPaymentError("adjustment_exceeds_balance", "A credit or write-off cannot exceed the remaining invoice balance");
    }
  }

  await validatePostingLinksTx(tx, orgId, fin, args);

  let payment: { id: string; orgId: string; financialsId: string };
  await tx.$executeRawUnsafe("SAVEPOINT acc1_payment_insert");
  try {
    payment = await tx.invoicePayment.create({
      data: { orgId, ...args },
      select: { id: true, orgId: true, financialsId: true },
    });
    await tx.$executeRawUnsafe("RELEASE SAVEPOINT acc1_payment_insert");
  } catch (error) {
    // The savepoint exists only around the statement that can hit one of the
    // idempotency unique indexes. Never try to roll back to a released
    // savepoint when cache/batch recomputation fails: PostgreSQL would replace
    // the useful domain error with "savepoint does not exist".
    await tx.$executeRawUnsafe("ROLLBACK TO SAVEPOINT acc1_payment_insert");
    await tx.$executeRawUnsafe("RELEASE SAVEPOINT acc1_payment_insert");
    if (!isUniqueViolation(error)) throw error;
    const winner = await findPostingReplayTx(tx, orgId, args);
    if (!winner) throw error;
    return duplicateResult(tx, orgId, args, winner);
  }

  if (
    args.referenceNumber &&
    (fin.paymentReference === null || fin.paymentReference.trim() === "")
  ) {
    await tx.financials.updateMany({
      where: { id: args.financialsId, orgId },
      data: { paymentReference: args.referenceNumber },
    });
  }
  const recompute = await recomputePaidTx(tx, orgId, args.financialsId, {
    transitionDate: args.receivedDate,
  });
  if (args.remittanceBatchId) {
    await recomputeRemittanceBatchTx(tx, orgId, args.remittanceBatchId);
  }
  return {
    payment,
    recompute,
    deduplicated: false,
  };
}

export interface PostReversalResult {
  reversal: { id: string; orgId: string; financialsId: string };
  recompute: RecomputeResult;
  deduplicated: boolean;
}

/** Soft-void one economic row and append exactly one audit-only reversal. */
export async function postReversal(
  tx: Prisma.TransactionClient,
  orgId: string,
  rawArgs: PostReversalArgs,
): Promise<PostReversalResult> {
  const args = validatePostReversalArgs(rawArgs);
  await authorizeCanonicalPaymentWriteTx(tx);
  const fin = await lockFinancialsTx(tx, orgId, args.financialsId, true);
  await tx.$queryRaw`
    SELECT id FROM "InvoicePayment"
    WHERE id = ${args.reversesPaymentId} AND "orgId" = ${orgId}
    FOR UPDATE
  `;
  const target = await tx.invoicePayment.findFirst({
    where: { id: args.reversesPaymentId, orgId },
    select: {
      id: true,
      amountCents: true,
      direction: true,
      method: true,
      voidedAt: true,
      financialsId: true,
      receivedDate: true,
      remittanceBatchId: true,
    },
  });
  if (!target) throw new PostPaymentError("reversal_target_not_found", "Payment to reverse was not found");
  if (target.financialsId !== args.financialsId) {
    throw new PostPaymentError("reversal_target_wrong_invoice", "Payment belongs to a different invoice");
  }
  if (target.direction === "reversal") {
    throw new PostPaymentError("reversal_target_is_reversal", "A reversal row cannot itself be reversed");
  }
  await bridgeLegacyCacheTx(tx, orgId, fin, new Date());
  if (target.voidedAt) {
    const replay = await tx.invoicePayment.findFirst({
      where: { orgId, reversesPaymentId: target.id, direction: "reversal" },
      select: {
        id: true,
        orgId: true,
        financialsId: true,
        voidReason: true,
        actorKind: true,
        postedByUserId: true,
        postedByEmail: true,
      },
    });
    if (
      replay &&
      replay.voidReason === args.voidReason &&
      replay.actorKind === args.actorKind &&
      replay.postedByUserId === args.postedByUserId &&
      replay.postedByEmail === args.postedByEmail
    ) {
      const recompute = await recomputePaidTx(tx, orgId, args.financialsId, {
        preserveLegacyWithoutLedger: false,
      });
      if (target.remittanceBatchId) {
        await recomputeRemittanceBatchTx(tx, orgId, target.remittanceBatchId);
      }
      return {
        reversal: replay,
        recompute,
        deduplicated: true,
      };
    }
    throw new PostPaymentError("reversal_target_already_voided", "Payment is already voided");
  }
  if (target.method !== args.method) {
    throw new PostPaymentError("invalid_method", "A reversal must preserve the original payment method");
  }
  if (target.remittanceBatchId) {
    await tx.$queryRaw`
      SELECT id FROM "RemittanceBatch"
      WHERE id = ${target.remittanceBatchId} AND "orgId" = ${orgId}
      FOR UPDATE
    `;
  }

  const now = new Date();
  const voided = await tx.invoicePayment.updateMany({
    where: { id: target.id, orgId, voidedAt: null },
    data: { voidedAt: now, voidReason: args.voidReason },
  });
  if (voided.count !== 1) {
    throw new PostPaymentError("reversal_target_already_voided", "Concurrent reversal won the payment row");
  }
  const reversal = await tx.invoicePayment.create({
    data: {
      orgId,
      requestId: `payment-reversal:${target.id}`,
      financialsId: args.financialsId,
      amountCents: target.amountCents,
      direction: "reversal",
      method: target.method,
      receivedDate: target.receivedDate,
      reversesPaymentId: target.id,
      voidReason: args.voidReason,
      actorKind: args.actorKind,
      postedByUserId: args.postedByUserId,
      postedByEmail: args.postedByEmail,
    },
    select: { id: true, orgId: true, financialsId: true },
  });
  const recompute = await recomputePaidTx(tx, orgId, args.financialsId, {
    preserveLegacyWithoutLedger: false,
  });
  if (target.remittanceBatchId) {
    await recomputeRemittanceBatchTx(tx, orgId, target.remittanceBatchId);
  }
  return {
    reversal,
    recompute,
    deduplicated: false,
  };
}
