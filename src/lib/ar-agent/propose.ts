/**
 * AR-agent — escalation-ladder decisions (Stage 3, part b).
 *
 * PURE + client-safe: imports only date-utils.ts (pure) + ./risk + ./templates
 * (both pure). No db/with-org/fetch — the ladder is DETERMINISTIC CODE (locked
 * doctrine: no runtime LLM). Given an open invoice, the broker's own payment norm,
 * and the invoice's prior dunning history (passed in as DATA, never queried here),
 * it decides whether to act and at what level, with a human sentence of reasoning
 * carrying the real numbers.
 *
 * WHY "own norm" not calendar: a broker who ALWAYS pays 30 days late isn't a
 * problem at day 15; a broker who always pays on time IS a problem at day 5. The
 * ladder measures days-past-due against `due + medianDaysLate + grace`, so each
 * broker is escalated relative to THEIR behavior. lowConfidence brokers (thin
 * history — risk.ts) fall back to a terms-based expectation and CAP at level 2.
 *
 * C-1 (positive predicates): this module receives already-filtered OPEN invoices
 * (invoiceStatus ∈ {Invoiced,Sent,Overdue} AND paidDate IS NULL — the caller uses
 * positive predicates, never `{not:}` on the nullable paidDate). It re-asserts the
 * paidDate-null / status guards defensively but does NOT itself touch the DB.
 *
 * MONEY (C-5): amounts flow through as integer cents, untouched; formatting is the
 * template's job. This module never coerces a money value.
 */
import { dayNumberUTC } from "@/lib/date-utils";
import type { BrokerRisk } from "@/lib/ar-agent/risk";
import type { DunningLevel } from "@/lib/ar-agent/templates";

/**
 * The OPEN-invoice statuses the agent will chase — POSITIVE set (C-1), mirrors the
 * cron's OVERDUE_PROMOTE_FROM plus "Overdue" itself (a promoted row is exactly what
 * we dun). NEVER "Pending" (unbilled — nothing to collect) or "Paid" (settled).
 */
export const CHASEABLE_STATUSES = ["Invoiced", "Sent", "Overdue"] as const;
export type ChaseableStatus = (typeof CHASEABLE_STATUSES)[number];

/** Type guard: is this invoiceStatus one the agent may chase? */
export function isChaseable(status: string): status is ChaseableStatus {
  return (CHASEABLE_STATUSES as readonly string[]).includes(status);
}

/**
 * A prior dunning touch for one invoice, distilled from DunningEvent history.
 *
 * ONE ROW, TWO INDEPENDENT MEMBERSHIPS — and they are genuinely different sets,
 * which is the whole point of the R2 ladder rewrite:
 *
 *  · `cools`   — countsTowardCooldown(outcome), today {accepted, unknown}:
 *                "might something have landed in front of this broker?"
 *                Feeds the 4-day blast-control gate and NOTHING else.
 *  · `reached` — countsTowardEscalationLevel(outcome), today {accepted, recorded}:
 *                "can we PROVE this touch arrived?" Feeds the never-downgrade
 *                floor, chooseLevel's staleness bump and priorLevel3Cycles, and
 *                NOTHING else. The escalation copy makes a factual claim to the
 *                broker ("escalating from level 2 — prior touch unanswered") that
 *                is only true when the prior touch demonstrably arrived.
 *
 * WHY BOTH FIELDS AND NOT JUST `reached` (a deliberate divergence from the R2
 * delta, which specified `reached` alone and filtered the caller's array with
 * countsTowardCooldown). `recorded` — the level-4 internal call-note — is in the
 * LADDER set but NOT the cooldown set, so a single-filter array cannot carry it:
 *   · filter the array on countsTowardCooldown and every `recorded` row vanishes,
 *     so `alreadySent` never reaches 4 and the proposer re-proposes "flag for a
 *     human call" on every pass forever — a nag loop against a human who already
 *     has the task;
 *   · filter it on either-predicate and `recorded` silently starts feeding the
 *     cooldown, suppressing a genuine level-1..3 email for four days. That is not
 *     hypothetical: a level-4 BROKER statement fans out per-invoice events at each
 *     invoice's OWN perInvoiceLevel (run.ts:418 / execute.ts's fan-out), so
 *     `recorded` rows exist at levels 1-3 on invoices that were never called about.
 * Two booleans is the honest model: membership of two sets is two facts.
 *
 * BOTH REQUIRED, with NO DEFAULT — deliberately. An optional field would let a
 * construction site silently inherit the old "every touch escalates" behaviour;
 * required, every caller breaks at `tsc` until it decides. That is the
 * compile-time half of the C-17 guard (the ESLint outcome selectors are the other
 * half, for the loose-`string` sites tsc cannot see).
 */
