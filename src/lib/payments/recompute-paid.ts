/**
 * recompute-paid -- THE SINGLE WRITER of Financials.paidAmountCents and
 * Financials.writeOffCents.
 *
 * No other module may assign either column. The repo-wide guard
 * no-direct-paidAmountCents-write.test.ts enforces this (C-30, C-62).
 * SERVER-ONLY: runs inside a caller-supplied withOrg transaction.
 */
import "server-only";
import type { Prisma } from "@prisma/client";
import { deriveCanonicalPaymentState } from "@/lib/payments/payment-state";

const POSTGRES_INT_MAX = 2_147_483_647;

export interface RecomputeSnapshot {
  paidAmountCents: number | null;
  writeOffCents: number | null;
}

export interface RecomputeResult {
  before: RecomputeSnapshot;
  after: RecomputeSnapshot;
  becamePaid: boolean;
  becameUnpaid: boolean;
}

export class RecomputeError extends Error {
  readonly reason: "not_found" | "update_failed" | "cache_overflow";
  constructor(reason: "not_found" | "update_failed" | "cache_overflow", message: string) {
    super(message);
    this.name = "RecomputeError";
    this.reason = reason;
  }
}

export interface RecomputeOptions {
  /** Timestamp for a transition that newly closes the invoice. */
  transitionDate?: Date;
  /**
   * Keep an old-deployment cache when no ledger row exists yet. Reversal and
   * explicit un-pay flows pass false because their purpose is to clear it.
   */
  preserveLegacyWithoutLedger?: boolean;
}

/**
 * Recompute paidAmountCents and writeOffCents from the active ledger.
 * Called inside the caller's withOrg tx after any ledger mutation.
 * The caller must hold the Financials row FOR UPDATE before calling.
 *
 * Rolling-deploy: if no active ledger rows but a non-null legacy cache
 * exists, both caches are left unchanged (old code path not yet rewired).
 *
 * Status transitions:
 *   receipt+writeoff >= grossRate AND !Paid -> set Paid, stamp paidDate.
 *   receipt+writeoff <  grossRate AND  Paid -> reopen to Sent, clear paidDate.
 */
export async function recomputePaidTx(
  tx: Prisma.TransactionClient,
  orgId: string,
  financialsId: string,
  options: RecomputeOptions = {},
): Promise<RecomputeResult> {
  const fin = await tx.financials.findFirst({
    where: { id: financialsId, orgId },
    select: {
      id: true, grossRate: true, invoiceAccessorialCents: true, invoiceStatus: true,
      paidDate: true, paidAmountCents: true, writeOffCents: true,
      load: { select: { paymentMethod: true } },
    },
  });
  if (!fin) {
    throw new RecomputeError(
      "not_found",
      `recomputePaidTx: Financials ${financialsId} not found in org ${orgId}`,
    );
  }

  const before: RecomputeSnapshot = {
    paidAmountCents: fin.paidAmountCents,
    writeOffCents: fin.writeOffCents,
  };

  const receiptAgg = await tx.invoicePayment.aggregate({
    where: { orgId, financialsId, direction: "receipt", voidedAt: null },
    _sum: { amountCents: true },
    _count: { id: true },
  });
  const receiptCount = receiptAgg._count.id;
  const receiptSum = receiptAgg._sum.amountCents ?? 0;

  const writeOffAgg = await tx.invoicePayment.aggregate({
    where: { orgId, financialsId, direction: { in: ["shortpay", "adjustment"] }, voidedAt: null },
    _sum: { amountCents: true },
    _count: { id: true },
  });
  const writeOffCount = writeOffAgg._count.id;
  const writeOffSum = writeOffAgg._sum.amountCents ?? 0;

  if (receiptSum > POSTGRES_INT_MAX || writeOffSum > POSTGRES_INT_MAX) {
    throw new RecomputeError(
      "cache_overflow",
      `recomputePaidTx: active ledger sum exceeds PostgreSQL integer capacity ` +
        `(receipt=${receiptSum}, writeOff=${writeOffSum})`,
    );
  }

  const totalLedgerRows = await tx.invoicePayment.count({
    where: { orgId, financialsId },
  });

  // Rolling-deploy preservation applies only when this invoice has never had a
  // ledger row. Once a reversal exists, preserving the old cache would resurrect
  // the just-voided payment (the last-receipt reversal defect).
  if (
    totalLedgerRows === 0 &&
    fin.paidAmountCents !== null &&
    options.preserveLegacyWithoutLedger !== false
  ) {
    return {
      before,
      after: { paidAmountCents: fin.paidAmountCents, writeOffCents: fin.writeOffCents },
      becamePaid: false,
      becameUnpaid: false,
    };
  }

  const derived = deriveCanonicalPaymentState({
    grossRate: fin.grossRate,
    invoiceAccessorialCents: fin.invoiceAccessorialCents,
    invoiceStatus: fin.invoiceStatus,
    paymentMethod: fin.load.paymentMethod,
    receiptCents: receiptSum,
    receiptCount,
    writeOffCents: writeOffSum,
    writeOffCount,
  });
  const newPaid = derived.paidAmountCents;
  const newWriteOff = derived.writeOffCents;
  const nowFullyCovered = derived.fullyCovered;
  const currentlyPaid = fin.invoiceStatus === "Paid";

  let invoiceStatusUpdate: string | undefined;
  let paidDateUpdate: Date | null | undefined;

  if (nowFullyCovered && !currentlyPaid) {
    invoiceStatusUpdate = derived.invoiceStatus;
    paidDateUpdate = fin.paidDate ?? options.transitionDate ?? new Date();
  } else if (!nowFullyCovered && currentlyPaid) {
    // COD never enters the billed-unpaid lifecycle. A reversed cash collection
    // returns it to Pending; a billed invoice reopens to Sent.
    invoiceStatusUpdate = derived.invoiceStatus;
    paidDateUpdate = null;
  }

  const updateData: Prisma.FinancialsUpdateManyMutationInput = {
    paidAmountCents: newPaid,
    writeOffCents: newWriteOff,
    ...(invoiceStatusUpdate !== undefined ? { invoiceStatus: invoiceStatusUpdate } : {}),
    ...(paidDateUpdate !== undefined ? { paidDate: paidDateUpdate } : {}),
  };

  const updated = await tx.financials.updateMany({
    where: { id: financialsId, orgId },
    data: updateData,
  });

  if (updated.count !== 1) {
    throw new RecomputeError(
      "update_failed",
      `recomputePaidTx: expected 1 row, got ${updated.count} (id=${financialsId})`,
    );
  }

  const written = await tx.financials.findFirst({
    where: { id: financialsId, orgId },
    select: {
      invoiceStatus: true,
      paidAmountCents: true,
      writeOffCents: true,
    },
  });
  if (!written) {
    throw new RecomputeError(
      "not_found",
      `recomputePaidTx: Financials ${financialsId} vanished after update`,
    );
  }

  return {
    before,
    after: {
      paidAmountCents: written.paidAmountCents,
      writeOffCents: written.writeOffCents,
    },
    becamePaid: !currentlyPaid && written.invoiceStatus === "Paid",
    becameUnpaid: currentlyPaid && written.invoiceStatus !== "Paid",
  };
}
