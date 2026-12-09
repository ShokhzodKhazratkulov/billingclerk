/**
 * THE BROKER PAUSE — moved here from `src/lib/ar-agent/reply-approve.ts` when
 * the legacy AR decide path was deleted (R11), with ONE change, stated below.
 *
 * This is the second REUSE-OR-DIE case of the flip. Its callers are the Agent
 * Inbox's `ar.mark_disputed` handler and the manual `POST /api/invoices/call`
 * surface, and both need EXACTLY the semantics the reply-approval path had:
 * the same date math, the same one-active-row replacement, the same savepoint
 * retry against `ArFollowUp_org_customer_active_key`, and the same collateral
 * supersede of the broker's leftover dunning drafts. Re-implementing any of
 * that would be DEFECT_LOG C-17 on a surface that decides whether a broker gets
 * chased.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * THE ONE CHANGE: WHAT "LEFTOVER DRAFTS" MEANS NOW
 * ────────────────────────────────────────────────────────────────────────────
 * The collateral supersede used to expire the broker's still-open `AgentAction`
 * rows and dual-write a projection retire. It now SUPPRESSES the broker's open
 * `InboxItem` dunning drafts, and the difference is deliberate:
 *
 *  · A pause is temporary and DATED. Resolving those cards would release their
 *    dedupe slot and the next AR run would simply re-mint them — the pause would
 *    visibly do nothing. `Suppressed` HOLDS the slot (contract §1.2), which is
 *    exactly the behaviour a pause needs, and `suppressedUntil` is set to the
 *    SAME `pausedUntil` this function just wrote, so the card returns when the
 *    hold lapses instead of being silently destroyed.
 *  · The reason is recorded on the row, in words, so a reader never has to guess
 *    why a broker's draft vanished (C-18: name the fact that decides).
 *
 * The original comment's rationale for the per-row guarded loop survives intact:
 * a predicate-scoped `updateMany` returns only a count, and a count includes
 * rows a concurrent decision won. `count === 0` ⇒ not ours to count.
 *
 * SERVER-ONLY: reaches `Prisma.TransactionClient`. Opens NO transaction of its
 * own — every write lands in the CALLER's transaction, so the pause and whatever
 * decision authorised it commit together or not at all.
 */
import "server-only";
import type { Prisma } from "@prisma/client";
import { addDaysUTC, dayNumberUTC } from "@/lib/date-utils";
import { isUniqueViolation } from "@/lib/prisma-errors";
import { AR_SOURCE_AGENT, AR_DUNNING_SOURCE_TYPE } from "@/lib/ar-agent/dunning-payload";

/**
 * Grace on top of a broker's promised-pay date before the ladder resumes chasing.
 * A payment mailed on the promised day may still be in transit — we don't re-dun the
 * morning after. Day-math only (addDaysUTC), never raw ms.
 */
export const PROMISE_GRACE_DAYS = 2;

/**
 * How long a dispute-hold pauses the ladder. A disputed balance needs a human to
 * resolve it; the agent stops chasing for this window rather than escalating into a
 * dispute. Day-math only.
 */
export const DISPUTE_HOLD_DAYS = 14;

/** Upper bound (days ahead of "today") a promised date may legitimately sit — mirrors
 *  reply-parse's PROMISE_WINDOW_FUTURE_DAYS. A date further out is extraction garbage. */
const PROMISE_MAX_FUTURE_DAYS = 366;
/** Lower bound: a promised date may be as early as YESTERDAY (TZ slop) — earlier is
 *  garbage (a "promise" already in the past is not a forward commitment). */
const PROMISE_MAX_PAST_DAYS = 1;

/** A YYYY-MM-DD date-only string (the shape ingest stores promisedDate as). */
const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** How many leftover dunning drafts ONE pause may supersede in its own
 *  transaction. The drain is idempotent and self-consuming, so the ceiling is a
 *  latency bound, not a correctness one. */
