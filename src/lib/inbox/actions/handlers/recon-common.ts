/**
 * THE RECON BOOKING SUBSTRATE — the live re-derive, the guarded money write and
 * the read-back that all three `recon.book_*` handlers share.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * THE PRECEDENT THIS FILE IS A PORT OF, and the one line that matters
 * ────────────────────────────────────────────────────────────────────────────
 * `src/lib/recon-agent/decide.ts`'s approve path, verbatim in behaviour:
 *
 *   "LIVE RE-DERIVE (GATE 2.5 mirror) — re-run the match for THIS evidence
 *    INSIDE this tx from fresh reads. The card's payload is a frozen snapshot,
 *    and the load could have been hand-marked Paid / edited / cancelled since
 *    the card was cut."
 *
 * The card being a frozen snapshot is not a recon quirk; it is what EVERY inbox
 * item is. So the rule is the same rule: **a booking may only commit while the
 * live matcher would still offer it.** The item's `(version, sourceFingerprint)`
 * CAS proves the CARD has not changed; this re-derive proves the WORLD the card
 * described has not changed. They are different facts and both are required —
 * a load hand-marked Paid in another tab moves no card and bumps no version.
 *
 * WHY THE RE-DERIVE RUNS TWICE (once in `preconditions`, once in `execute`), and
 * why that is not waste:
 *  · `preconditions` runs inside the claim, before any effect, and its `stale`
 *    verdict produces a CLEAN receipt — the executor expires the item to
 *    `Blocked` with a stated reason and stores a `stale_content` rejection. That
 *    is the operator-facing answer, and it must not be a stack trace.
 *  · `execute`'s re-derive is the AUTHORITY. It runs in the same transaction,
 *    immediately before `markPaidTx`, and on a mismatch it THROWS — which rolls
 *    back the claim, the command row and the audit together, because a booking
 *    that cannot prove its own match must leave nothing behind.
 * Deleting either one is a real regression: without the first, every drifted
 * card 500s at the operator; without the second, the window between the two
 * statements is a window in which money can be booked against a stale match.
 *
 * SERVER-ONLY.
 */
import "server-only";

import type { Prisma } from "@prisma/client";
import { MoneyError, openBalanceCents } from "@/lib/money";
import { logAction, moneyEditChanges } from "@/lib/audit";
import { markPaidTx, MarkPaidError } from "@/lib/financials/mark-paid";
import { postPayment } from "@/lib/payments/post-payment";
import { computeMatchesInTx } from "@/lib/recon-agent/match-boundary";
import { lockPayerCustomerNamespace } from "@/lib/recon-agent/payer-alias-store";
import {
  ACTIVE_EVIDENCE_STATUSES,
  actionTypeFor,
  EVIDENCE_STATUS,
  SOURCE_BACKED_EVIDENCE_METHODS,
} from "@/lib/recon-agent/constants";
import type { MatchResult } from "@/lib/recon-agent/match";
import type { InboxItemRow } from "../../command-rows";
import type {
  InboxActor,
  InboxEffectRecord,
  InboxObservation,
  InboxPreconditionResult,
} from "../handler-contract";
import { baseItemPrecondition } from "./common";

/** The evidence columns a booking reads. Explicit, never `include`. */
const EVIDENCE_SELECT = {
  id: true,
  status: true,
  payerLabel: true,
  claimedRef: true,
  normalizedRef: true,
  amountCents: true,
  evidenceDate: true,
  matchedFinancialsId: true,
  method: true,
  sourceDocumentId: true,
  sourceBrokerReplyId: true,
  rawExtract: true,
} as const;

export type ReconEvidenceRow = {
  id: string;
  status: string;
  payerLabel: string;
  claimedRef: string;
  normalizedRef: string;
  amountCents: number | null;
  evidenceDate: Date | null;
  matchedFinancialsId: string | null;
  method: string;
  sourceDocumentId: string | null;
  sourceBrokerReplyId: string | null;
  rawExtract: Prisma.JsonValue | null;
};

const ACTIVE_EVIDENCE_STATUS_SET = new Set<string>(ACTIVE_EVIDENCE_STATUSES);
const SOURCE_BACKED_METHOD_SET = new Set<string>(SOURCE_BACKED_EVIDENCE_METHODS);

