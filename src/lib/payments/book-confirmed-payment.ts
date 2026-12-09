/** Atomic envelope for the offline confirmed-payment booking command. SERVER-ONLY. */
import "server-only";

import type { Prisma } from "@prisma/client";
import type { OrgSession } from "@/lib/require-auth";
import { moneyEditChanges } from "@/lib/audit";
import { logActionCritical } from "@/lib/audit-critical";
import { markPaidTx } from "@/lib/financials/mark-paid";

export interface ConfirmedPaymentBooking {
  requestId: string;
  financialsId: string;
  amountCents: number;
  paidDate: Date;
  paymentReference: string | null;
  verifiedAgainst: Record<string, unknown>;
  /** Book ONLY a FULL payment of a still-unpaid invoice: refuse, on the LOCKED live row, an
   *  invoice already Paid or already carrying receipts, and refuse a requestId replay that
   *  posted nothing. The audit command decides from a snapshot taken before its loop, so without
   *  this a card approved (or a remittance booked) while it runs got a second full receipt. */
  onlyIfUnpaid?: boolean;
}

/** A booking this envelope refused to post — the state the caller decided from went stale, or
 *  the request was a replay. Not an infra fault: the caller reports it and moves on. */
export class ConfirmedPaymentRefused extends Error {
  readonly reason: "already_paid" | "already_receipted" | "replayed";
  constructor(reason: "already_paid" | "already_receipted" | "replayed", message: string) {
    super(message);
    this.name = "ConfirmedPaymentRefused";
    this.reason = reason;
  }
}

export async function bookConfirmedPaymentTx(
  tx: Prisma.TransactionClient,
  orgId: string,
  actor: OrgSession,
  input: ConfirmedPaymentBooking,
) {
  if (input.onlyIfUnpaid) {
    // Same lock markPaidTx takes (re-entrant inside this transaction): a concurrent booking of
    // this invoice waits here, and the read below sees its committed receipt. paidAmountCents is
    // the ledger-derived cache recompute-paid alone writes (C-30), inside the posting tx.
    await tx.$queryRaw`SELECT id FROM "Financials" WHERE id = ${input.financialsId} AND "orgId" = ${orgId} FOR UPDATE`;
    const live = await tx.financials.findFirst({
      where: { id: input.financialsId, orgId },
      select: { invoiceStatus: true, paidAmountCents: true },
    });
    if (live?.invoiceStatus === "Paid") {
      throw new ConfirmedPaymentRefused("already_paid", `Financials ${input.financialsId} is already Paid`);
    }
    if (live && (live.paidAmountCents ?? 0) > 0) {
      throw new ConfirmedPaymentRefused(
        "already_receipted",
        `Financials ${input.financialsId} already carries ${live.paidAmountCents} cents of receipts — a full payment would overpay`,
      );
    }
    // A missing row falls through: markPaidTx raises its typed not_found.
  }

  const result = await markPaidTx(tx, orgId, {
    requestId: input.requestId,
    financialsId: input.financialsId,
    amountCents: input.amountCents,
    paidDate: input.paidDate,
    paymentReference: input.paymentReference,
    method: "unknown",
    actorKind: "user",
    postedByUserId: actor.userId,
    postedByEmail: actor.email,
  });

  if (input.onlyIfUnpaid && result.deduplicated) {
    // The requestId is already on the ledger (a voided receipt counts), so nothing was posted.
    // Reporting that as a booking would claim money that never moved.
    throw new ConfirmedPaymentRefused(
      "replayed",
      `request ${input.requestId} is already on the ledger (payment ${result.paymentId}) — nothing posted`,
    );
  }

  if (!result.deduplicated) {
    await logActionCritical(
      actor,
      {
        action: "financials.mark_paid",
        entityType: "Financials",
        entityId: input.financialsId,
        changes: {
          ...(moneyEditChanges(
            result.before as unknown as Record<string, unknown>,
            result.after as unknown as Record<string, unknown>,
          ) ?? {}),
          verifiedAgainst: input.verifiedAgainst,
        },
        route: "scripts/audit/book-confirmed-payments.mts",
      },
      tx,
    );
  }

  return result;
}
