/**
 * INBOX CONTRACT — the frozen vocabulary of the Agent Inbox spine (C0).
 *
 * ZERO SERVER IMPORTS BY LAW (DEFECT_LOG C-8). This module is imported by the
 * migration-predicate pin test today and by `"use client"` list/detail
 * components later; a single transitive import of `db` / `with-org` / `qbo` /
 * `pg` here breaks `npm run build` with "Can't resolve 'dns'/'fs'" while tsc
 * and vitest stay green. Nothing in this file may import anything but types.
 *
 * The prose contract, its rationale, and the owner-ruling ledger live in
 * `docs/INBOX_CONTRACT.md`. This file is the machine-readable half: the values
 * the database predicate, the executor and the read path must all agree on.
 */

/**
 * Every state an InboxItem may occupy.
 *
 * Open        — derived, undecided, visible.
 * Processing  — a command holds it (claimed); NOT re-decidable.
 * Escalated   — aged past the escalation window; promotes a tier, never expires.
 * Blocked     — a precondition the system cannot clear itself (see blockedReason).
 * Suppressed  — SNOOZED WITH A REASON until suppressedUntil. Not a delete, not
 *               terminal, and deliberately NOT slot-releasing (see below).
 * Resolved    — THE ONLY TERMINAL STATE.
 */
export const ITEM_STATES = [
  "Open",
  "Processing",
  "Escalated",
  "Blocked",
  "Suppressed",
  "Resolved",
] as const;
export type InboxItemState = (typeof ITEM_STATES)[number];

/**
 * THE PINNED TERMINAL LIST. Load-bearing in three places that must never drift:
 *
 *  1. the two hand-written partial uniques
 *     (`prisma/migrations/20260818230000_inbox_spine/migration.sql`) whose
 *     predicate is `"state" <> 'Resolved'` — i.e. every NON-terminal state
 *     HOLDS the item's dedupe slot;
 *  2. the executor, which may only write `Resolved` from an observed domain
 *     read (`docs/INBOX_CONTRACT.md` — observe-before-resolve);
 *  3. `spine-schema.db.test.ts`, which asserts this array equals `['Resolved']`
 *     AND that the migration text still carries the matching predicate.
 *
 * WHY `<>` AND NOT AN `IN (...)` LIST (deliberate inversion of Design B):
 * the states that must HOLD the slot are the growing set; the terminal set is
 * exactly one value. An `IN` list that forgets a newly added non-terminal state
 * SILENTLY permits a duplicate card (the 68/88 hiding failure, inverted); a
 * `<>` list that forgets a newly added terminal state merely holds a slot too
 * long, which surfaces as a MISSING card and gets reported. Choose the loud
 * failure. Adding a second terminal state is therefore a contract change: this
 * constant, the migration predicate, and the pin test move together.
 */
export const TERMINAL_STATES = ["Resolved"] as const satisfies readonly InboxItemState[];
export type InboxTerminalState = (typeof TERMINAL_STATES)[number];

export function isTerminalItemState(state: string): boolean {
  return (TERMINAL_STATES as readonly string[]).includes(state);
}

/** Non-terminal = holds the dedupe slot. Derived, never hand-listed. */
export const SLOT_HOLDING_STATES: readonly InboxItemState[] = ITEM_STATES.filter(
  (s) => !isTerminalItemState(s)
);

/**
 * Execution progress of the effect a decision dispatched. Distinct from `state`
 * on purpose: an item can be Processing (state) and Dispatched (execution) at
 * once, and `Unverified` is an honest terminal-ish execution outcome that the
 * item's own state must NOT read as Resolved.
 */
export const EXECUTION_STATES = [
  "NotStarted",
  "Dispatched",
  "Effected",
  "Verified",
  "Unverified",
  "Failed",
] as const;
export type InboxExecutionState = (typeof EXECUTION_STATES)[number];