export interface PriorSend {
  level: number;
  sentAt: Date | string;
  cools: boolean;
  reached: boolean;
}

/** One open invoice's minimal shape for the ladder decision. */
export interface OpenInvoice {
  financialsId: string;
  customerId: string;
  invoiceStatus: string;
  /** MUST be null for an open invoice; a non-null paidDate is a hard skip (C-1/C-7). */
  paidDate: Date | string | null;
  dueDate: Date | string | null;
  grossRateCents: number;
  /** Prior dunning touches for THIS invoice, any order. The caller includes an
   *  event when it counts toward EITHER set and stamps both memberships on it;
   *  proposeForInvoice filters to the set each rule actually needs. */
  priorSends: PriorSend[];
  /**
   * Count of DISTINCT prior level-3 (final-notice) cycles that DEMONSTRABLY
   * REACHED this invoice/broker — a "repeat offender" signal that jumps straight
   * to level 4. Counted by the caller with countsTowardEscalationLevel only: an
   * ambiguous final notice must never promote a broker to "call them" on the
   * strength of a message we cannot show was delivered. 0 for a first-time chase.
   */
  priorLevel3Cycles: number;
}

/** A concrete proposal to escalate one invoice. */
export interface Proposal {
  financialsId: string;
  customerId: string;
  level: DunningLevel;
  /** Human sentence with real numbers, shown to the owner in the Inbox. */
  reasoning: string;
}

/**
 * Small grace on top of the broker's norm before the FIRST nudge — a payment in
 * transit shouldn't trip a reminder the day it crosses the norm. Applied only to
 * the level-1 threshold; higher levels key off norm + fixed offsets / prior-send age.
 */
export const NORM_GRACE_DAYS = 3;

/** Minimum days between two SENT touches on the same invoice (blast-control). */
export const SEND_COOLDOWN_DAYS = 4;

/** A level-1 send this many days ago, still unanswered, earns a level-2 bump. */
export const L1_STALE_DAYS = 5;

/** A level-2 send this many days ago, still unanswered, earns a level-3 bump. */
export const L2_STALE_DAYS = 7;

/**
 * Terms-based fallback norm (days) for a lowConfidence broker with no reliable
 * median. Zero — we expect payment BY the due date and escalate on calendar
 * days-past-due, but the level cap (2) keeps a thin-history broker from ever
 * getting a final notice off an unproven pattern.
 */
export const FALLBACK_NORM_DAYS = 0;

/** Highest level we can PROVE reached this broker (0 if none). Never downgrade
 *  below it. Callers pass the `.filter(s => s.reached)` view. */
function lastSentLevel(priorSends: PriorSend[]): number {
  return priorSends.reduce((max, s) => Math.max(max, s.level), 0);
}

/** The most recent touch in whatever array it is handed, or null. */
function mostRecentSend(priorSends: PriorSend[]): PriorSend | null {
  let latest: PriorSend | null = null;
  for (const s of priorSends) {
    if (latest === null || dayNumberUTC(new Date(s.sentAt)) > dayNumberUTC(new Date(latest.sentAt))) {
      latest = s;
    }
  }
  return latest;
}

/** Days since a send (calendar, UTC). */
function daysSince(sentAt: Date | string, todayDay: number): number {
  return todayDay - dayNumberUTC(new Date(sentAt));
}

/**
 * The active follow-up pause for a broker, threaded in as DATA (never queried here —
 * propose.ts stays PURE). run.ts fetches the org's ACTIVE ArFollowUps and passes the
 * one covering this broker (or undefined when none). `pausedUntil` is the instant the
 * ladder resumes AFTER; while today's day-number ≤ its day-number, the broker is
 * skipped (C-2: the pause is enforced HERE, server-side, not merely drawn).
 */
export interface ActivePause {
  pausedUntil: Date | string;
}

/**
 * Decide the ladder action for one open invoice. Returns a Proposal, or null for
 * "no action" (not yet past norm, cooling down, paused by an active follow-up, or
 * nothing to escalate to).
 *
 * @param inv    the open invoice + its prior SENT dunning history
 * @param risk   the broker's behavior profile (may be undefined → treated as thin)
 * @param now    the frozen run instant (caller passes one `now` for the whole run)
 * @param pause  the broker's ACTIVE follow-up pause (threaded from run.ts as DATA),
 *               or undefined. While pausedUntil's day ≥ today's day, skip (C-2).
 */
