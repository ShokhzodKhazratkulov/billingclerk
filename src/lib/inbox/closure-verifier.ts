/**
 * THE CLOSURE VERIFIER — R8. "A card can only leave the inbox by the world
 * changing" (docs/INBOX_CONTRACT.md §6/§7, owner ruling D3/D4).
 *
 * ── THE SANCTIONED SELF-OBSERVATION EXCEPTION, RESTATED FOR THIS MODULE ──────
 * §6 says "the executor is the only writer of `state`" and §7 (D3) restricts
 * auto-resolve to a POSITIVE OBSERVATION of DOMAIN state, read in a transaction
 * with no antecedent effect to verify (there is no command here — see
 * `./closure-observers.ts`'s header on why this is a DIFFERENT shape from a
 * handler's `observe()`). This module is the SECOND deliberate extension of
 * that exception, after `./pipeline-alarms.ts`, which this file mirrors
 * exactly down to the SAVEPOINT-wrapped unique-violation handling
 * (`pipelineAlarms.fireAlarm`) for the one write here that can collide with a
 * live sibling: EVERY write here — auto-resolve or reopen — is a guarded
 * `updateMany` (never a bare `update`, so a lost race with a real decision
 * loses cleanly and is counted, never clobbered) plus a fail-CLOSED critical
 * audit (`logActionCritical` — a failed audit aborts the whole transaction
 * rather than leaving an unaudited state flip), and every write is
 * unconditionally reopenable/re-observable the moment the world disagrees
 * again.
 *
 * ── THE TWO RULES, ONE PER DIRECTION ────────────────────────────────────────
 *  1. AN OPEN ITEM whose registered observer reports `"satisfied"` (positive,
 *     WELL-FORMED evidence the underlying condition already holds — see
 *     `isWellFormedObservation` below) auto-resolves as `observed_satisfied`.
 *     `"unknown"` or `"contradicted"` changes nothing — absence of evidence,
 *     or evidence pointing the OTHER way, is never a reason to close a card
 *     nobody decided (D3's asymmetry).
 *  2. A RESOLVED ITEM (resolved within the trailing 30 days) whose observer
 *     reports `"contradicted"` REOPENS, unconditionally — it does not matter
 *     whether a human or an earlier auto-resolve closed it. `reopenedCount`
 *     increments and `observedContradictionAt` is stamped; `resolvedAt` and
 *     the original `outcomeCode` are left UNTOUCHED, because they are the
 *     historical record of what is being contradicted, not the current truth.
 *
 *     UNLESS THE REOPEN IS ITSELF BLOCKED BY A LIVE SIBLING (HOLD review
 *     finding #1, HIGH). Both hand-written partial uniques
 *     (`InboxItem_open_dedupe_unique`, `InboxItem_open_source_unique`) exclude
 *     `Resolved` rows from their slot — by DESIGN, a resolved item can share a
 *     `(sourceType, sourceId)` or `(sourceAgent, dedupeKey)` with a currently
 *     OPEN sibling (a producer re-derived a fresh card for the same source
 *     while the old one sat resolved). Flipping the resolved row's `state`
 *     back to `Open` therefore INSERTS it into that slot, and if the sibling
 *     already holds it, Postgres raises P2002 — which, uncaught, would abort
 *     the whole transaction and land the item back in `Resolved`, silently, as
 *     an anonymous `rowErrors` count. That makes D3's "unconditionally
 *     reopenable" FALSE for exactly the items most likely to need it (a
 *     source that produces cards repeatedly). The fix: catch the unique
 *     violation, do NOT retry the state flip, and instead stamp
 *     `observedContradictionAt`/`driftReason` on the STILL-RESOLVED row so the
 *     contradiction survives and is visible — counted as `reopenBlockedBySlot`,
 *     a named, reported outcome, never folded into `rowErrors`.
 *  3. AN ITEM WHOSE `kind` HAS NO REGISTERED OBSERVER is never guessed at — it
 *     is counted (`unobservableKind`) and reported, exactly the "scanned but
 *     yielded nothing" signal `./signals.ts` already uses for
 *     `gmail_ingest.zeroYieldCount` (a stream that is visible and running but
 *     has nothing this verifier can act on is a DIFFERENT fact from a stream
 *     that is dead).
 *  4. A `"satisfied"`/`"contradicted"` VERDICT WITH NO REAL EVIDENCE — an empty
 *     `observedState` or a blank `reason` — is a LAZY OBSERVER, not a finding
 *     (HOLD review finding #4). Treated as `"unknown"`: counted
 *     `malformedObservation`, reported via `captureError` (this IS a bug, in
 *     the observer, worth paging on — unlike `unobservableKind`, which is an
 *     honest "not wired yet"), and never acted on in either direction. This is
 *     D3's own asymmetry, extended to the one place D3 assumed a
 *     conscientious observer: nothing stops a future observer from returning
 *     `"satisfied"` with nothing behind it, so this module checks rather than
 *     trusts.
 *
 * ── ENFORCE-MODE CIRCUIT BREAKER (HOLD review finding #3, MED — "W2") ───────
 * Before any mutation, this module TALLIES every item's verdict first (a pure
 * observation pass — see "TWO PHASES" below). If `wouldAutoResolve` exceeds
 * `max(5, 25% of openScanned)`, the circuit OPENS: this call writes its report
 * exactly as it would in `"report"` mode, mutates NOTHING, and returns
 * `circuitOpen: true` — the caller (both the tick hook and the nightly sweep)
 * treats that as a failed run. A single lazy or newly-mis-wired observer that
 * returns `"satisfied"` for nearly everything is the shape D3's report-only
 * FIRST RUN gate exists to catch before enforce is ever flipped on; this
 * breaker is the same protection applied CONTINUOUSLY, because a correct
 * observer can regress after the flip. The threshold trips on `wouldAutoResolve`
 * only (not `wouldReopen`) but blocks BOTH mutation directions once open — an
 * observer producing an implausible flood of positive closes is not a signal
 * worth trusting for reopens in the same pass either.
 *
 * ── TWO PHASES, NOT ONE ──────────────────────────────────────────────────────
 * Phase 1 (tally) observes EVERY candidate item and counts verdicts — this IS
 * the report, and runs identically in both modes; it is what makes the circuit
 * breaker's threshold computable before anything is allowed to mutate. Phase 2
 * (mutate) runs ONLY when `mode === "enforce"` and the circuit is closed, and
 * RE-OBSERVES each qualifying item immediately before writing (never reuses
 * phase 1's observation) — the same "re-derive right before the effect"
 * discipline `actions/handlers/common.ts`'s `baseItemPrecondition` uses, so a
 * fact that changed in the seconds between the tally and the write is honoured
 * rather than acted on stale.
 *
 * ── REPORT-ONLY IS FIRST-CLASS, NOT A DEBUG FLAG ────────────────────────────
 * §7: "The first run is REPORT-ONLY and must identify the known stale cards
 * before the verifier is ever allowed to write." Mode is read from the GLOBAL
 * `AppConfig` key `inbox.closure_verifier_mode` (`./closure-verifier-mode.ts`),
 * DEFAULT `"report"` — an unset key, a missing row, a typo, or a read that
 * throws all fail CLOSED to `"report"`, never to `"enforce"`. In `"report"`
 * mode (and whenever the circuit breaker opens) this module writes ZERO
 * mutations to `InboxItem`; the counts it would have produced are still
 * accumulated and reported, so "what would this do" is answerable without
 * ever risking it. THE FLIP TO `"enforce"` IS AN OWNER/DEPLOY ACTION, made
 * after reading a report run's findings — never a code change in this file.
 *
 * DO NOT FLIP TO `"enforce"` ON A TRUNCATED REPORT (HOLD review finding #2).
 * `truncated: true` (surfaced on the summary AND the `InboxSignal` row) means
 * this pass's `orderBy: updatedAt asc, take: batchSize` scan hit its own page
 * limit — in `"report"` mode nothing ever advances that ordering, so a tenant
 * with more qualifying rows than `batchSize` would have every call re-scan the
 * identical head forever, and the report is a LOWER BOUND, not the whole
 * picture, indistinguishable from a complete one unless this flag is read.
 *
 * ── WHY THE SNOOZE-EXPIRY SWEEP LIVES IN A SIBLING MODULE, EXEMPT FROM MODE ──
 * `./snooze-expiry.ts` is NOT gated by `inbox.closure_verifier_mode`, on
 * purpose: it is not an auto-resolve and not a judgment call about whether the
 * world changed. `Suppressed` items past their `suppressedUntil` simply
 * RESTORE VISIBILITY — the R4 68/88 lesson, applied structurally: a snooze
 * that silently never expired is how a queue nobody trusts gets built. That
 * can never be the WRONG action (it never hides work, only un-hides it), so it
 * runs in enforce mode unconditionally, same as the item state machine already
 * requires (contract §1.2).
 *
 * ── BUDGET-AWARE, KEYSET-ORDERED, PER-ROW ISOLATED ──────────────────────────
 * Mirrors `./reconcile.ts`'s own shape (batch, oldest-touched first, ONE short
 * transaction per row) rather than `./signal-watch-sweep.ts`'s CROSS-ORG
 * durable cursor — this sweep is bounded WITHIN one org by a row-count cap
 * (`batchSize`), and the cross-org fan-out/fairness cursor is owned by
 * whichever caller invokes this per org (the R5 tick hook, and the nightly
 * `GET /api/cron/inbox-signals` sweep — see both modules' own headers). A
 * DURABLE per-org keyset cursor (mirroring `signal-watch-sweep.ts`'s
 * cross-org one) would let a truncated pass make forward progress across
 * calls instead of merely FLAGGING the truncation; deliberately not built
 * here — the `truncated` flag is the cheaper fix the review asked for, and
 * today's item volume does not yet justify the extra cursor-state machinery.
 * If a tenant's `truncated` flag goes persistently true, that is the signal to
 * build it, not a surprise.
 *
 * ── STREAM KEYS: TWO, NOT ONE (HOLD review finding #5) ──────────────────────
 * The R5 tick hook's frequent, small (`INBOX_CLOSURE_VERIFY_TICK_BATCH`) slice
 * writes `closure_verify`; the nightly full-coverage sweep
 * (`signal-watch-sweep.ts`, larger batch) writes `closure_verify_nightly`. A
 * shared bucket would let whichever ran last silently overwrite the other's
 * counts within the same hour, making "did full coverage run today" unreadable
 * from the bucket alone — `./pipeline-health.ts`'s `lastRunAt` reads the
 * NEWER of the two, because either one running is evidence of liveness.
 */
