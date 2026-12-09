/**
 * `recon.book_short_pay` and `recon.book_over_pay` — THE AMOUNT-DISAGREEMENT
 * BOOKINGS.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * WHAT CHANGED FROM THE LEGACY ENGINE, AND WHY IT IS ALLOWED TO
 * ────────────────────────────────────────────────────────────────────────────
 * `recon-agent/decide.ts` refuses these outright: "Short-pay / over-pay /
 * ambiguous / unmatched cards have NO money action… Amount disagreements are
 * PERMANENTLY human (roadmap §4.2) — the agent never books a short/over-pay."
 * That sentence is about **the AGENT**, and it is still true: nothing in this
 * file runs unattended, no model proposes an amount, and the only automatic
 * behaviour is a refusal.
 *
 * Owner ruling D4 is what changed: a HUMAN may now move money from inside the
 * queue, through a deterministic service, on a click. The doctrine that was
 * being protected — "no runtime LLM mutates money" — is untouched. The doctrine
 * that was NOT being protected, and which produced 71 unpriced archive-only
 * cards, was "the queue can only ever archive an exception". These two actions
 * are the closed loop for the most common exception in the corpus.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * THE TWO RULES THAT MAKE THEM SAFE
 * ────────────────────────────────────────────────────────────────────────────
 *  1. **NEVER CLAMP.** Both actions book `PaymentEvidence.amountCents` — the
 *     amount the payer's document actually named — unmodified. A short pay is
 *     NOT rounded up to the invoice (that would fabricate money that never
 *     arrived and quietly close a real receivable); an over pay is NOT rounded
 *     down to the invoice (`Financials.paidAmountCents`'s own schema comment:
 *     overpay "is legal and is NEVER clamped — the number is recorded as
 *     measured", and clamping would erase a credit the customer is owed).
 *     `money.ts`'s `openBalanceCents` is likewise unclamped and returns a
 *     NEGATIVE balance for an over pay, which is the honest statement "we hold
 *     $120 against a $100 invoice".
 *  2. **NEVER SILENTLY FORGIVE.** A short pay's remainder is a WRITE-OFF, and a
 *     write-off with no stated reason is indistinguishable from a mistake. The
 *     reason is required by the schema (server-side, C-2), and it is recorded
 *     twice: in the money audit row against the `Financials` id, and in the
 *     command receipt's summary. The delta is recorded as a NUMBER next to it,
 *     computed through `money.ts`, so "how much did we forgive on this invoice"
 *     is a query rather than an archaeology exercise.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * WHERE THE WRITE-OFF LIVES, stated plainly because it is a real limitation
 * ────────────────────────────────────────────────────────────────────────────
 * There is no `WriteOff` table in this schema and R7 adds no migration. The
 * write-off is therefore recorded as (a) the arithmetic fact — a `Paid` invoice
 * whose `paidAmountCents` is less than its `grossRate`, which `openBalanceCents`
 * reports exactly — and (b) an `AuditLog` row carrying the delta and the human's
 * reason. That is a durable domain trace outside the spine, which is what
 * contract §0 requires. It is NOT a general-ledger write-off account, and
 * anything that needs one should add the table rather than infer it from here.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * ONE INVOICE, ONE PAYMENT — the inherited house model, stated so it is a KNOWN
 * limitation rather than a surprise
 * ────────────────────────────────────────────────────────────────────────────
 * `markPaidTx` SETS `paidAmountCents`; it does not add to it. `Financials`
 * models a single settling payment per invoice (one `paidAmountCents`, one
 * `paidDate`, one `paymentReference`) and this schema has no payment-application
 * table anywhere. So booking a short pay on an invoice that already carried a
 * partial receipt REPLACES that figure rather than accumulating it, and the
 * write-off computed here is measured against the GROSS, not against a
 * remaining balance.
 *
 * That is the behaviour every existing mark-paid writer already has (the web
 * PUT, the Telegram bot, the QBO sync), and this action deliberately does not
 * fork it: a second, divergent notion of "how much has been received" would be
 * DEFECT_LOG C-17 with money in it. Split payments are a GL FOLLOW-UP needing a
 * payment-application table, not a special case bolted onto one handler — see
 * the "GL follow-up" note under C-5 in `docs/DEFECT_LOG.md`.
 */
import "server-only";

import type { z } from "zod";
import { MoneyError, openBalanceCents } from "@/lib/money";
import type { bookOverPayArgsSchema, bookShortPayArgsSchema } from "../catalog";
import type { InboxLocalExecuteContext, InboxLocalHandler } from "../handler-contract";
import { itemExposure } from "./common";
import {
  ReconBookRefusal,
  observeReconBooking,
  reconBookPrecondition,
  resolveReconBookSubject,
  writeReconBooking,
  type ReconBookSubject,
} from "./recon-common";

type ShortPayArgs = z.infer<typeof bookShortPayArgsSchema>;
type OverPayArgs = z.infer<typeof bookOverPayArgsSchema>;

/**
 * The signed difference between what was BILLED and what ARRIVED, through
 * `money.ts` and nowhere else.
 *
 * Positive = short (we billed more than we received). Negative = over.
 * `null` gross is refused rather than defaulted: without a billed amount there
 * is no difference to state, and a `?? 0` here would report the entire receipt
 * as a write-off (C-5).
 */
