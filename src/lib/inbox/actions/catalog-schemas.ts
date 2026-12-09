/**
 * THE ARGUMENT SCHEMAS of every registered inbox action, in one place.
 *
 * SPLIT FROM ./catalog.ts at the LOC ceiling when R7's nine money/exception
 * actions landed (docs/ENGINEERING_STANDARDS.md: a file at the limit is SPLIT on
 * a real seam, never allowlisted). The seam is honest — this module answers
 * "what may a caller send?", ./catalog.ts answers "what IS this action?" — and
 * ./catalog.ts re-exports every symbol here, so no importer changed.
 *
 * ZERO SERVER IMPORTS BY LAW (DEFECT_LOG C-8), for the same reason ./catalog.ts
 * is: `"use client"` code reads these to draw its inputs. `zod` only.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * THE RULE THAT SHAPES EVERY MONEY SCHEMA: **NO AMOUNT CROSSES THE WIRE.**
 * ────────────────────────────────────────────────────────────────────────────
 * Not one schema below accepts a cents value, a customer's whole-balance figure,
 * or an invoice id to book against. Every number a money handler writes is
 * re-derived SERVER-SIDE, inside the effect transaction, from the row the card is
 * about (DEFECT_LOG C-2 — the drawn control is never the gate; and C-5 — money
 * enters through `money.ts` from a measured row, never from a request body).
 *
 * A client-supplied `amountCents` would be the money analogue of the
 * storage-pointer IDOR this repo already shipped once: a value the server never
 * measured, written into the ledger because a caller asked. What the operator
 * genuinely contributes is JUDGEMENT — "yes, this short payment is settled",
 * "here is why we are writing the rest off" — and judgement is what these
 * schemas carry. Nothing else.
 */
import { z } from "zod";

/**
 * A snooze/dismissal REASON is mandatory and non-trivial. Contract §1.2:
 * "Dismissal IS a snooze with a reason and an expiry. There is no delete." A
 * reasonless dismissal is how 68 of 88 cards became invisible with nobody able
 * to say why.
 */
const reasonSchema = z
  .string()
  .trim()
  .min(4, "a snooze/dismissal reason is required")
  .max(500);

/**
 * A MONEY reason — the same shape, a longer floor, and a different sentence in
 * the error. A write-off or a recorded credit is a permanent statement about a
 * dollar figure in the ledger; "ok" is not one.
 */
const moneyReasonSchema = z
  .string()
  .trim()
  .min(8, "a written reason is required before money is written off or credited")
  .max(500);

export const snoozeArgsSchema = z
  .object({
    reason: reasonSchema,
    /** Bounded in the SCHEMA, not merely in the UI (C-2). 30 days is the
     *  ceiling: a card hidden for longer than a billing cycle is a delete
     *  wearing a snooze's clothes. */
    hours: z.number().int().min(1).max(24 * 30),
  })
  .strict();

export const dismissArgsSchema = z
  .object({
    reason: reasonSchema,
    /** Dismissal's default expiry is longer than a snooze's but still finite —
     *  the item RETURNS, keeping `firstSeenAt`, so nothing is quietly buried. */
    days: z.number().int().min(1).max(365),
  })
  .strict();

export const undismissArgsSchema = z.object({}).strict();

export const acknowledgeAlarmArgsSchema = z
  .object({
    /** What the operator checked. A pipeline alarm acknowledged with no note is
     *  indistinguishable from a mis-click, and this tier outranks every dollar
     *  figure. */
    note: reasonSchema,
  })
  .strict();

/**
 * THE PIPELINE ACK WINDOW, fixed HERE and never taken from the caller.
 *
 * A `Pipeline` item means intake is broken, which means every dollar figure on
 * the screen is a lie (contract §8). Letting the caller choose the duration
 * would let the loudest possible alarm be hidden for a month with one click, so
 * the server picks it: four hours, then the card comes back.
 */
export const PIPELINE_ACK_WINDOW_HOURS = 4;

// ---------------------------------------------------------------------------
// R7 — recon
// ---------------------------------------------------------------------------

/**
 * EMPTY, and that is the whole design of the booking path.
 *
 * `recon.book_payment` books the amount the PAYER'S DOCUMENT named, read from
 * `PaymentEvidence.amountCents` inside the effect transaction, against the
 * `Financials` row the LIVE re-derive selected. The operator's contribution is
 * the click; every number is measured. `recon-agent/decide.ts` has always worked
 * this way ("the EVIDENCE's measured amount — never a gross-default") and this
 * action is that engine with a different front door.
 */
export const bookPaymentArgsSchema = z.object({}).strict();

/**
 * A short pay books what ARRIVED and writes the difference off. The difference
 * is computed (`grossRate − received`, through `money.ts`); the REASON is the
 * one thing only a human can supply, and it is mandatory.
 *
 * "Never clamp, never silently forgive": there is no argument here that could
 * change the amount booked, and no way to take this action without stating why
 * the remainder is not being chased.
 */
export const bookShortPayArgsSchema = z
  .object({ writeOffReason: moneyReasonSchema })
  .strict();

/** An over pay records the measured receipt and NOTES the credit. Same rule:
 *  the credit figure is derived, the explanation is required. */
export const bookOverPayArgsSchema = z.object({ creditNote: moneyReasonSchema }).strict();

/**
 * The payer→customer link. `customerId` is OPTIONAL: omitted, the server uses
 * the customer the evidence row already resolved to at intake.
 *
 * THE PAYER KEY IS NEVER IN THIS SCHEMA. It is derived server-side from the
 * evidence's own `payerLabel` through `normalizePayerName`. A client-chosen key
 * could teach an alias for a payer the card does not concern — the same
 * client-supplied-pointer shape as the storage-key IDOR, applied to matching.
 */
export const linkPayerArgsSchema = z
  .object({ customerId: z.string().trim().min(1).max(60).nullish() })
  .strict();

/**
 * A human classification, never an AI confidence score. The action changes no
 * invoice and books no money; it says that this evidence row is unrelated to
 * Billing, so the reason still needs to be durable and reviewable rather than a
 * one-word way to make an inconvenient card disappear.
 */
export const classifyNotBillingArgsSchema = z
  .object({
    reason: z
      .string()
      .trim()
      .min(8, "explain why this evidence is not a Billing item")
      .max(500),
  })
  .strict();

/** Re-parse takes nothing: the source, the adapters and the bound are all
 *  server-side facts. */
export const retryParseArgsSchema = z.object({}).strict();

// ---------------------------------------------------------------------------
// R7 — verify
// ---------------------------------------------------------------------------

/**
 * EMPTY. The "parsed value" being accepted is the one the DOCUMENT carries
 * (`Document.parsedGrossCents`), re-read live inside the effect transaction and
 * compared against the finding that produced the card. A caller-supplied gross
 * would be a hand-typed number wearing an agent's evidence as a costume.
 */
export const acceptParsedValueArgsSchema = z.object({}).strict();

// ---------------------------------------------------------------------------
// R7 — ar
// ---------------------------------------------------------------------------

/**
 * EMPTY. Subject and body are RENDERED server-side from the live invoice set by
 * `ar-agent/templates.ts`; the recipient comes from the pinned dispatch record.
 * Accepting body text here would let a caller put arbitrary prose — or arbitrary
 * money figures — into a message this company sends to its customer.
 */
export const sendDunningArgsSchema = z.object({}).strict();

/** A dispute hold pauses the collections ladder for a fixed window the SERVER
 *  owns (`DISPUTE_HOLD_DAYS`). The operator supplies what the broker disputed. */
export const markDisputedArgsSchema = z.object({ reason: moneyReasonSchema }).strict();