export function proposeForInvoice(
  inv: OpenInvoice,
  risk: BrokerRisk | undefined,
  now: Date,
  pause?: ActivePause
): Proposal | null {
  // Hard skips (C-1/C-7 defensive): only chase open, unpaid, billed invoices. A
  // Paid/Pending row or a row with a paidDate must never be dunned.
  if (inv.paidDate != null) return null;
  if (!isChaseable(inv.invoiceStatus)) return null;
  if (inv.dueDate == null) return null; // no due date ⇒ not yet chaseable

  const todayDay = dayNumberUTC(now);

  // PAUSE GATE (C-2): an ACTIVE follow-up whose pausedUntil day is today or later
  // holds the ladder — the broker committed to pay (promise) or disputed (hold), so
  // we do NOT chase. Day-granularity compare (dayNumberUTC), never raw ms: a pause
  // "until" a given day covers through the end of that day. A pause whose day has
  // already passed does NOT skip — run.ts LAPSES it and the invoice re-proposes.
  if (pause != null && dayNumberUTC(new Date(pause.pausedUntil)) >= todayDay) return null;
  const dueDay = dayNumberUTC(new Date(inv.dueDate));
  const daysPastDue = todayDay - dueDay; // signed; negative = not yet due

  // The broker's OWN norm (median days-late). lowConfidence / missing → fallback.
  // FLOORED AT 0 (adversarial fix 1): a reliably-EARLY broker has a NEGATIVE
  // median, and an unfloored norm would ADD |median| to daysPastNorm — punishing
  // the best payers with a level-2/3 first contact days after due, and rendering
  // nonsense reasoning ("14d past their -10d norm"). The ladder never expects
  // payment BEFORE the due date: early/on-time brokers escalate on raw calendar
  // days-past-due (identical to a median-0 broker); only a chronic-late POSITIVE
  // median defers escalation.
  const lowConfidence = !risk || risk.lowConfidence;
  const norm =
    lowConfidence || risk?.medianDaysLate == null
      ? FALLBACK_NORM_DAYS
      : Math.max(0, risk.medianDaysLate);
  // How many days past the broker's expected-pay day we are. A broker who pays
  // 30d late is "0 past norm" at exactly day 30. Negative = still within norm.
  const daysPastNorm = daysPastDue - norm;

  // ── THE TWO SETS, split (R2 fix, G-Δ1). Feeding ONE `recent` to both the
  //    cooldown gate and chooseLevel's staleness bump was the measured ladder
  //    fabrication: an `unknown` level-2 touch at day 0 drove chooseLevel to
  //    return 3 at day 7 while `alreadySent` was still 0, so `level <= alreadySent`
  //    passed and the broker got a FINAL NOTICE with zero confirmed contact.
  //
  //    Every signal below has exactly ONE consumer, and they are different:
  //      recentAny      → the cooldown, and ONLY the cooldown.
  //      recentReached  → chooseLevel's staleness bump, and ONLY that.
  //      alreadySent    → the never-downgrade floor, and ONLY that.
  const reachedSends = inv.priorSends.filter((s) => s.reached);
  const alreadySent = lastSentLevel(reachedSends);
  const recentAny = mostRecentSend(inv.priorSends.filter((s) => s.cools));
  const recentReached = mostRecentSend(reachedSends);

  // COOLDOWN: never send two touches within SEND_COOLDOWN_DAYS on one invoice,
  // regardless of what level the ladder would otherwise pick (blast-control).
  // Keyed on recentAny — an ambiguous touch might have landed, so it holds the
  // line even though it may never ratchet the ladder.
  if (recentAny && daysSince(recentAny.sentAt, todayDay) < SEND_COOLDOWN_DAYS) return null;

  // Choose the ladder level from time-past-norm + PROVEN prior-send staleness.
  const level = chooseLevel({
    daysPastNorm,
    alreadySent,
    recentReached,
    todayDay,
    priorLevel3Cycles: inv.priorLevel3Cycles,
    lowConfidence,
  });
  if (level === null) return null; // within norm ⇒ no action

  // NEVER DOWNGRADE: never propose a level ≤ the last SENT level for this invoice.
  // (A repeat level at the same tier is also a downgrade for our purposes — the
  // broker already got that firmness; only a strictly-higher escalation is new.)
  if (level <= alreadySent) return null;

  // lowConfidence brokers CAP at level 2 — never a final notice / call flag off
  // thin, unproven history. EXCEPTION: a REPEAT OFFENDER (≥2 prior level-3 cycles)
  // is a proven pattern regardless of paid-history depth — we've already sent this
  // broker 2+ final notices, so the level-4 call flag is NOT suppressed by thin
  // history. The cap governs only the TIME-based escalation.
  const isRepeatOffender = inv.priorLevel3Cycles >= 2;
  const capped = lowConfidence && !isRepeatOffender ? Math.min(level, 2) : level;
  if (capped <= alreadySent) return null;

  const finalLevel = capped as DunningLevel;
  return {
    financialsId: inv.financialsId,
    customerId: inv.customerId,
    level: finalLevel,
    reasoning: buildReasoning({
      level: finalLevel,
      daysPastDue,
      daysPastNorm,
      norm,
      lowConfidence,
      priorLevel3Cycles: inv.priorLevel3Cycles,
      alreadySent,
    }),
  };
}