const COLLATERAL_SUPERSEDE_PER_PASS = 500;

/**
 * Re-validate a stored promisedDate string in CODE (never trust the stored/LLM value
 * blindly): must be a YYYY-MM-DD string, parse to a real date, and land within
 * [today − PROMISE_MAX_PAST_DAYS, today + PROMISE_MAX_FUTURE_DAYS] in whole UTC days.
 * Returns the parsed UTC-midnight Date on success, or a { error } describing exactly
 * why it was rejected (so approve returns a clean actionable error, never a crash and
 * never a silent default date).
 */
export function validatePromisedDate(
  promisedDate: string | null | undefined,
  now: Date
): { date: Date } | { error: string } {
  if (typeof promisedDate !== "string" || !DATE_ONLY_RE.test(promisedDate)) {
    return { error: "promised date is missing or not a YYYY-MM-DD string" };
  }
  const parsed = new Date(`${promisedDate}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime())) {
    return { error: `promised date "${promisedDate}" is not a real calendar date` };
  }
  // ROLLING-DATE GUARD (adversarial FIX 4): this V8 normalizes an impossible calendar
  // day instead of rejecting it ("2026-02-30" parses to Mar 2 — measured, not assumed).
  // Round-trip the parse back to YYYY-MM-DD; any drift means the input named a day
  // that doesn't exist → reject with a clean error, never a silently shifted date.
  if (parsed.toISOString().slice(0, 10) !== promisedDate) {
    return { error: `promised date "${promisedDate}" is not a real calendar date` };
  }
  // ONE DATE AUTHORITY (`date-utils.ts`). Never a hand-rolled millisecond
  // subtraction: a second implementation of day math is how two callers end up
  // on different days across a DST-shaped boundary.
  const promisedDay = dayNumberUTC(parsed);
  const todayDay = dayNumberUTC(now);
  if (promisedDay < todayDay - PROMISE_MAX_PAST_DAYS) {
    return { error: `promised date "${promisedDate}" is in the past` };
  }
  if (promisedDay > todayDay + PROMISE_MAX_FUTURE_DAYS) {
    return { error: `promised date "${promisedDate}" is more than a year out` };
  }
  return { date: parsed };
}

/** The successful outcome of a pause. */
export interface ApproveReplyResult {
  kind: "paused";
  followUpKind: "promise" | "dispute-hold";
  pausedUntil: Date;
  reasoning: string;
  /** Open dunning drafts this pause suppressed. */
  expiredProposals: number;
}

/** A problem applying the pause — a clean actionable error, not a crash.
 *  `reason` routes the caller's mapping: "invalid_date" (garbage/out-of-window
 *  promisedDate) | "conflict" (a concurrent approve won the one-active-per-broker
 *  unique index twice in a row → surface "refresh the inbox"). */
export interface ApproveReplyError {
  kind: "error";
  reason: "invalid_date" | "conflict";
  error: string;
}

/**
 * ArFollowUp.kind for the two pause flavors. "promise" (broker committed to pay by
 * promisedDate) | "dispute-hold" (broker disputed — hold while a human resolves).
 */
const FOLLOWUP_KIND_PROMISE = "promise";
const FOLLOWUP_KIND_DISPUTE = "dispute-hold";

export type ArFollowUpPauseOutcome = "promise-to-pay" | "dispute";

/**
 * Shared manual/agent pause operation. Both paths use the same date semantics,
 * one-active-row replacement, savepoint retry, and draft-suppression behavior.
 */
export async function setArFollowUpPause(
  tx: Prisma.TransactionClient,
  args: {
    orgId: string;
    customerId: string;
    outcome: ArFollowUpPauseOutcome;
    promisedDate?: string | null;
    now: Date;
    decidedBy: string;
    sourceReplyId?: string | null;
  }
): Promise<ApproveReplyResult | ApproveReplyError> {
  const { orgId, customerId, outcome, promisedDate, now, decidedBy } = args;
  if (outcome === "promise-to-pay") {
    const validated = validatePromisedDate(promisedDate, now);
    if ("error" in validated) {
      return {
        kind: "error",
        reason: "invalid_date",
        error: `Cannot set a promise-to-pay pause: ${validated.error}`,
      };
    }
    const pausedUntil = addDaysUTC(validated.date, PROMISE_GRACE_DAYS);
    const written = await writePause(tx, {
      orgId,
      customerId,
      kind: FOLLOWUP_KIND_PROMISE,
      pausedUntil,
      promisedDate: validated.date,
      sourceReplyId: args.sourceReplyId ?? null,
      decidedBy,
      now,
    });
    if (written.kind === "conflict") return written.error;
    return {
      kind: "paused",
      followUpKind: "promise",
      pausedUntil,
      reasoning: `Promise-to-pay accepted — ladder paused until ${toDayString(pausedUntil)} (promised ${toDayString(validated.date)} + ${PROMISE_GRACE_DAYS}d grace).`,
      expiredProposals: written.expiredProposals,
    };
  }

  const pausedUntil = addDaysUTC(now, DISPUTE_HOLD_DAYS);
  const written = await writePause(tx, {
    orgId,
    customerId,
    kind: FOLLOWUP_KIND_DISPUTE,
    pausedUntil,
    promisedDate: null,
    sourceReplyId: args.sourceReplyId ?? null,
    decidedBy,
    now,
  });
  if (written.kind === "conflict") return written.error;
  return {
    kind: "paused",
    followUpKind: "dispute-hold",
    pausedUntil,
    reasoning: `Dispute accepted — ladder held for ${DISPUTE_HOLD_DAYS} days (until ${toDayString(pausedUntil)}) while a human resolves it.`,
    expiredProposals: written.expiredProposals,
  };
}

interface PauseWrite {
  orgId: string;
  customerId: string;
  kind: string;
  pausedUntil: Date;
  promisedDate: Date | null;
  sourceReplyId: string | null;
  decidedBy: string;
  /** The caller's frozen decide instant. No pause DATE is derived from it here
   *  (both `pausedUntil` values are computed by the caller through `addDaysUTC`);
   *  the helper must never read its own clock. */
  now: Date;
}

/**
 * Write one broker pause: release the prior active follow-up, create the new ACTIVE
 * row (unique-race-safe), then suppress the broker's leftover open dunning drafts —
 * all inside the caller's tx.
 *
 * UNIQUE RACE: the DB backstop is a PARTIAL unique index
 * ("ArFollowUp_org_customer_active_key" ON (orgId, customerId) WHERE status='active' —
 * migration 20260710120000_ar_follow_up_active_unique, settlement-void precedent).
 * Under READ COMMITTED two concurrent approvals both pass releaseActiveFollowUps
 * (neither sees the other's uncommitted insert); the second create then blocks on the
 * index and raises a unique violation when the first commits. Postgres aborts the tx
 * state on ANY statement error, so the retry is wrapped in a SAVEPOINT: roll back to
 * it, re-run the release (the competing row is NOW committed-visible), create again.
 * A second violation (another concurrent win — vanishingly rare) returns a clean
 * "conflict" error result; the caller rolls the whole tx back. Never a crash.
 */
async function writePause(
  tx: Prisma.TransactionClient,
  row: PauseWrite
): Promise<{ kind: "written"; expiredProposals: number } | { kind: "conflict"; error: ApproveReplyError }> {
  const data = {
    orgId: row.orgId,
    customerId: row.customerId,
    kind: row.kind,
    pausedUntil: row.pausedUntil,
    promisedDate: row.promisedDate,
    sourceReplyId: row.sourceReplyId,
    status: "active",
    decidedBy: row.decidedBy,
  };

  await releaseActiveFollowUps(tx, row.orgId, row.customerId);
  // SAVEPOINT before the create: a unique-violation error aborts the surrounding
  // Postgres tx (25P02) unless rolled back to a savepoint — required for the retry.
  await tx.$executeRaw`SAVEPOINT reply_pause_create`;
  try {
    await tx.arFollowUp.create({ data });
  } catch (e) {
    if (!isUniqueViolation(e)) throw e;
    await tx.$executeRaw`ROLLBACK TO SAVEPOINT reply_pause_create`;
    // Retry ONCE: the competing active row committed between our release and create;
    // a fresh statement snapshot (READ COMMITTED) now sees it, so release flips it.
    await releaseActiveFollowUps(tx, row.orgId, row.customerId);
    try {
      await tx.arFollowUp.create({ data });
    } catch (e2) {
      if (!isUniqueViolation(e2)) throw e2;
      await tx.$executeRaw`ROLLBACK TO SAVEPOINT reply_pause_create`;
      return {
        kind: "conflict",
        error: {
          kind: "error",
          reason: "conflict",
          error:
            "This broker already has an active follow-up (a concurrent approval won) — refresh the inbox and review.",
        },
      };
    }
  }

  // THE COLLATERAL SUPERSEDE. A leftover open dunning draft would otherwise
  // survive the pause and sit on the owner's screen inviting a click that duns a
  // broker who has just promised to pay or disputed the balance.
  //
  // SUPPRESS, don't resolve — see the module header. `suppressedUntil` is the
  // pause's OWN `pausedUntil`, so the draft comes back exactly when the ladder
  // does; and because a suppressed row keeps its dedupe slot, the AR proposer
  // cannot mint a replacement in the meantime.
  const leftovers = await tx.inboxItem.findMany({
    where: {
      orgId: row.orgId,
      sourceAgent: AR_SOURCE_AGENT,
      sourceType: AR_DUNNING_SOURCE_TYPE,
      customerId: row.customerId,
      state: { not: "Resolved" }, // prisma-not-ok: InboxItem.state is NOT NULL
    },
    select: { id: true },
    // BOUNDED: a read with no ceiling inside a human-request transaction is its
    // own risk. The set is ~0-1 rows per broker in practice; if a tenant ever
    // exceeded it, the drain is idempotent and self-consuming, and no leftover
    // can be acted on in the meantime because the pause blocks the broker.
    take: COLLATERAL_SUPERSEDE_PER_PASS,
  });

  const suppressedIds: string[] = [];
  for (const leftover of leftovers) {
    const res = await tx.inboxItem.updateMany({
      where: { orgId: row.orgId, id: leftover.id, state: { not: "Resolved" } }, // prisma-not-ok: NOT NULL
      data: {
        state: "Suppressed",
        suppressedUntil: row.pausedUntil,
        suppressReason:
          row.kind === FOLLOWUP_KIND_PROMISE
            ? `broker promised to pay — ladder paused until ${toDayString(row.pausedUntil)}`
            : `broker disputed — ladder held until ${toDayString(row.pausedUntil)}`,
      },
    });
    if (res.count > 0) suppressedIds.push(leftover.id);
  }

  return { kind: "written", expiredProposals: suppressedIds.length };
}

/**
 * Release every ACTIVE follow-up for a broker before creating a new one — the
 * one-active-pause-per-broker invariant (latest promise/hold wins). Guarded updateMany
 * (status="active" is the positive predicate — C-1; pausedUntil is NOT NULL so no
 * {not:} nullable trap). Idempotent: zero active rows → zero updates, no error.
 * The DB backstop for the invariant is the partial unique index (see writePause).
 */
async function releaseActiveFollowUps(
  tx: Prisma.TransactionClient,
  orgId: string,
  customerId: string
): Promise<void> {
  await tx.arFollowUp.updateMany({
    where: { orgId, customerId, status: "active" },
    data: { status: "released" },
  });
}

/** YYYY-MM-DD of a Date (UTC) — for human confirmation copy only. */
function toDayString(d: Date): string {
  return d.toISOString().slice(0, 10);
}
