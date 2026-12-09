/**
 * AR-agent — the dunning OUTCOME vocabulary and the three predicate sets.
 *
 * ZERO IMPORTS (C-8). This module is imported by `"use client"` components
 * (agent-inbox-cards.tsx, billing-columns.tsx) AND by server modules, so it must
 * never pull in db/with-org/templates/anything. Keep it that way: one `import`
 * line here breaks `npm run build` while tsc and vitest stay green.
 *
 * WHY THIS FILE EXISTS (R2 fix + DEFECT_LOG C-17). Before this module the
 * vocabulary was a bare union in execute.ts and THREE call sites each re-derived
 * "did this touch reach the broker?" with their own `=== "sent"` filter
 * (run.ts:325, chase-list.ts:137, chase-list.ts:206) — the exact C-17 shape where
 * a fix lands in one place and the duplicated filters keep the old behaviour.
 * The predicates below are the single definition; the ESLint selectors added in
 * STAGE B stop a fourth copy from appearing.
 *
 * THE RENAME. "sent" became "accepted" and "bounced" was deleted. The plan's §9
 * rule is verbatim: "Accepted by provider, Delivered only with explicit evidence
 * … never Sent/Delivered from acceptance or recipient trust alone." Gmail
 * accepting a message proves it entered the owner's Sent mailbox; it does not
 * prove the broker received it. "delivered" is RESERVED and unwritten — it needs
 * a real DSN/read signal and a migration.
 */

/**
 * Everything DunningEvent.outcome may hold. Mirrored by the DB CHECK constraint
 * `DunningEvent_outcome_check` (C-1: the column comment used to say "validated
 * app-side" and the app-side validation was exactly what was wrong).
 */
export const DUNNING_OUTCOMES = [
  /** Gmail accepted the message and returned BOTH a messageId and a threadId. */
  "accepted",
  /** Possibly dispatched; no provider answer. NEVER upgraded by assumption. */
  "unknown",
  /** Provably not accepted — a definite refusal or a pre-dispatch fault. */
  "failed",
  /** Provably no bytes: the send attempt was never even claimed. */
  "not-sent",
  /** The broker has no address on file. */
  "skipped-no-email",
  /** The address is OCR-seeded (Customer.emailSource === "parsed"), so held. */
  "skipped-untrusted-email",
  /** Level-4 internal call-note. Never an email; channel is "telegram-digest". */
  "recorded",
] as const;

export type DunningOutcome = (typeof DUNNING_OUTCOMES)[number];

/**
 * DunningEvent.channel — "email" (a real broker message) | "telegram-digest"
 * (the level-4 call-note, surfaced in the owner's digest, never sent out).
 */
export const DUNNING_CHANNELS = ["email", "telegram-digest"] as const;
export type DunningChannel = (typeof DUNNING_CHANNELS)[number];

/**
 * (ii) THE REACHING SET — feeds the escalation ladder ONLY.
 *
 * Escalation is a permanent ratchet whose copy makes a factual claim to the
 * broker ("escalating from level 2 — prior touch unanswered"). That sentence is
 * only true if the prior touch demonstrably reached them, so `unknown` is
 * EXCLUDED: including it would rebuild the measured §5.1 fabricated ladder — a
 * climb to "flag for a human call" having never proven a single contact.
 *
 * `recorded` IS included: the level-4 call-note genuinely happened (a flag was
 * raised for a human) and stopping further auto-escalation is exactly its job.
 */
export const OUTCOMES_REACHING_BROKER = ["accepted", "recorded"] as const;

/**
 * (i) + (iii) THE POSSIBLY-REACHING SET — feeds the 4-day cooldown AND the blast
 * caps.
 *
 * Both ask "might something have landed in front of this broker?", so both must
 * include `unknown`. This is the fix for the measured §5.2 scenario where a
 * broker whose mail host is merely slow received the identical firm reminder
 * every single day: the ambiguous attempt now leaves a cooldown trace and spends
 * a cap slot, where the old `bounced` left neither.
 *
 * WHY (i)/(iii) AND (ii) GENUINELY DIFFER: excluding `unknown` from the ladder
 * does not license a duplicate tomorrow, because the cooldown set includes it
 * and blocks re-sending for four days. After four days, re-sending the SAME
 * level to a broker we cannot prove we reached is correct — a second attempt at
 * the same firmness, not an escalation built on an unproven premise.
 */
