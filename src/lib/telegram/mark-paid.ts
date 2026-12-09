import { isDriverCollectionMethod } from "@/lib/collection-method";
import "server-only";

import type { Prisma } from "@prisma/client";
import { logAction, systemActor } from "@/lib/audit";
import { invoiceFaceValueCents } from "@/lib/money";
import { postPayment } from "@/lib/payments/post-payment";

export type TelegramMarkPaidResult = {
  updated: 0 | 1;
  alreadyPaid: boolean;
  missingAmount: boolean;
};

/**
 * Canonical Telegram compatibility path for the amount-less “Mark paid”
 * button. It serializes on Financials, defaults only from a positive stored
 * invoice gross, posts through ACC-1, and records the before/after audit in the
 * same caller-owned transaction. Replays never append or re-audit.
 */
export async function markPaidFromTelegramTx(
  tx: Prisma.TransactionClient,
  orgId: string,
  loadId: string,
  requestId: string,
  telegramUserId?: number,
): Promise<TelegramMarkPaidResult> {
  const locked = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM "Financials"
    WHERE "loadId" = ${loadId} AND "orgId" = ${orgId}
    FOR UPDATE
  `;
  if (locked.length === 0) {
    return { updated: 0, alreadyPaid: false, missingAmount: false };
  }

  const target = await tx.financials.findFirst({
    where: { loadId, orgId },
    select: {
      id: true,
      grossRate: true,
      invoiceAccessorialCents: true,
      invoiceStatus: true,
      paidAmountCents: true,
      load: { select: { paymentMethod: true } },
    },
  });
  if (!target) return { updated: 0, alreadyPaid: false, missingAmount: false };
  if (target.invoiceStatus === "Paid") {
    return { updated: 0, alreadyPaid: true, missingAmount: false };
  }
  const invoiceCents = invoiceFaceValueCents(
    target.grossRate,
    target.invoiceAccessorialCents,
  );
  if (invoiceCents <= 0) {
    return { updated: 0, alreadyPaid: false, missingAmount: true };
  }

  const posted = await postPayment(tx, orgId, {
    requestId: `telegram-callback:${requestId}`,
    financialsId: target.id,
    amountCents: invoiceCents,
    direction: "receipt",
    method: isDriverCollectionMethod(target.load.paymentMethod) ? "cod" : "unknown",
    receivedDate: new Date(),
    actorKind: "telegram",
  });
  await logAction(
    systemActor(orgId, "telegram", telegramUserId),
    {
      action: "financials.paid.bot",
      entityType: "Financials",
      entityId: loadId,
      changes: {
        before: {
          invoiceStatus: target.invoiceStatus,
          paidAmountCents: target.paidAmountCents,
        },
        after: {
          invoiceStatus: "Paid",
          paidAmountCents: posted.recompute.after.paidAmountCents,
        },
      },
      route: "telegram paid:",
    },
    tx,
  );
  return { updated: 1, alreadyPaid: false, missingAmount: false };
}
