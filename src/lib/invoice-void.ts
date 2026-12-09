/** Transactional invoice-void policy, including the ACC-1 payment seal. */
import "server-only";
import { authorizeInvoiceVoidTx } from "@/lib/invoice-void-cutover";

import type { Prisma } from "@prisma/client";
import { recordInvoiceDeliveryReset } from "@/lib/invoice-resend";
import { isVoidableInvoiceStatus } from "@/lib/invoice-status";
import { authorizeCanonicalPaymentWriteTx, hasActiveEconomicPaymentTx, lockFinancialsTx } from "@/lib/payments/payment-post-support";

const loadSelect = {
  id: true,
  loadNumber: true,
  financials: {
    select: { id: true, invoiceStatus: true, invoiceNumber: true },
  },
} satisfies Prisma.LoadSelect;

export interface VoidInvoiceArgs {
  loadId: string;
  reason: string;
  expectedInvoiceNumber: string | null;
  actor: { userId: string; email: string };
}

export type VoidInvoiceResult =
  | { kind: "not_found" }
  | { kind: "invalid_status"; priorStatus: string }
  | { kind: "conflict" }
  | { kind: "activity_present" }
  | {
      kind: "reverted";
      loadId: string;
      loadNumber: string | null;
      financialsId: string;
      priorStatus: string;
      priorInvoiceNumber: string | null;
      reversedPaymentCount: number;
      priorInvoice: {
        grossRate: number; invoiceAccessorialCents: number;
        invoicedAt: string | null; sentAt: string | null; dueDate: string | null;
        qboDocId: string | null;
      };
    };

/** Void/revert an unpaid invoice without undoing cash or posted adjustments.
 * A competing payment either sees the reverted seal or makes this void refuse.
 * The viewed invoice number prevents a stale dialog from voiding a reissue. */
export async function voidInvoiceTx(
  tx: Prisma.TransactionClient,
  orgId: string,
  args: VoidInvoiceArgs,
): Promise<VoidInvoiceResult> {
  if (!args.reason.trim() || args.reason.trim().length > 300) throw new TypeError("A bounded void reason is required");
  const observed = await tx.load.findFirst({
    where: { id: args.loadId, orgId },
    select: loadSelect,
  });
  if (!observed?.financials) return { kind: "not_found" };
  if (!isVoidableInvoiceStatus(observed.financials.invoiceStatus)) {
    return { kind: "invalid_status", priorStatus: observed.financials.invoiceStatus };
  }

  const fin = await lockFinancialsTx(tx, orgId, observed.financials.id, true);
  const locked = await tx.load.findFirst({
    where: { id: args.loadId, orgId },
    select: loadSelect,
  });
  if (!locked?.financials) return { kind: "not_found" };

  if (locked.financials.invoiceNumber !== args.expectedInvoiceNumber) return { kind: "conflict" };
  if ((fin.paidAmountCents ?? 0) > 0 || (fin.writeOffCents ?? 0) > 0 ||
      await hasActiveEconomicPaymentTx(tx, orgId, fin.id)) {
    return { kind: "activity_present" };
  }
  if (!isVoidableInvoiceStatus(locked.financials.invoiceStatus)) return { kind: "conflict" };
  await authorizeCanonicalPaymentWriteTx(tx);
  await authorizeInvoiceVoidTx(tx);

  const ready = await tx.load.findFirst({
    where: { id: args.loadId, orgId },
    select: loadSelect,
  });
  if (!ready?.financials) return { kind: "not_found" };
  if (!isVoidableInvoiceStatus(ready.financials.invoiceStatus)) {
    return { kind: "conflict" };
  }

  const priorStatus = ready.financials.invoiceStatus;
  const priorInvoiceNumber = ready.financials.invoiceNumber;
  const updated = await tx.financials.updateMany({
    where: {
      id: ready.financials.id,
      orgId,
      invoiceStatus: priorStatus,
    },
    // Preserve invoicedAt and every QBO field as historical/integration evidence.
    // A future createInvoice call allocates a fresh number for this un-billed load.
    data: { invoiceStatus: "Pending", invoiceNumber: null, invoiceVoidedAt: new Date() },
  });
  if (updated.count !== 1) return { kind: "conflict" };

  await recordInvoiceDeliveryReset(tx, orgId, ready.id);
  return {
    kind: "reverted",
    loadId: ready.id,
    loadNumber: ready.loadNumber,
    financialsId: ready.financials.id,
    priorStatus,
    priorInvoiceNumber,
    reversedPaymentCount: 0,
    priorInvoice: {
      grossRate: fin.grossRate, invoiceAccessorialCents: fin.invoiceAccessorialCents,
      invoicedAt: fin.invoicedAt?.toISOString() ?? null,
      sentAt: fin.sentAt?.toISOString() ?? null, dueDate: fin.dueDate?.toISOString() ?? null,
      qboDocId: fin.qboDocId,
    },
  };
}