export const OUTCOMES_POSSIBLY_REACHING_BROKER = ["accepted", "unknown"] as const;

/**
 * Does this touch ratchet the escalation ladder (never-downgrade floor,
 * chooseLevel's staleness bump, priorLevel3Cycles)? REACHING set.
 */
export function countsTowardEscalationLevel(outcome: string): boolean {
  return (OUTCOMES_REACHING_BROKER as readonly string[]).includes(outcome);
}

/** Does this touch start the 4-day send cooldown? POSSIBLY-REACHING set. */
export function countsTowardCooldown(outcome: string): boolean {
  return (OUTCOMES_POSSIBLY_REACHING_BROKER as readonly string[]).includes(outcome);
}

/** Does this touch spend the org/broker daily blast budget? POSSIBLY-REACHING set. */
export function countsTowardBlastCap(outcome: string): boolean {
  return (OUTCOMES_POSSIBLY_REACHING_BROKER as readonly string[]).includes(outcome);
}

/**
 * THE INVARIANT, stated so a future edit has to break it deliberately:
 * `failed`, `not-sent`, `skipped-no-email` and `skipped-untrusted-email` appear
 * in NONE of the three sets. A provable non-send must never suppress a real
 * chase — no cooldown, no ladder ratchet, no cap consumption. The invoice is
 * re-proposed on the next UTC day with a fresh cap and authorization check.
 */

/**
 * The ONE owner-facing toast, shared by the Inbox cards and the billing table so
 * the two surfaces cannot drift again (C-17 — billing-columns.tsx used to
 * collapse everything except "sent" into "Approved.", making a failure invisible
 * there while the Inbox showed it).
 *
 * `status` is checked FIRST: an action still in "Sending" has NO committed
 * outcome yet, and reporting the in-memory one is the measured §5.3 defect (the
 * operator was shown one fact while the database recorded the opposite).
 *
 * `mailbox` is the C-18 deciding fact — which address the broker will see in the
 * From line. When it is absent we say "Sent." rather than inventing one.
 */
export function dunningOutcomeToast(
  status: string,
  outcome: string | null,
  mailbox?: string | null
): string {
  if (status === "Sending") {
    return "Approved — recording the result. Refresh in a moment.";
  }
  switch (outcome) {
    case "accepted":
      return mailbox ? `Sent from ${mailbox}.` : "Sent.";
    case "recorded":
      return "Recorded — flag for a call (no email sent).";
    case "unknown":
      return "Approved — Gmail did not confirm. Check your Sent folder; we will not re-send.";
    case "failed":
      return "Approved — the send failed. Nothing went out; check the Gmail connection.";
    case "not-sent":
      return "Approved — nothing was sent (interrupted before dispatch). It will be chased again.";
    case "skipped-no-email":
      return "Approved — no broker email on file, nothing sent.";
    case "skipped-untrusted-email":
      return "Approved — broker email is unverified, held (not sent).";
    default:
      return "Approved.";
  }
}

/**
 * One machine-readable sentence per outcome, for the AI-facing MCP surfaces
 * (get_broker_dossier / get_chase_list). The raw literal `accepted` shipped
 * unlabeled invites an assistant to read it as "delivered"; this is the label
 * that stops that.
 */
export function dunningOutcomeMeaning(outcome: string): string {
  switch (outcome) {
    case "accepted":
      return "the provider accepted the message; delivery to the broker is not confirmed";
    case "unknown":
      return "the send may or may not have gone out; no provider confirmation was received";
    case "failed":
      return "the send provably did not happen (the provider refused it or it faulted before dispatch)";
    case "not-sent":
      return "nothing was sent; the attempt was interrupted before it was ever claimed";
    case "skipped-no-email":
      return "no message was composed; the broker has no email address on file";
    case "skipped-untrusted-email":
      return "no message was sent; the broker address is unverified (OCR-seeded) and was held";
    case "recorded":
      return "an internal call-note was recorded for a human; no email exists";
    default:
      return "unrecognized outcome";
  }
}