/**
 * Command lifecycle, carried over from AttentionCommand (schema.prisma:3419).
 * Terminal states are never re-entered; `Unknown`'s only exit is `Reconciled`.
 * On the LOCAL lane `Unknown` is unreachable by construction (effect + receipt
 * share one commit) — that is the point of the two-lane split.
 */
export const COMMAND_STATES = [
  "Processing",
  "Succeeded",
  "Failed",
  "Unknown",
  "Reconciled",
  "Rejected",
] as const;
export type InboxCommandStatus = (typeof COMMAND_STATES)[number];

export const COMMAND_TERMINAL_STATES = [
  "Succeeded",
  "Failed",
  "Reconciled",
  "Rejected",
] as const satisfies readonly InboxCommandStatus[];

/**
 * WHERE the effect commits, recorded on the command ROW (never inferred from
 * the action key at read time, so a later catalog edit cannot retroactively
 * re-describe how a past decision committed).
 *
 * "local"  — the effect is a database write in the same transaction as the
 *            command receipt and the critical audit. ONE commit.
 * "remote" — the effect crosses an irreversible boundary (SMTP today, and only
 *            dunning). Requires the claim/stamp/settle sandwich.
 */
export const EFFECT_LOCALITIES = ["local", "remote"] as const;
export type InboxEffectLocality = (typeof EFFECT_LOCALITIES)[number];

/**
 * Priority tiers, highest first. "Pipeline" outranks every dollar figure
 * because a drought means the dollar figures are lies.
 */
export const PRIORITY_TIERS = ["Pipeline", "Now", "Today", "Review", "Later"] as const;
export type InboxPriorityTier = (typeof PRIORITY_TIERS)[number];

/** Materialised sort band so the composite index carries the whole sort key. */
export const EXPOSURE_BAND_PRICED = 0;
export const EXPOSURE_BAND_UNPRICED = 1;

/**
 * `exposureBand` IS A CLOSED TWO-VALUE VOCABULARY: {0, 1}. Nothing else is a
 * band, and this is LAW, not convention.
 *
 * WRITE-TIME ENFORCEMENT, for every producer and repricer:
 *   - the database CHECK is
 *       CONSTRAINT "InboxItem_exposure_band_coherent"
 *         CHECK (("exposureCents" IS NULL) = ("exposureBand" = 1))
 *     which pins the meaning of `1` and, by implication, forces a priced row to
 *     be `0` — but the column's TYPE is a plain `Int`, so the CHECK alone does
 *     NOT reject a `2`, a `-1`, or a `7` on a row whose cents are non-null. Each
 *     of those satisfies "(cents IS NULL) = (band = 1)" perfectly well while
 *     sorting BELOW every unpriced card in `exposureBand ASC` — an item with
 *     real money on it, filed under the section the UI labels "we could not
 *     price these", or below it entirely.
 *   - so writers must derive the band, never invent it: `exposureBandFor()` in
 *     `src/lib/inbox/exposure.ts` is the only sanctioned source, and both
 *     columns must be set in ONE statement (see `reprice.ts`).
 *   - readers that accept a band from OUTSIDE the database — today the signed
 *     keyset cursor (`src/lib/inbox/cursor.ts`) — validate against this list and
 *     fail closed, because a cursor carrying band `2` describes a keyset
 *     position no row can occupy.
 */
export const EXPOSURE_BANDS = [EXPOSURE_BAND_PRICED, EXPOSURE_BAND_UNPRICED] as const;
export type InboxExposureBand = (typeof EXPOSURE_BANDS)[number];

export function isExposureBand(value: number): value is InboxExposureBand {
  return (EXPOSURE_BANDS as readonly number[]).includes(value);
}

/**
 * dedupeKey = SEMANTIC card-class identity declared by the producing agent —
 * NOT a payload hash. (`proposalHash` separately carries the content hash that
 * decides whether an existing open item is updated in place and its `version`
 * bumped.) A hash-shaped key cannot express "one open card per (load, check
 * type)": two verify runs extracting slightly different amounts hash
 * differently and both get a card.
 *
 * Every registered producer declares its formula HERE, in one place. The `v1`
 * segment is a formula version: changing what a key means is a new version, so
 * old open items keep their slot instead of silently colliding with new ones.
 */
