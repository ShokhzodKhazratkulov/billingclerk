/**
 * `recon.book_payment` — THE EXACT-MATCH BOOKING, on a human's click.
 *
 * Owner ruling D4: "Does a human mutate money from inside the queue? **YES**,
 * through a deterministic service, on human approval, inside one transaction,
 * with a receipt. The doctrine preserved is *no runtime LLM mutates money*."
 * This is that action, and every word of the ruling is load-bearing here:
 *
 *  · DETERMINISTIC SERVICE — `markPaidTx`, the existing shared mark-Paid write,
 *    called with the evidence's MEASURED amount. No model is consulted at any
 *    point in this file, and no number reaches it from the request body.
 *  · ON HUMAN APPROVAL — the executor has already proven a live, active
 *    membership with a permitted role, under a row lock, inside this very
 *    transaction.
 *  · INSIDE ONE TRANSACTION — the money write, the evidence consume, the money
 *    audit, the `InboxCommand` receipt and the critical audit share ONE commit
 *    (`executor-local.ts` TX 1). There is no window in which a dollar has moved
 *    and nothing remembers it.
 *  · WITH A RECEIPT — and the receipt is not the proof. `observe()` re-reads
 *    `Financials` in a LATER transaction and the item resolves only from THAT
 *    (contract §6). A handler that returned "done" and had that believed is the
 *    exact failure this rebuild exists to kill.
 *
 * WHAT THIS ACTION IS NOT: a re-implementation. `recon-agent/decide.ts`'s approve
 * path has booked these payments in production for months; this handler is the
 * same engine behind the inbox's front door, with the frozen contract's
 * observe-before-resolve bolted on. The live re-derive, the amount provenance,
 * the reference enrichment and the evidence consume all live in
 * ./recon-common.ts precisely so there is ONE of each.
 */
import "server-only";

import type { z } from "zod";
import type { bookPaymentArgsSchema } from "../catalog";
import type { InboxLocalExecuteContext, InboxLocalHandler } from "../handler-contract";
import { itemExposure } from "./common";
import {
  ReconBookRefusal,
  observeReconBooking,
  reconBookPrecondition,
  resolveReconBookSubject,
  writeReconBooking,
} from "./recon-common";

type BookPaymentArgs = z.infer<typeof bookPaymentArgsSchema>;

/** §9's payment-reconciliation outcome vocabulary, verbatim: an exact booking is
 *  "Booked exact amount". Reused rather than re-worded so the inbox's outcome
 *  codes and the legacy queue's mean the same thing on the flip-day diff. */
const OUTCOME_BOOKED_EXACT = "booked_exact_amount";

export const bookPaymentHandler: InboxLocalHandler<BookPaymentArgs> = {
  actionId: "recon.book_payment",
  effectClass: "local",
  summaryKeys: [
    "financialsId",
    "evidenceId",
    "paidAmountCents",
    "paidDate",
    "openBalanceCents",
  ],
  exposure: itemExposure,
  preconditions: (tx, orgId, item) => reconBookPrecondition(tx, orgId, item),

  async execute(ctx: InboxLocalExecuteContext<BookPaymentArgs>) {
    const subject = await resolveReconBookSubject(ctx.tx, ctx.orgId, ctx.item);

    // AN EXACT-MATCH BOOKING MAY NEVER BOOK MORE THAN THE INVOICE.
    //
    // The comparison is one-sided ON PURPOSE, and the asymmetry is the
    // matcher's, not an oversight: `amountWithinFeeTolerance` accepts
    // `netExpected ≤ observed ≤ gross`, so a legitimate `exact` receipt can be
    // SHORT by up to the broker's factoring fee (that is the whole point of the
    // tolerance) but can never be OVER. Requiring strict equality here would
    // refuse every QuickPay payment this system was built to book.
    //
    // What it does catch is the corrupt/raced state the verb cannot describe:
    // an evidence amount that exceeds the invoice while the card still says
    // `recon_mark_paid`. That is an over-payment, it has its own verb and its
    // own required credit note, and booking it through this path would record a
    // credit nobody wrote a reason for.
    if (subject.grossRateCents !== null && subject.receivedCents > subject.grossRateCents) {
      throw new ReconBookRefusal(
        `recon.book_payment: the received amount (${subject.receivedCents}) exceeds the invoice ` +
          `(${subject.grossRateCents}) — that is an over-payment, and it has its own action`
      );
    }
    const feeCents = subject.grossRateCents === null
      ? 0
      : subject.grossRateCents - subject.receivedCents;

    const booked = await writeReconBooking(ctx.tx, {
      orgId: ctx.orgId,
      actor: ctx.actor,
      item: ctx.item,
      subject,
      now: ctx.now,
      receiptFeeCents: feeCents > 0 ? feeCents : null,
      balanceReduction: feeCents > 0
        ? {
            direction: "adjustment",
            amountCents: feeCents,
            notes: "Approved QuickPay/factoring fee from matched remittance tolerance",
          }
        : undefined,
      auditAction: "inbox.recon.booked_payment",
      auditExtra: {
        // NULL stays NULL (C-5): "the matcher could not read a gross" is a
        // finding, not a zero, and the audit row must not flatten it.
        grossRateCents: subject.grossRateCents,
        receivedCents: subject.receivedCents,
        feeCents,
      },
    });

    return {
      // The DOMAIN-side receipt: the `Financials` id, i.e. proof the effect
      // landed in a table that is not the command ledger (contract §0).
      effectRef: booked.financialsId,
      summary: {
        financialsId: booked.financialsId,
        evidenceId: subject.evidence.id,
        paidAmountCents: booked.paidAmountCents,
        paidDate: booked.paidDate,
        openBalanceCents: booked.openBalanceCents,
      },
    };
  },

  observe: (tx, orgId, _item, record) =>
    observeReconBooking(tx, orgId, record, OUTCOME_BOOKED_EXACT),
};
