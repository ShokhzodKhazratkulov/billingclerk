import type { Prisma } from "@prisma/client";

/** Fill a manual reference without overwriting a concurrent recon/QBO winner. */
export async function claimPaymentReference(
  tx: Prisma.TransactionClient,
  orgId: string,
  financialsId: string,
  paymentReference: string
): Promise<string | null> {
  // Postgres re-checks this predicate after waiting on a concurrent row lock.
  const claimed = await tx.financials.updateMany({
    where: {
      id: financialsId,
      orgId,
      OR: [{ paymentReference: null }, { paymentReference: "" }],
    },
    data: { paymentReference },
  });
  if (claimed.count === 1) return paymentReference;

  const winner = await tx.financials.findFirst({
    where: { id: financialsId, orgId },
    select: { paymentReference: true },
  });
  return winner?.paymentReference ?? null;
}