/** Why a stored evidence row cannot cross the money boundary, or null when it
 * is in an active state and arrived through a supported source-backed path. */
export function reconEvidenceBookingIneligibility(evidence: ReconEvidenceRow): string | null {
  if (evidence.status === EVIDENCE_STATUS.sourceUnavailable) {
    return "this payment evidence was archived because its original source is unavailable";
  }
  if (
    evidence.sourceDocumentId === null &&
    evidence.sourceBrokerReplyId === null
  ) {
    return "this payment evidence has no verifiable source and cannot book money";
  }
  if (evidence.status === EVIDENCE_STATUS.consumed) {
    return "this payment evidence was already booked against an invoice";
  }
  if (!ACTIVE_EVIDENCE_STATUS_SET.has(evidence.status)) {
    return `this payment evidence is in terminal status "${evidence.status}"`;
  }
  if (!SOURCE_BACKED_METHOD_SET.has(evidence.method)) {
    return `payment evidence from method "${evidence.method}" is not eligible to book money`;
  }
  return null;
}

/**
 * The PaymentEvidence row an item is about.
 *
 * `evidenceId` is the denormalised join key the read path filters on; `entityId`
 * is the card's subject. Both are consulted because a producer that sets only
 * one of them is a producer bug, not a reason to book against the wrong row —
 * and because the R11 flip will write both. A card whose `entityType` is NOT
 * `PaymentEvidence` and which carries no `evidenceId` resolves to `null`, and
 * every caller treats that as `gone`.
 */
export async function loadReconEvidence(
  tx: Prisma.TransactionClient,
  orgId: string,
  item: InboxItemRow
): Promise<ReconEvidenceRow | null> {
  const id =
    item.evidenceId ?? (item.entityType === "PaymentEvidence" ? item.entityId : null);
  if (id === null || id.length === 0) return null;
  return tx.paymentEvidence.findFirst({ where: { orgId, id }, select: EVIDENCE_SELECT });
}

/** What the live matcher says about this evidence, right now, in this tx. */
export interface ReconLiveMatch {
  readonly result: MatchResult;
  /** The verb the sweep WOULD cut today — compared against the card's `kind`. */
  readonly actionType: string;
}

export async function deriveReconLiveMatch(
  tx: Prisma.TransactionClient,
  orgId: string,
  evidenceId: string
): Promise<ReconLiveMatch | null> {
  // The SAME namespace lock `recon-agent/decide.ts` takes before re-deriving:
  // the matcher resolves payer names against the live Customer + alias
  // namespace, and a customer insert mid-derive changes the answer.
  await lockPayerCustomerNamespace(tx);
  const [live] = await computeMatchesInTx(tx, orgId, [evidenceId]);
  if (!live) return null;
  return { result: live, actionType: actionTypeFor(live) };
}

/**
 * The precondition every `recon.book_*` action shares.
 *
 * FOUR WAYS TO REFUSE, all of them BEFORE an effect:
 *  1. the card moved (`baseItemPrecondition`);
 *  2. the evidence row is gone — `gone`, not `stale`: there is no subject left;
 *  3. the evidence was already CONSUMED — a booking already happened for it, and
 *     re-booking would be the double-book this whole system exists to prevent;
 *  4. the live verb no longer equals the card's `kind` — the sweep would offer
 *     something different today (already-paid, ambiguous, unmatched, or the
 *     other side of an amount mismatch), so this card is stale.
 */
