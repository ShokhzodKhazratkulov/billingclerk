/** Tenant-scoped payment and remittance readers. SERVER-ONLY. */
import "server-only";

import type { Prisma } from "@prisma/client";
import { PostPaymentError } from "@/lib/payments/payment-errors";

export async function readInvoicePaymentsTx(
  tx: Prisma.TransactionClient,
  orgId: string,
  financialsId: string,
) {
  const financials = await tx.financials.findFirst({
    where: { id: financialsId, orgId },
    select: {
      id: true,
      grossRate: true,
      invoiceAccessorialCents: true,
      paidAmountCents: true,
      writeOffCents: true,
      invoiceStatus: true,
      invoiceVoidedAt: true,
      paidDate: true,
      paymentReference: true,
      load: { select: { id: true, loadNumber: true, customerName: true } },
    },
  });
  if (!financials) throw new PostPaymentError("not_found", "Invoice financials not found");

  const payments = await tx.invoicePayment.findMany({
    where: { orgId, financialsId },
    orderBy: [{ receivedDate: "desc" }, { createdAt: "desc" }, { id: "desc" }],
    select: {
      id: true,
      financialsId: true,
      remittanceBatchId: true,
      paymentEvidenceId: true,
      claimId: true,
      reversesPaymentId: true,
      amountCents: true,
      feeCents: true,
      direction: true,
      method: true,
      referenceNumber: true,
      receivedDate: true,
      shortPayReasonCode: true,
      shortPayNotes: true,
      actorKind: true,
      postedByEmail: true,
      voidedAt: true,
      voidReason: true,
      createdAt: true,
    },
  });
  return { financials, payments };
}

export async function readRemittanceBatchTx(
  tx: Prisma.TransactionClient,
  orgId: string,
  batchId: string,
) {
  const batch = await tx.remittanceBatch.findFirst({
    where: { id: batchId, orgId },
    select: {
      id: true,
      customerId: true,
      payerLabel: true,
      batchReference: true,
      receivedDate: true,
      statedTotalCents: true,
      method: true,
      sourceDocumentId: true,
      status: true,
      voidedAt: true,
      voidReason: true,
      createdAt: true,
      updatedAt: true,
      customer: { select: { id: true, name: true } },
      payments: {
        orderBy: [{ receivedDate: "asc" }, { createdAt: "asc" }, { id: "asc" }],
        select: {
          id: true,
          financialsId: true,
          amountCents: true,
          feeCents: true,
          direction: true,
          referenceNumber: true,
          receivedDate: true,
          voidedAt: true,
          financials: {
            select: { load: { select: { id: true, loadNumber: true, customerName: true } } },
          },
        },
      },
    },
  });
  if (!batch) throw new PostPaymentError("batch_not_found", "Remittance batch not found");
  return batch;
}