export const DEDUPE_KEY_VERSION = "v1";

/**
 * ":" IS THE FIELD SEPARATOR, so it may never appear INSIDE a segment.
 * `checkType` is producer-declared free-ish text today; a value like
 * `"amount:gross"` would make `verify:v1:<loadId>:amount:gross` and
 * `verify:v1:<loadId>:amount` + a `gross` suffix indistinguishable — two card
 * CLASSES aliasing onto one dedupe slot, which is a silently-swallowed card
 * (the failure mode the whole partial unique exists to make loud). Throw at the
 * boundary instead of minting an ambiguous key (C-5's "throw on garbage" rule
 * applied to an identity string).
 */
function seg(value: string, field: string): string {
  if (!value) throw new Error(`inboxDedupeKey: ${field} must be non-empty`);
  if (value.includes(":")) {
    throw new Error(
      `inboxDedupeKey: ${field} must not contain ":" (the segment separator); got ${JSON.stringify(value)}`
    );
  }
  return value;
}

/**
 * R11 ADDITION — the ONE segment that cannot be `seg()`-checked, and why.
 *
 * The recon needs-review card (the COLLECTION-FIRST fallback: an email that
 * passed the relevance net but yielded zero `PaymentEvidence` rows) has no
 * evidence id to key on. Its run-stable identity is the RFC822 `Message-ID`,
 * which is attacker-influenced free text and routinely contains ":" — so
 * `seg()` would throw on legitimate mail and the card would be LOST, which is
 * the exact opposite of the collection-first invariant that card exists to
 * honour ("nothing a poller collected is silently dropped").
 *
 * So this segment is ESCAPED rather than rejected, and the escaping is
 * INJECTIVE (`%` first, then `:`) — the property `seg()` was protecting. Two
 * different message ids can never encode to the same segment, so two card
 * classes can never alias onto one dedupe slot. No hashing: `contract.ts` may
 * not import `node:crypto` (C-8 — it is imported by `"use client"` code), and a
 * reversible encoding also keeps the key readable in a `psql` dump.
 */
function encodeSeg(value: string, field: string): string {
  if (!value) throw new Error(`inboxDedupeKey: ${field} must be non-empty`);
  return value.replaceAll("%", "%25").replaceAll(":", "%3A");
}

export const inboxDedupeKey = {
  /** verify-agent: one open card per (load, check type). */
  verify: (loadId: string, checkType: string) =>
    `verify:${DEDUPE_KEY_VERSION}:${seg(loadId, "loadId")}:${seg(checkType, "checkType")}`,
  /** recon-agent: one open card per piece of payment evidence. */
  recon: (evidenceId: string) => `recon:${DEDUPE_KEY_VERSION}:${seg(evidenceId, "evidenceId")}`,
  /**
   * R11 ADDITION — recon-agent's COLLECTION-FIRST needs-review card, keyed by
   * the run-stable email identity (never a freshly-minted Document cuid, which
   * changes every run and would defeat the dedupe entirely — the measured
   * finding recorded in `gmail-review-surface.ts`). Namespaced under `review:`
   * so it can never collide with `recon:v1:<evidenceId>`: an evidence id is a
   * cuid and cannot be the literal `review`.
   */
  reconNeedsReview: (sourceKey: string) =>
    `recon:${DEDUPE_KEY_VERSION}:review:${encodeSeg(sourceKey, "sourceKey")}`,
  /** ar-agent outbound: one open dunning draft per invoice. */
  arDunning: (financialsId: string) =>
    `ar:${DEDUPE_KEY_VERSION}:${seg(financialsId, "financialsId")}:dunning`,
  /** ar-agent inbound: one open triage card per received broker reply. */
  arReply: (messageId: string) =>
    `ar:${DEDUPE_KEY_VERSION}:reply:${seg(messageId, "messageId")}`,
  /**
   * R3 ADDITION — the intake-signal watcher (`src/lib/inbox/pipeline-alarms.ts`).
   * One open card per (stream, alarm type): a stream that is currently in
   * Drought does not also need a second, third… Degradation card once it
   * recovers partially and relapses — the SAME slot is reused across the
   * whole episode until a closed window observes recovery.
   */
  pipeline: (streamKey: string, alarmType: string) =>
    `pipeline:${DEDUPE_KEY_VERSION}:${seg(streamKey, "streamKey")}:${seg(alarmType, "alarmType")}`,
} as const;