/**
 * The pure level selector. Returns the level the TIME + HISTORY warrant (before
 * the never-downgrade + lowConfidence-cap rules, which the caller applies), or
 * null for "still within norm — no action".
 *
 * `recentReached` is NAMED, not merely re-pointed (G-Δ1): a future edit that
 * hands it the unfiltered array has to rename the parameter back to do it, which
 * is exactly the deliberate act the rename exists to force.
 *
 * SECOND-ORDER CONSEQUENCE, stated so nobody "fixes" it: with `recentReached`
 * null the CALENDAR thresholds below still fire (daysPastNorm >= 14 → 3). That is
 * NOT a fabricated ladder climb — a calendar threshold makes no claim about a
 * prior touch. buildReasoning only says "escalating from level N (prior touch
 * unanswered)" when `alreadySent > 0`, which is now reached-only, so that
 * sentence is true whenever it renders.
 */
function chooseLevel(args: {
  daysPastNorm: number;
  alreadySent: number;
  recentReached: PriorSend | null;
  todayDay: number;
  priorLevel3Cycles: number;
  lowConfidence: boolean;
}): DunningLevel | null {
  const { daysPastNorm, recentReached: recent, todayDay, priorLevel3Cycles } = args;

  // Repeat offender: ≥2 prior level-3 cycles in the ledger → straight to level 4
  // (a human calls). Independent of the day thresholds below.
  if (priorLevel3Cycles >= 2) return 4;

  // Not yet past the broker's norm (+ grace before the first nudge) → no action.
  if (daysPastNorm < NORM_GRACE_DAYS) return null;

  // Staleness bumps: an unanswered prior send that has aged past its window
  // escalates one tier even if the raw day thresholds haven't been crossed yet.
  if (recent) {
    const age = daysSince(recent.sentAt, todayDay);
    if (recent.level === 1 && age >= L1_STALE_DAYS) return 2;
    if (recent.level === 2 && age >= L2_STALE_DAYS) return 3;
    if (recent.level === 3 && age >= L2_STALE_DAYS) return 4; // final notice ignored → call
  }

  // Day-past-norm thresholds (the primary ladder):
  //   norm+21 → level 4 (flag for a human call, no email)
  //   norm+14 → level 3 (final notice)
  //   norm+7  → level 2 (firm)
  //   norm+grace → level 1 (gentle)
  if (daysPastNorm >= 21) return 4;
  if (daysPastNorm >= 14) return 3;
  if (daysPastNorm >= 7) return 2;
  return 1;
}

/** Build the human reasoning sentence with the real numbers (Inbox display). */
function buildReasoning(args: {
  level: DunningLevel;
  daysPastDue: number;
  daysPastNorm: number;
  norm: number;
  lowConfidence: boolean;
  priorLevel3Cycles: number;
  alreadySent: number;
}): string {
  const { level, daysPastDue, daysPastNorm, norm, lowConfidence, priorLevel3Cycles, alreadySent } = args;
  const parts: string[] = [];

  if (lowConfidence) {
    parts.push(`${daysPastDue}d past due (thin payment history — using terms-based expectation, capped at firm)`);
  } else {
    parts.push(`${daysPastDue}d past due, ${daysPastNorm}d past their ${norm}d norm`);
  }

  if (priorLevel3Cycles >= 2) {
    parts.push(`repeat offender: ${priorLevel3Cycles} prior final-notice cycles — flag for a call`);
  } else if (alreadySent > 0) {
    parts.push(`escalating from level ${alreadySent} (prior touch unanswered)`);
  }

  const levelLabel =
    level === 1 ? "gentle reminder" :
    level === 2 ? "firm reminder" :
    level === 3 ? "final notice" :
    "flag for a human call (no email)";
  parts.push(`→ level ${level} ${levelLabel}`);

  return parts.join("; ") + ".";
}