export async function reconBookPrecondition(
  tx: Prisma.TransactionClient,
  orgId: string,
  item: InboxItemRow
): Promise<InboxPreconditionResult> {
  const base = await baseItemPrecondition(tx, orgId, item);
  if (base.outcome !== "fresh") return base;

  const evidence = await loadReconEvidence(tx, orgId, item);
  if (evidence === null) {
    return { outcome: "gone", reason: "the payment evidence this card judges no longer exists" };
  }
  const ineligibleReason = reconEvidenceBookingIneligibility(evidence);
  if (ineligibleReason !== null) {
    return {
      outcome: "stale",
      reason: ineligibleReason,
    };
  }

  const live = await deriveReconLiveMatch(tx, orgId, evidence.id);
  if (live === null) {
    return { outcome: "stale", reason: "the live matcher produced no result for this evidence" };
  }
  if (live.actionType !== item.kind) {
    return {
      outcome: "stale",
      reason:
        `the match re-derived as "${live.actionType}", not "${item.kind}" — ` +
        `the invoice or the evidence changed since this card was cut`,
    };
  }
  if (live.result.matchedFinancialsId === null) {
    return { outcome: "stale", reason: "the re-derived match names no invoice" };
  }
  if (evidence.amountCents === null) {
    // C-5: a NULL amount is UNKNOWN, never 0. There is nothing to book.
    return {
      outcome: "stale",
      reason: "the payment evidence names no amount, so there is nothing measured to book",
    };
  }
  return { outcome: "fresh", reason: "the live match still offers this booking" };
}

/** What `execute` re-derived and is about to write. */
export interface ReconBookSubject {
  readonly evidence: ReconEvidenceRow;
  readonly financialsId: string;
  /** The MEASURED amount the payer's document named. Integer cents, non-null —
   *  `resolveReconBookSubject` throws rather than returning an unknown. */
  readonly receivedCents: number;
  /** The invoice's billed amount as the live matcher read it, or null when the
   *  matcher could not resolve one. NEVER coerced to 0. */
  readonly grossRateCents: number | null;
}

/**
 * A booking that cannot prove its own match. Thrown INSIDE the effect
 * transaction, so the claim, the receipt and the audit roll back with it.
 *
 * It is deliberately a throw and not a return: by the time `execute` runs the
 * command row exists and the item is claimed, and there is no shape of "partly
 * booked" this system is willing to persist.
 */
export class ReconBookRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReconBookRefusal";
  }
}

/**
 * THE AUTHORITATIVE RE-DERIVE, run inside `execute` immediately before the money
 * write. See this module's header for why it is not the precondition repeated.
 */
export async function resolveReconBookSubject(
  tx: Prisma.TransactionClient,
  orgId: string,
  item: InboxItemRow
): Promise<ReconBookSubject> {
  const evidence = await loadReconEvidence(tx, orgId, item);
  if (evidence === null) {
    throw new ReconBookRefusal(`${item.kind}: the payment evidence vanished before the booking`);
  }
  const ineligibleReason = reconEvidenceBookingIneligibility(evidence);
  if (ineligibleReason !== null) {
    throw new ReconBookRefusal(`${item.kind}: ${ineligibleReason}`);
  }
  const live = await deriveReconLiveMatch(tx, orgId, evidence.id);
  if (live === null || live.actionType !== item.kind) {
    throw new ReconBookRefusal(
      `${item.kind}: the match re-derived as "${live?.actionType ?? "nothing"}" at write time`
    );
  }
  const financialsId = live.result.matchedFinancialsId;
  if (financialsId === null) {
    throw new ReconBookRefusal(`${item.kind}: the re-derived match names no invoice`);
  }
  const receivedCents = evidence.amountCents;
  if (receivedCents === null || !Number.isInteger(receivedCents)) {
    // C-5 at the money boundary: throw on garbage, never coerce. A `?? 0` here
    // would book a $0 payment that is indistinguishable from a real one.
    throw new MoneyError(
      `${item.kind}: payment evidence ${evidence.id} has no integer-cents amount ` +
        `(${JSON.stringify(receivedCents)}) — refusing to book an unmeasured payment`
    );
  }
  return {
    evidence,
    financialsId,
    receivedCents,
    grossRateCents: live.result.grossRateCents,
  };
}

/** What the money write produced, for the summary and the audit. */
export interface ReconBookOutcome {
  readonly financialsId: string;
  readonly paidAmountCents: number;
  readonly paidDate: string;
  /** `grossRate − received`, through `money.ts`. Positive = short, negative =
   *  over, and NULL when the gross could not be read (never 0 for unknown). */
  readonly openBalanceCents: number | null;
}