/** Producers that MUST have a dedupeKey formula above (totality is tested). */
export const DEDUPE_PRODUCERS = [
  "verify",
  "recon",
  "reconNeedsReview",
  "arDunning",
  "arReply",
  "pipeline",
] as const;

/**
 * R7 ADDITION — THE CARD-KIND VOCABULARY (`InboxItem.kind`).
 *
 * Additive in exactly the way §3's pipeline row was: it names content the frozen
 * contract already enumerates (the producer table in §3 and the alarm tier in
 * §8) rather than changing any signed rule. The strings are NOT invented here —
 * every one of them is the verb the corresponding legacy producer already writes
 * on `AgentAction.actionType`, so the R11 flip re-derives cards under the same
 * names the queue has always used:
 *
 *   recon  → `RECON_ACTION_TYPES` (src/lib/recon-agent/constants.ts)
 *   verify → `VERIFY_ACTION_TYPE` (src/lib/verify-agent/checks.ts)
 *   ar     → `ACTION_SEND_DUNNING` + the reply-triage family
 *   watch  → `PIPELINE_ALARM_KIND` (src/lib/inbox/pipeline-alarms.ts)
 *
 * WHY IT IS A CLOSED LIST AND WHY THAT MATTERS. `src/lib/inbox/actions/action-totality.test.ts`
 * asserts that EVERY kind here either has a registered action that names it (an
 * action whose `appliesToKinds` is not the universal `"*"`, and whose `mutates`
 * is non-empty) or sits on a SHRINK-ONLY allowlist. That is the guard against
 * the failure this whole rebuild exists to kill: a card class that renders, ranks
 * and counts — and that nobody can actually do anything about. The 88-card queue
 * was mostly that. A new kind added without an action is a BUILD failure, not a
 * discovery made by an operator clicking a card that offers nothing.
 *
 * `"*"` is deliberately NOT a member: it is the wildcard an action declares, not
 * a kind an item can carry.
 */
export const INBOX_ITEM_KINDS = [
  // recon-agent (src/lib/recon-agent/constants.ts RECON_ACTION_TYPES)
  "recon_mark_paid",
  "recon_short_pay",
  "recon_over_pay",
  "recon_already_paid",
  "recon_ambiguous",
  "recon_unmatched",
  "recon_needs_review",
  // verify-agent (src/lib/verify-agent/checks.ts VERIFY_ACTION_TYPE)
  "verify_gross_mismatch",
  "verify_no_doc",
  "verify_post_doc_drift",
  "verify_vin_mismatch",
  "verify_route_mismatch",
  "verify_parse_unconfirmed",
  // ar-agent
  "ar_dunning_draft",
  "ar_reply_triage",
  // pipeline watcher (R3)
  "pipeline_alarm",
] as const;
export type InboxItemKind = (typeof INBOX_ITEM_KINDS)[number];

/** The wildcard an action declares when it applies to every card class (snooze,
 *  dismiss). Never a value `InboxItem.kind` may hold. */
export const INBOX_KIND_WILDCARD = "*";

export function isInboxItemKind(value: string): value is InboxItemKind {
  return (INBOX_ITEM_KINDS as readonly string[]).includes(value);
}