import "server-only";

import { withOrg } from "@/lib/with-org";
import { captureError } from "@/lib/observe";
import { findClosureObserver, type ClosureObservation } from "./closure-observers";
import {
  findOpenInboxItemsForClosure,
  findRecentlyResolvedInboxItemsForClosure,
  type InboxClosureItemRow,
} from "./command-rows";
import { registerInboxTickHook } from "./tick-hooks";
import {
  readClosureVerifierMode,
  INBOX_CLOSURE_VERIFY_STREAM_KEY,
  type InboxClosureVerifierMode,
} from "./closure-verifier-mode";
import {
  autoResolveOpenItem,
  reopenContradictedItem,
  writeClosureVerifyReport,
} from "./closure-verifier-writes";

export {
  INBOX_CLOSURE_VERIFY_MODE_KEY,
  INBOX_CLOSURE_VERIFIER_MODES,
  INBOX_CLOSURE_VERIFY_STREAM_KEY,
  INBOX_CLOSURE_VERIFY_NIGHTLY_STREAM_KEY,
  readClosureVerifierMode,
  type InboxClosureVerifierMode,
} from "./closure-verifier-mode";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Rows touched per call, per phase (open / resolved) — a sweep, never a scan
 *  (`./reconcile.ts`'s own phrase for the identical shape). Also the
 *  TRUNCATION threshold: a phase that returns exactly this many rows may have
 *  more beyond the page it never reached. */
export const INBOX_CLOSURE_VERIFY_BATCH = 200;

/** The R5 tick hook's own slice is smaller: it runs once PER ORG PER TICK
 *  (potentially every few minutes), so a small bound keeps the hook's own
 *  contribution to one org's tick pass cheap; the nightly sweep (larger
 *  batch, see the cron route) is what guarantees full daily coverage. */
export const INBOX_CLOSURE_VERIFY_TICK_BATCH = 50;

export const INBOX_CLOSURE_VERIFY_RESOLVED_WINDOW_DAYS = 30;

const DAY_MS = 24 * 60 * 60_000;

/** `max(5, 25% of openScanned)` — see the module header's circuit-breaker
 *  section. `5` is the floor so a small tenant with, say, 6 open items and 6
 *  legitimately-satisfied verdicts does not trip on ratio alone. */
function circuitBreakerThreshold(openScanned: number): number {
  return Math.max(5, Math.floor(openScanned * 0.25));
}

// ---------------------------------------------------------------------------
// Summary
// ---------------------------------------------------------------------------

export interface InboxClosureVerifySummary {
  readonly mode: InboxClosureVerifierMode;
  readonly openScanned: number;
  readonly resolvedScanned: number;
  /** Either phase's scan returned a FULL page — more rows may exist beyond it
   *  (HOLD review finding #2). Never flip to enforce on a truncated report. */
  readonly truncated: boolean;
  /** `wouldAutoResolve` exceeded the breaker threshold: THIS CALL mutated
   *  NOTHING regardless of `mode` (HOLD review finding #3). */
  readonly circuitOpen: boolean;
  readonly circuitThreshold: number;
  /** Items whose `kind` has no registered observer — counted, never guessed. */
  readonly unobservableKind: number;
  /** A `"satisfied"`/`"contradicted"` verdict with no real evidence behind it
   *  (empty `observedState` or blank `reason`) — a lazy observer, treated as
   *  `"unknown"` and reported (HOLD review finding #4). */
  readonly malformedObservation: number;
  /** Open items observed `"satisfied"` — the auto-resolve candidate count,
   *  populated in BOTH modes (it is the "what this pass found", independent
   *  of whether it was allowed to act on it). */
  readonly wouldAutoResolve: number;
  /** Of `wouldAutoResolve`, how many were ACTUALLY written (0 in report mode
   *  or when the circuit is open; in enforce mode, `wouldAutoResolve` minus
   *  any lost race). */
  readonly autoResolved: number;
  /** Resolved items observed `"contradicted"` — the reopen candidate count,
   *  populated in BOTH modes. */
  readonly wouldReopen: number;
  /** Of `wouldReopen`, how many were ACTUALLY written. */
  readonly reopened: number;
  /** Of `wouldReopen`, how many were BLOCKED by a live sibling already holding
   *  the item's dedupe/source slot (HOLD review finding #1) — the
   *  contradiction is still stamped on the still-Resolved row, just not
   *  reopened. */
  readonly reopenBlockedBySlot: number;
  /** A guarded write lost its race (the item moved under the sweep — a real
   *  decision claimed it, or a concurrent pass already acted). Never a clobber. */
  readonly lostRace: number;
  /** A row's own transaction threw; isolated, never fatal to the sweep. */
  readonly rowErrors: number;
}

const EMPTY_COUNTS = {
  unobservableKind: 0,
  malformedObservation: 0,
  wouldAutoResolve: 0,
  autoResolved: 0,
  wouldReopen: 0,
  reopened: 0,
  reopenBlockedBySlot: 0,
  lostRace: 0,
  rowErrors: 0,
};

type MutableCounts = typeof EMPTY_COUNTS;

// ---------------------------------------------------------------------------
// Observation validity (HOLD review finding #4)
// ---------------------------------------------------------------------------

/**
 * A `"satisfied"`/`"contradicted"` verdict is a CLAIM of positive domain
 * evidence — it must carry some. `"unknown"` is exempt: it is already the
 * "nothing to act on" answer, so an empty `observedState` there is honest, not
 * lazy.
 */
function isWellFormedObservation(observation: ClosureObservation): boolean {
  if (typeof observation.reason !== "string" || observation.reason.trim().length === 0) {
    return false;
  }
  if (observation.verdict === "unknown") return true;
  return (
    observation.observedState != null && Object.keys(observation.observedState).length > 0
  );
}

// ---------------------------------------------------------------------------
// Phase 1 — tally (pure observation, never writes)
// ---------------------------------------------------------------------------

async function tallyOpenItem(
  orgId: string,
  item: InboxClosureItemRow,
  now: Date,
  counts: MutableCounts
): Promise<void> {
  const observer = findClosureObserver(item.kind);
  if (!observer) {
    counts.unobservableKind += 1;
    return;
  }
  const observation = await withOrg(orgId, (tx) => observer.observe(tx, orgId, item, now));
  if (!isWellFormedObservation(observation)) {
    counts.malformedObservation += 1;
    captureError(
      new Error(`closure observer "${item.kind}" returned a malformed observation`),
      { scope: "inbox.closure_verify.malformed_observation", extra: { orgId, itemId: item.id, kind: item.kind, verdict: observation.verdict } }
    );
    return;
  }
  if (observation.verdict === "satisfied") counts.wouldAutoResolve += 1;
}

async function tallyResolvedItem(
  orgId: string,
  item: InboxClosureItemRow,
  now: Date,
  counts: MutableCounts
): Promise<void> {
  const observer = findClosureObserver(item.kind);
  if (!observer) {
    counts.unobservableKind += 1;
    return;
  }
  const observation = await withOrg(orgId, (tx) => observer.observe(tx, orgId, item, now));
  if (!isWellFormedObservation(observation)) {
    counts.malformedObservation += 1;
    captureError(
      new Error(`closure observer "${item.kind}" returned a malformed observation`),
      { scope: "inbox.closure_verify.malformed_observation", extra: { orgId, itemId: item.id, kind: item.kind, verdict: observation.verdict } }
    );
    return;
  }
  if (observation.verdict === "contradicted") counts.wouldReopen += 1;
}

// ---------------------------------------------------------------------------
// Phase 2 — mutate (RE-OBSERVES fresh, then writes; enforce + circuit closed only)
// ---------------------------------------------------------------------------

async function mutateOpenItem(
  orgId: string,
  item: InboxClosureItemRow,
  now: Date,
  counts: MutableCounts
): Promise<void> {
  const observer = findClosureObserver(item.kind);
  if (!observer) return; // already counted in phase 1.
  await withOrg(orgId, async (tx) => {
    const observation = await observer.observe(tx, orgId, item, now);
    if (!isWellFormedObservation(observation) || observation.verdict !== "satisfied") return;

    const wrote = await autoResolveOpenItem(tx, orgId, item, observation, now);
    if (wrote) counts.autoResolved += 1;
    else counts.lostRace += 1;
  });
}

async function mutateResolvedItem(
  orgId: string,
  item: InboxClosureItemRow,
  now: Date,
  counts: MutableCounts
): Promise<void> {
  const observer = findClosureObserver(item.kind);
  if (!observer) return;
  await withOrg(orgId, async (tx) => {
    const observation = await observer.observe(tx, orgId, item, now);
    if (!isWellFormedObservation(observation) || observation.verdict !== "contradicted") return;

    const outcome = await reopenContradictedItem(tx, orgId, item, observation, now);
    if (outcome === "reopened") counts.reopened += 1;
    else if (outcome === "slot_taken") counts.reopenBlockedBySlot += 1;
    else counts.lostRace += 1;
  });
}

/** Per-row isolation, mirroring `./reconcile.ts`'s `isolateRow`: one item's
 *  throw must never abort the batch, and it is never silent. Shared by both
 *  phases. */
async function isolateRow(
  itemId: string,
  counts: MutableCounts,
  fn: () => Promise<void>
): Promise<void> {
  try {
    await fn();
  } catch (e) {
    captureError(e, { scope: "inbox.closure_verify.row", extra: { itemId } });
    counts.rowErrors += 1;
  }
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------
//
// The durable report writer (`InboxSignal` + a captureError-free structured
// log) and the guarded item writes both live in `./closure-verifier-writes.ts`
// (split at the 600-LOC ceiling — see that module's own header).

export interface InboxClosureVerifyOptions {
  readonly batchSize?: number;
  readonly resolvedWindowDays?: number;
  /** Tests pin the mode directly rather than seeding `AppConfig`; production
   *  omits it and the mode is read live (fail-closed to `"report"`). */
  readonly mode?: InboxClosureVerifierMode;
  /** Which `InboxSignal` stream this call's report lands in — the tick hook
   *  and the nightly sweep deliberately use DIFFERENT keys (module header,
   *  finding #5). Defaults to the tick hook's own key. */
  readonly streamKey?: string;
}

export async function runInboxClosureVerify(
  orgId: string,
  now: Date,
  options: InboxClosureVerifyOptions = {}
): Promise<InboxClosureVerifySummary> {
  const batchSize = options.batchSize ?? INBOX_CLOSURE_VERIFY_BATCH;
  const resolvedWindowDays = options.resolvedWindowDays ?? INBOX_CLOSURE_VERIFY_RESOLVED_WINDOW_DAYS;
  const mode = options.mode ?? (await readClosureVerifierMode());
  const streamKey = options.streamKey ?? INBOX_CLOSURE_VERIFY_STREAM_KEY;
  const resolvedSince = new Date(now.getTime() - resolvedWindowDays * DAY_MS);

  const openItems = await withOrg(orgId, (tx) => findOpenInboxItemsForClosure(tx, orgId, batchSize));
  const resolvedItems = await withOrg(orgId, (tx) =>
    findRecentlyResolvedInboxItemsForClosure(tx, orgId, resolvedSince, batchSize)
  );
  const truncated = openItems.length === batchSize || resolvedItems.length === batchSize;

  const counts: MutableCounts = { ...EMPTY_COUNTS };

  // PHASE 1 — tally. Runs identically regardless of mode: this pass's counts
  // ARE the report, and the circuit breaker's threshold needs them BEFORE any
  // mutation is permitted.
  for (const item of openItems) {
    await isolateRow(item.id, counts, () => tallyOpenItem(orgId, item, now, counts));
  }
  for (const item of resolvedItems) {
    await isolateRow(item.id, counts, () => tallyResolvedItem(orgId, item, now, counts));
  }

  const circuitThreshold = circuitBreakerThreshold(openItems.length);
  const circuitOpen = mode === "enforce" && counts.wouldAutoResolve > circuitThreshold;

  // PHASE 2 — mutate. Only in enforce mode, and only when the breaker has not
  // tripped ("write report, mutate NOTHING" — module header, finding #3).
  if (mode === "enforce" && !circuitOpen) {
    for (const item of openItems) {
      await isolateRow(item.id, counts, () => mutateOpenItem(orgId, item, now, counts));
    }
    for (const item of resolvedItems) {
      await isolateRow(item.id, counts, () => mutateResolvedItem(orgId, item, now, counts));
    }
  }

  await writeClosureVerifyReport(
    orgId,
    now,
    mode,
    streamKey,
    openItems.length,
    resolvedItems.length,
    truncated,
    circuitOpen,
    counts
  );

  return {
    mode,
    openScanned: openItems.length,
    resolvedScanned: resolvedItems.length,
    truncated,
    circuitOpen,
    circuitThreshold,
    ...counts,
  };
}

// ---------------------------------------------------------------------------
// R5 tick-hook wiring
// ---------------------------------------------------------------------------

/**
 * Registered at module import, the same pattern `./pipeline-alarms.ts` uses
 * for its own `"pipeline-signal-watch"` hook (PR #392) — `./tick.ts` needs a
 * side-effect import of this module for the registration to actually run
 * (`./tick-hooks.ts`'s own header: "a registry whose registering module is
 * never imported registers nothing"). A SMALL batch on purpose: this hook runs
 * once per org per tick pass, potentially every few minutes; the nightly
 * `GET /api/cron/inbox-signals` sweep (a larger batch, its OWN stream key) is
 * what guarantees full daily coverage, not this slice.
 */
registerInboxTickHook({
  name: "closure-verify",
  run: async ({ orgId, now }) => {
    await runInboxClosureVerify(orgId, now, { batchSize: INBOX_CLOSURE_VERIFY_TICK_BATCH });
  },
});