/**
 * The guarded money write, shared by all three bookings.
 *
 * IT IS `markPaidTx` AND NOTHING ELSE. That helper already owns the whole
 * mark-Paid contract — the `FOR UPDATE` row lock, the COD billed-unpaid refusal,
 * `paidDate` append-once, `paymentReference` fill-only-if-empty, the
 * affected-row branch and the read-back of what was actually written. A second
 * implementation here would be DEFECT_LOG C-17 with money in it.
 *
 * WHAT DIFFERS BETWEEN THE THREE ACTIONS IS ONLY THE AMOUNT'S PROVENANCE, and it
 * does not differ at all: every one of them passes the EVIDENCE'S MEASURED
 * `amountCents`. An exact match books it; a short pay books it (and writes the
 * remainder off); an over pay books it (and records the surplus). **No branch
 * clamps the number to the invoice in either direction** — the schema comment on
 * `Financials.paidAmountCents` is explicit that overpay "is legal and is NEVER
 * clamped — the number is recorded as measured", and clamping a short pay UP
 * would fabricate money that never arrived.
 */
export async function writeReconBooking(
  tx: Prisma.TransactionClient,
  args: {
    orgId: string;
    actor: InboxActor;
    item: InboxItemRow;
    subject: ReconBookSubject;
    now: Date;
    /** The audit action name — one per booking flavour, so a reader can filter
     *  "which invoices were short-paid" without parsing prose. */
    auditAction: string;
    /** Flavour-specific audit fields (the write-off amount + reason, the credit
     *  + note). Merged into the audit row's `after`, never into the money. */
    auditExtra: Record<string, string | number | null>;
    receiptFeeCents?: number | null;
    balanceReduction?: {
      direction: "shortpay" | "adjustment";
      amountCents: number;
      shortPayReasonCode?: "unknown";
      notes: string;
    };
  }
): Promise<ReconBookOutcome> {
  const { orgId, subject } = args;
  let booked;
  try {
    booked = await markPaidTx(tx, orgId, {
      requestId: `payment-evidence:${subject.evidence.id}:receipt`,
      financialsId: subject.financialsId,
      // THE MEASURED AMOUNT. Never a gross-default, never clamped.
      amountCents: subject.receivedCents,
      paidDate: subject.evidence.evidenceDate ?? args.now,
      paymentReference: subject.evidence.claimedRef,
      method: "unknown",
      feeCents: args.receiptFeeCents,
      actorKind: "recon-agent",
      paymentEvidenceId: subject.evidence.id,
    });
  } catch (e) {
    if (e instanceof MarkPaidError) {
      // A refusal on the STORED row (COD billed-unpaid, a corrupt amount). It is
      // a data contradiction, not a server fault — and it must roll the whole
      // transaction back, so it is re-thrown as the refusal type this lane
      // already understands.
      throw new ReconBookRefusal(`${args.item.kind}: ${e.reason} — ${e.message}`);
    }
    throw e;
  }

  if (args.balanceReduction) {
    await postPayment(tx, orgId, {
      requestId: `payment-evidence:${subject.evidence.id}:reduction:${args.balanceReduction.direction}`,
      financialsId: subject.financialsId,
      amountCents: args.balanceReduction.amountCents,
      direction: args.balanceReduction.direction,
      method: "offset",
      referenceNumber: subject.evidence.claimedRef,
      receivedDate: subject.evidence.evidenceDate ?? args.now,
      shortPayReasonCode: args.balanceReduction.shortPayReasonCode,
      shortPayNotes: args.balanceReduction.notes,
      actorKind: "user",
      postedByUserId: args.actor.userId,
      postedByEmail: args.actor.email,
    });
  }

  // Consume the evidence + stamp the matched invoice, in the SAME transaction as
  // the money write. An evidence row left `held` after its money landed is the
  // double-book waiting to happen.
  const consumed = await tx.paymentEvidence.updateMany({
    // Positive selection is the money-boundary CAS. A newly introduced
    // terminal status must fail closed here instead of becoming consumable just
    // because it is "not consumed" (C-1), and the retired paste method can
    // never win this write even if an old card survives cleanup.
    where: {
      orgId,
      id: subject.evidence.id,
      status: { in: [...ACTIVE_EVIDENCE_STATUSES] },
      method: { in: [...SOURCE_BACKED_EVIDENCE_METHODS] },
    },
    data: { status: EVIDENCE_STATUS.consumed, matchedFinancialsId: subject.financialsId },
  });
  if (consumed.count !== 1) {
    throw new ReconBookRefusal(
      `${args.item.kind}: the payment evidence could not be consumed (affected ${consumed.count}) — ` +
        `refusing to leave a booked payment re-bookable`
    );
  }

  const after = await tx.financials.findFirst({
    where: { id: subject.financialsId, orgId },
    select: {
      invoiceStatus: true,
      paidAmountCents: true,
      writeOffCents: true,
      paidDate: true,
      paymentReference: true,
    },
  });
  if (!after) {
    throw new ReconBookRefusal(`${args.item.kind}: invoice vanished after ledger posting`);
  }
  if (after.paidAmountCents === null || !Number.isInteger(after.paidAmountCents)) {
    throw new MoneyError(
      `${args.item.kind}: the invoice read back with a non-integer paid amount ` +
        `(${JSON.stringify(after.paidAmountCents)})`
    );
  }

  // The D2 money-edit audit — the before/after of exactly what moved. Written
  // inside this transaction, so it commits with the money or not at all.
  const changes =
    moneyEditChanges(
      {
        invoiceStatus: booked.before.invoiceStatus,
        paidAmountCents: booked.before.paidAmountCents,
        paidDate: booked.before.paidDate?.toISOString() ?? null,
        paymentReference: booked.before.paymentReference,
      },
      {
        invoiceStatus: after.invoiceStatus,
        paidAmountCents: after.paidAmountCents,
        writeOffCents: after.writeOffCents,
        paidDate: after.paidDate?.toISOString() ?? null,
        paymentReference: after.paymentReference,
        evidenceId: subject.evidence.id,
        inboxItemId: args.item.id,
        ...args.auditExtra,
      }
    ) ?? { before: {}, after: { invoiceStatus: after.invoiceStatus, ...args.auditExtra } };
  await logAction(
    { orgId, userId: args.actor.userId, email: args.actor.email, role: args.actor.role },
    { action: args.auditAction, entityType: "Financials", entityId: subject.financialsId, changes },
    tx
  );

  return {
    financialsId: subject.financialsId,
    paidAmountCents: after.paidAmountCents,
    paidDate: (after.paidDate ?? args.now).toISOString(),
    openBalanceCents:
      subject.grossRateCents === null
        ? null
        : openBalanceCents(
            subject.grossRateCents,
            after.paidAmountCents,
            after.writeOffCents ?? 0,
          ),
  };
}