function differenceCents(subject: ReconBookSubject, actionId: string): number {
  if (subject.grossRateCents === null || !Number.isInteger(subject.grossRateCents)) {
    throw new MoneyError(
      `${actionId}: the matched invoice has no integer-cents gross ` +
        `(${JSON.stringify(subject.grossRateCents)}) — refusing to state a difference against nothing`
    );
  }
  return openBalanceCents(subject.grossRateCents, subject.receivedCents);
}

// ---------------------------------------------------------------------------
// recon.book_short_pay
// ---------------------------------------------------------------------------

export const bookShortPayHandler: InboxLocalHandler<ShortPayArgs> = {
  actionId: "recon.book_short_pay",
  effectClass: "local",
  summaryKeys: [
    "financialsId",
    "evidenceId",
    "paidAmountCents",
    "paidDate",
    "grossRateCents",
    "writeOffCents",
    "writeOffReason",
  ],
  exposure: itemExposure,
  preconditions: (tx, orgId, item) => reconBookPrecondition(tx, orgId, item),

  async execute(ctx: InboxLocalExecuteContext<ShortPayArgs>) {
    const subject = await resolveReconBookSubject(ctx.tx, ctx.orgId, ctx.item);
    const writeOffCents = differenceCents(subject, "recon.book_short_pay");

    // THE DIRECTION IS RE-CHECKED AGAINST THE NUMBERS, not merely against the
    // card's verb. The verb came from `actionTypeFor`, which splits an
    // amount-mismatch into short/over by comparing the same two values — so a
    // disagreement here means those values changed under the re-derive, and
    // booking a "short pay" that is actually an over pay would write the wrong
    // audit and the wrong sign into the ledger's story.
    if (writeOffCents <= 0) {
      throw new ReconBookRefusal(
        `recon.book_short_pay: the received amount (${subject.receivedCents}) is not less than the ` +
          `invoice (${subject.grossRateCents}) — this is not a short payment`
      );
    }

    const booked = await writeReconBooking(ctx.tx, {
      orgId: ctx.orgId,
      actor: ctx.actor,
      item: ctx.item,
      subject,
      now: ctx.now,
      balanceReduction: {
        direction: "shortpay",
        amountCents: writeOffCents,
        shortPayReasonCode: "unknown",
        notes: ctx.args.writeOffReason,
      },
      auditAction: "inbox.recon.booked_short_pay",
      auditExtra: {
        grossRateCents: subject.grossRateCents,
        receivedCents: subject.receivedCents,
        // The forgiven amount and WHY, together, on the money row itself.
        writeOffCents,
        writeOffReason: ctx.args.writeOffReason,
      },
    });

    return {
      effectRef: booked.financialsId,
      summary: {
        financialsId: booked.financialsId,
        evidenceId: subject.evidence.id,
        paidAmountCents: booked.paidAmountCents,
        paidDate: booked.paidDate,
        grossRateCents: subject.grossRateCents,
        writeOffCents,
        writeOffReason: ctx.args.writeOffReason,
      },
    };
  },

  observe: (tx, orgId, _item, record) =>
    observeReconBooking(tx, orgId, record, "booked_short_pay"),
};

// ---------------------------------------------------------------------------
// recon.book_over_pay
// ---------------------------------------------------------------------------

export const bookOverPayHandler: InboxLocalHandler<OverPayArgs> = {
  actionId: "recon.book_over_pay",
  effectClass: "local",
  summaryKeys: [
    "financialsId",
    "evidenceId",
    "paidAmountCents",
    "paidDate",
    "grossRateCents",
    "creditCents",
    "creditNote",
  ],
  exposure: itemExposure,
  preconditions: (tx, orgId, item) => reconBookPrecondition(tx, orgId, item),

  async execute(ctx: InboxLocalExecuteContext<OverPayArgs>) {
    const subject = await resolveReconBookSubject(ctx.tx, ctx.orgId, ctx.item);
    const difference = differenceCents(subject, "recon.book_over_pay");
    if (difference >= 0) {
      throw new ReconBookRefusal(
        `recon.book_over_pay: the received amount (${subject.receivedCents}) does not exceed the ` +
          `invoice (${subject.grossRateCents}) — this is not an over payment`
      );
    }
    // The credit is reported as a POSITIVE magnitude because that is how a human
    // reads "we hold $120 too much"; the LEDGER keeps the signed truth, in
    // `paidAmountCents > grossRate` and in `openBalanceCents`'s negative return.
    const creditCents = -difference;

    const booked = await writeReconBooking(ctx.tx, {
      orgId: ctx.orgId,
      actor: ctx.actor,
      item: ctx.item,
      subject,
      now: ctx.now,
      auditAction: "inbox.recon.booked_over_pay",
      auditExtra: {
        grossRateCents: subject.grossRateCents,
        receivedCents: subject.receivedCents,
        creditCents,
        creditNote: ctx.args.creditNote,
      },
    });

    return {
      effectRef: booked.financialsId,
      summary: {
        financialsId: booked.financialsId,
        evidenceId: subject.evidence.id,
        paidAmountCents: booked.paidAmountCents,
        paidDate: booked.paidDate,
        grossRateCents: subject.grossRateCents,
        creditCents,
        creditNote: ctx.args.creditNote,
      },
    };
  },

  observe: (tx, orgId, _item, record) =>
    observeReconBooking(tx, orgId, record, "booked_over_pay"),
};
