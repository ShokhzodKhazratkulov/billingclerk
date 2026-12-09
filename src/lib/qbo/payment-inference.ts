import "server-only";

import type { Prisma } from "@prisma/client";
import { isVoidableInvoiceStatus } from "@/lib/invoice-status";
import { formatUSD } from "@/lib/money";
import {
  authorizeCanonicalPaymentWriteIfEnabledTx,
  hasActiveEconomicPaymentTx,
  lockFinancialsTx,
} from "@/lib/payments/payment-post-support";

export type QboPaymentInferenceResult =
  | { applied: true; paymentReference: string | null }
  | { applied: false; reason: "stale" | "sealed" | "ledger_managed" };

/**
 * Persist QBO's amount-less "collected" inference without fabricating receipt
 * money. The Financials row is sealed first, a winning reference is preserved,
 * and any active economic ledger row makes the canonical ledger authoritative.
 *
 * Before ACC-1 activation the rollback trigger is inert. After activation this
 * current bundle marks the transaction as a supported writer; stale bundles do
 * not know the marker and remain fenced. This function never writes a cache or
 * InvoicePayment row.
 */
export async function applyQboCollectedInferenceTx(
  tx: Prisma.TransactionClient,
  orgId: string,
  args: {
    financialsId: string;
    qboDocId: string;
    feeAbsorbedCents: number;
    observedAt: Date;
  },
): Promise<QboPaymentInferenceResult> {
  const locked = await lockFinancialsTx(tx, orgId, args.financialsId, true);
  if (locked.qboDocId !== args.qboDocId || locked.paidDate !== null) {
    return { applied: false, reason: "stale" };
  }
  // Invoice void deliberately preserves QBO evidence while moving the local
  // invoice back to Pending. A stale QBO Balance=0 must never resurrect that
  // reverted invoice (or a cancelled load) as Paid.
  if (
    !isVoidableInvoiceStatus(locked.invoiceStatus) ||
    locked.load.status === "Cancelled"
  ) {
    return { applied: false, reason: "sealed" };
  }

  if (await hasActiveEconomicPaymentTx(tx, orgId, args.financialsId)) {
    return { applied: false, reason: "ledger_managed" };
  }

  await authorizeCanonicalPaymentWriteIfEnabledTx(tx);

  const feeNote = args.feeAbsorbedCents > 0
    ? `QuickPay fee ${formatUSD(args.feeAbsorbedCents)} absorbed`
    : null;
  const currentReference = locked.paymentReference?.trim() || null;
  const paymentReference = feeNote === null
    ? currentReference
    : currentReference?.includes(feeNote)
      ? currentReference
      : `${currentReference ?? ""}${currentReference ? " · " : ""}${feeNote}`;

  await tx.financials.update({
    // Tenant ownership, QBO identity and paidDate were all re-read under the
    // Financials row lock above. No competing writer can change them before
    // this update commits; RLS remains the database backstop on the bare id.
    where: { id: args.financialsId },
    data: {
      paidDate: args.observedAt,
      invoiceStatus: "Paid",
      ...(feeNote !== null ? { paymentReference } : {}),
    },
  });
  return { applied: true, paymentReference };
}