/**
 * OBSERVE-BEFORE-RESOLVE for a booking: re-read the `Financials` row in a LATER
 * transaction and report what the committed columns actually say.
 *
 * The comparison instant and amount come from the RECORD — the values this
 * action's own effect committed — never from a fresh clock or a re-derive.
 * That is what lets ./reconcile.ts run this identical function, in a different
 * process, hours later, and get the identical answer.
 *
 * `changed` is FALSE unless the invoice is Paid AND carries exactly the cents
 * this booking wrote. A Paid row with a different amount is not this booking's
 * outcome; claiming it would be the comfortable lie contract §6 forbids.
 */
export async function observeReconBooking(
  tx: Prisma.TransactionClient,
  orgId: string,
  record: InboxEffectRecord,
  outcomeCode: string
): Promise<InboxObservation> {
  const financialsId = record.summary.financialsId;
  const expected = record.summary.paidAmountCents;
  const row =
    typeof financialsId === "string"
      ? await tx.financials.findFirst({
          where: { orgId, id: financialsId },
          select: { id: true, invoiceStatus: true, paidAmountCents: true, paidDate: true },
        })
      : null;
  const changed =
    row !== null &&
    row.invoiceStatus === "Paid" &&
    typeof expected === "number" &&
    row.paidAmountCents === expected &&
    row.paidDate !== null;

  return {
    changed,
    itemState: "Resolved",
    outcomeCode: changed ? outcomeCode : "booking_not_observed",
    outcomeRef: row?.id ?? null,
    observedState: {
      invoiceStatus: row?.invoiceStatus ?? null,
      paidAmountCents: row?.paidAmountCents ?? null,
      paidDate: row?.paidDate?.toISOString() ?? null,
    },
    reason: changed
      ? "the invoice was read back Paid for exactly the amount this booking wrote"
      : "the invoice does not read back as Paid for the amount this booking wrote",
  };
}
