/** Governed "leave Paid" transition: reverse every active economic posting. */
import "server-only";

import { Prisma } from "@prisma/client";
import { postReversal } from "@/lib/payments/post-payment";
import {
  authorizeCanonicalPaymentWriteTx,
  bridgeLegacyCacheTx,
  lockFinancialsTx,
} from "@/lib/payments/payment-post-support";

export interface ReverseAllPaymentsArgs {
  financialsId: string;
  reason: string;
  postedByUserId: string;
  postedByEmail: string;
  now?: Date;
}

export async function reverseAllActivePaymentsTx(
  tx: Prisma.TransactionClient,
  orgId: string,
  args: ReverseAllPaymentsArgs,
) {
  const reason = args.reason.trim();
  if (!reason) throw new TypeError("A reversal reason is required when leaving Paid");

  await authorizeCanonicalPaymentWriteTx(tx);
  const fin = await lockFinancialsTx(tx, orgId, args.financialsId, true);
  await bridgeLegacyCacheTx(tx, orgId, fin, args.now ?? new Date());
  const active = await tx.invoicePayment.findMany({
    where: {
      orgId,
      financialsId: args.financialsId,
      voidedAt: null,
      // prisma-not-ok: InvoicePayment.direction is required; reversal rows are intentionally excluded.
      direction: { not: "reversal" },
    },
    orderBy: { id: "asc" },
    select: { id: true, method: true, remittanceBatchId: true },
  });

  // A batch can span invoices. Lock every batch touched by this reversal in
  // global id order before any payment row is changed, preventing two invoice
  // voids from walking shared batches in opposite order (A→B / B→A).
  const batchIds = [...new Set(
    active.flatMap((payment) => payment.remittanceBatchId ? [payment.remittanceBatchId] : []),
  )].sort();
  if (batchIds.length > 0) {
    await tx.$queryRaw(Prisma.sql`
      SELECT id FROM "RemittanceBatch"
      WHERE "orgId" = ${orgId} AND id IN (${Prisma.join(batchIds)})
      ORDER BY id
      FOR UPDATE
    `);
  }

  const reversalIds: string[] = [];
  for (const payment of active) {
    const result = await postReversal(tx, orgId, {
      financialsId: args.financialsId,
      reversesPaymentId: payment.id,
      voidReason: reason,
      method: payment.method,
      actorKind: "user",
      postedByUserId: args.postedByUserId,
      postedByEmail: args.postedByEmail,
    });
    reversalIds.push(result.reversal.id);
  }
  return { reversedCount: active.length, reversalIds };
}
