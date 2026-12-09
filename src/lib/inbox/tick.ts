/**
 * THE IN-REPO TICK — the one driver that makes "the sweep ran" a measurement.
 *
 * The production caller is `GET /api/cron/tick`. Everything below is the logic;
 * the route is auth + one call, per `docs/ENGINEERING_STANDARDS.md`.
 *
 * WHAT IT REPLACES. Three producers were driven by an external scheduler that
 * lives outside this repository, and the measured result is that the recon
 * sweep has ZERO `AgentRun` rows — ever. This module claims due `GraphSchedule`
 * rows, runs their engines, and writes one `AgentRun` row per claimed schedule
 * with `graphKey` stamped. That row is the liveness clock: if it is absent, the
 * graph did not run, and no dashboard can be talked out of it.
 *
 * ── THE FOUR RULES THIS FILE IS BUILT ON ───────────────────────────────────
 *
 * 1. THE LEASE IS THE CONCURRENCY CONTROL, AND THE `count` IS THE LEASE.
 *    `claimSchedule`'s `updateMany` returns 1 for exactly one caller; a 0 is a
 *    lost race and the ONLY correct response is to skip silently. Two ticks
 *    overlap routinely (a 10-minute cron plus any manual trigger), so this is
 *    the normal path, not an exception path.
 *
 * 2. NO ENGINE RUNS INSIDE A TICK-OWNED TRANSACTION. `withOrg` caps a
 *    transaction at 15s/5s (`src/lib/with-org.ts:71-77`) and these engines take
 *    minutes. Every `withOrg` here wraps ONE short statement — find, claim,
 *    settle — and the engine call happens between them, never within. The
 *    engines manage their own transactions and their own telemetry.
 *
 * 3. THE TIMEBOX BOUNDS SCHEDULING, NOT THE ENGINE — AND THE LEASE IS WHAT
 *    MAKES THAT SAFE. JavaScript cannot cancel an in-flight promise, so when a
 *    run overruns its box the tick stops WAITING for it; the engine keeps
 *    running until the platform kills the invocation. The tick therefore
 *    records `budgetExhausted = true`, sets `nextRunAt = now` so the graph
 *    resumes at the earliest opportunity — and DELIBERATELY DOES NOT RELEASE
 *    THE LEASE. Releasing it would let the very next tick start a SECOND
 *    concurrent run of an engine that is still running. The lease instead
 *    expires on its own `leaseUntil`, which is the only honest "we no longer
 *    know whether that run is alive" boundary available.
 *
 * 4. FAIRNESS IS DURABLE, NOT HOPEFUL (DEFECT_LOG D-2026-0719-9). Org selection
 *    is an `id asc` keyset walk from an `AppConfig` cursor checkpointed after
 *    EVERY org, and the tick stops SCHEDULING new work a full minute before the
 *    platform limit. A tail tenant is reached on the next invocation instead of
 *    being starved forever behind a slow one.
 *
 * WHAT ITS CORE DOES NOT DO. It writes no money, creates no cards, and reads no
 * `InboxItem`. Bounded post-engine hooks may append derived state such as
 * in-app Trip opportunity alerts; each hook owns its own lease, budget, and
 * failure isolation, and never delays an already-started Inbox engine. At R5
 * nothing in the product writes `InboxItem`, which is
 * why every `AgentRun` row it writes carries `itemsTouched = null` rather than
 * `0` (C-5: a fabricated zero is indistinguishable from a real drought).
 */
import "server-only";

import { captureError } from "@/lib/observe";
import { withOrg } from "@/lib/with-org";
import {
  boundedAgentRunErrorCode,
  finishAgentRun,
  startAgentRun,
} from "@/lib/inbox/agent-run";
import {
  advanceNextRunAt,
  claimSchedule,
  findDueSchedules,
  settleSchedule,
  type InboxGraphKey,
} from "./schedules";
import {
  INBOX_TICK_CURSOR_KEY,
  INBOX_TICK_MAX_ORGS_PER_RUN,
  selectOrgPage,
  writeCursor,
} from "./tick-cursor";
import { inboxTickHooks } from "./tick-hooks";
import {
  defaultInboxRunners,
  type InboxRunnerMap,
  type InboxRunnerResult,
} from "./tick-runners";

// HOOK REGISTRATIONS — every tick-hook registering module is imported (for
// side effect only) from `./tick-registrations.ts`; see that file for the
// per-hook rationale. A registry whose registering module is never imported
// registers nothing — that one import IS the wiring.
import "./tick-registrations";

/** Route `maxDuration` is 300s; stop scheduling a full minute earlier so an
 *  in-flight settle, the cursor checkpoint, the dead-man ping and the HTTP
 *  serialization all have room. */
export const INBOX_TICK_HEADROOM_MS = 60_000;
export const INBOX_TICK_BUDGET_MS = 300_000 - INBOX_TICK_HEADROOM_MS;

/** How long a claim is believed. Sized well past the route's own 300s ceiling:
 *  a lease must outlive the invocation that took it, or a killed process's
 *  still-running engine could be re-run by the next tick. */
export const INBOX_TICK_LEASE_TTL_MS = 20 * 60_000;

/** No run is given less than this, even when the budget is nearly spent — a
 *  1ms timebox would mark every graph exhausted and never finish anything. */
export const INBOX_TICK_MIN_TIMEBOX_MS = 30_000;

export type InboxTickRunOutcome = "ran" | "skipped" | "failed" | "budget_exhausted";

export interface InboxTickRunResult {
  readonly orgId: string;
  readonly graphKey: string;
  readonly outcome: InboxTickRunOutcome;
  readonly agentRunId: string | null;
  readonly timeboxMs: number;
  readonly reason?: string;
  readonly detail?: Record<string, number | string | boolean | null>;
  /** Did this run's bookkeeping actually land? `false` = the settle threw, or
   *  the lease had been taken over — the engine still ran, but the schedule row
   *  does not record it and the graph will re-run at lease expiry. */
  readonly settled: boolean;
}

export interface InboxTickOrgResult {
  readonly orgId: string;
  readonly due: number;
  /** Due rows another tick claimed first. Expected, never an error. */
  readonly lostRaces: number;
  readonly runs: readonly InboxTickRunResult[];
  /** Hooks that threw. Reported, never fatal. */
  readonly hookErrors: readonly string[];
  readonly error?: true;
}

export interface InboxTickResult {
  readonly orgs: number;
  readonly orgErrors: number;
  /** Selected orgs the budget did not reach. NOT lost — the cursor still points
   *  at the last completed org, so the next tick starts with exactly these. */
  readonly orgsSkippedForDeadline: number;
  /** Due schedules inside a reached org that the budget did not start. */
  readonly runsSkippedForDeadline: number;
  readonly wrapped: boolean;
  readonly claimed: number;
  readonly lostRaces: number;
  readonly ran: number;
  readonly skipped: number;
  readonly failed: number;
  readonly budgetExhausted: number;
  /** Runs whose engine executed but whose schedule bookkeeping did NOT land
   *  (settle threw, or the lease had been taken over). Nonzero marks the tick
   *  failed for the monitor: the work happened but the record of it did not. */
  readonly unsettled: number;
  /** Registered hooks that threw, summed across orgs. Never fatal, never
   *  silent — a drought watcher that stopped watching must be visible. */
  readonly hookErrors: number;
  /** Whether the external dead-man was pinged. LIVENESS, not success: it fires
   *  on every tick that completed (see `pingDeadMan`). */
  readonly deadManPinged: boolean;
  readonly results: readonly InboxTickOrgResult[];
}

export interface InboxTickOptions {
  /** Millisecond clock. Injected so a fake-clock test can prove the fan-out
   *  STOPS, instead of asserting a timeout it never reaches (the standing
   *  prevention for D-2026-0719-9). */
  readonly clock?: () => number;
  readonly budgetMs?: number;
  readonly maxOrgs?: number;
  readonly minTimeboxMs?: number;
  readonly leaseTtlMs?: number;
  /** Identifies THIS invocation in `GraphSchedule.leaseOwner`. */
  readonly leaseOwner?: string;
  /** The engine table. Tests inject fakes; production omits it. */
  readonly runners?: InboxRunnerMap;
  /** Restrict the pass to one tenant (tests, and a targeted manual re-run). */
  readonly onlyOrgId?: string;
  /**
   * The `AppConfig` key holding the fairness cursor. Overridable so a test can
   * exercise the real keyset walk WITHOUT writing the production key into
   * whatever database it is pointed at — a test that leaves a live cursor
   * behind can make the next real tick skip tenants, which is a fairness bug
   * introduced by the fairness test.
   */
  readonly cursorKey?: string;
}

type TimeboxOutcome<T> = { settled: true; value: T } | { settled: false };

/**
 * Wait for `work`, but no longer than `timeboxMs`.
 *
 * WHAT THIS DOES NOT DO — stated because assuming otherwise is a correctness
 * bug: it does NOT cancel `work`. A promise cannot be cancelled. On expiry the
 * caller stops waiting and the engine keeps running; rule 3 in the header is
 * what makes that safe. The late rejection is captured here so an engine that
 * fails after its box cannot become an unhandled rejection that kills the
 * process mid-tick.
 */
async function withTimebox<T>(
  work: Promise<T>,
  timeboxMs: number,
  scope: Record<string, unknown>
): Promise<TimeboxOutcome<T>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expiry = new Promise<TimeboxOutcome<T>>((resolve) => {
    timer = setTimeout(() => resolve({ settled: false }), timeboxMs);
  });
  try {
    const result = await Promise.race([
      work.then((value): TimeboxOutcome<T> => ({ settled: true, value })),
      expiry,
    ]);
    if (!result.settled) {
      work.catch((e) => {
        captureError(e, { scope: "cron.inbox-tick.late_engine_failure", extra: scope });
      });
    }
    return result;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

interface RunOneInput {
  orgId: string;
  scheduleId: string;
  graphKey: string;
  cadenceMinutes: number;
  now: Date;
  timeboxMs: number;
  leaseOwner: string;
  runners: InboxRunnerMap;
}

/**
 * Run ONE claimed schedule: telemetry bracket → engine (outside every
 * transaction) → settle. The lease is already held by the caller.
 */
async function runClaimedSchedule(input: RunOneInput): Promise<InboxTickRunResult> {
  const { orgId, graphKey, now, timeboxMs } = input;
  const runner = input.runners[graphKey as InboxGraphKey];

  const runId = await startAgentRun({
    orgId,
    // The GRAPH's own identity, deliberately distinct from the engine's roster
    // name ("reconciliation"/"money-verify"): the engines write their own rows,
    // and collapsing both into one `agent` would make a dead scheduler
    // indistinguishable from a dead engine.
    agent: graphKey,
    trigger: "cron",
    now,
    graphKey,
  });

  let outcome: InboxTickRunOutcome;
  let reason: string | undefined;
  let detail: InboxRunnerResult["detail"];
  let errorCode: string | null = null;

  if (!runner) {
    // A schedule row naming a graph this build does not implement — a stale row
    // after a rename, or a seed from a newer deploy. Skip it loudly rather than
    // throwing the whole org's pass away.
    outcome = "skipped";
    reason = "unknown_graph_key";
  } else {
    try {
      const raced = await withTimebox(
        // `runId` is handed to the runner so the R10 graphs can stamp their
        // thread onto THIS run's row (`AgentRun.threadId`) instead of opening a
        // second row — health is measured from these rows and a duplicate would
        // inflate every liveness count (INBOX_CONTRACT §8).
        runner({ orgId, graphKey: graphKey as InboxGraphKey, now, timeboxMs, agentRunId: runId }),
        timeboxMs,
        { orgId, graphKey }
      );
      if (!raced.settled) {
        outcome = "budget_exhausted";
        reason = "budget_exhausted";
      } else if (raced.value.status === "skipped") {
        outcome = "skipped";
        reason = raced.value.reason;
        detail = raced.value.detail;
      } else {
        outcome = "ran";
        detail = raced.value.detail;
      }
    } catch (e) {
      captureError(e, { scope: "cron.inbox-tick.engine", extra: { orgId, graphKey } });
      outcome = "failed";
      errorCode = boundedAgentRunErrorCode(e);
    }
  }

  await finishAgentRun({
    orgId,
    runId,
    status:
      outcome === "ran"
        ? "Succeeded"
        : outcome === "skipped"
          ? "Skipped"
          : outcome === "failed"
            ? "Failed"
            : "Partial",
    now,
    errorCode: errorCode ?? reason ?? null,
    // NULL, never 0: no producer writes `InboxItem` at R5, so this run counted
    // nothing and must not claim it counted nothing found (C-5).
    itemsTouched: null,
    budgetExhausted: outcome === "budget_exhausted",
  });

  // ── THE SETTLE IS ISOLATED, AND ITS COUNT IS READ ─────────────────────────
  // The engine has ALREADY run by this point, so a failed settle cannot undo
  // any work — it only loses the bookkeeping. Letting it propagate would abort
  // the whole org's remaining schedules (and, one level up, be caught as an org
  // error), i.e. one bad row would silence every graph behind it. The cost of
  // swallowing it is bounded and known: the lease stays until `leaseUntil`
  // expires and the graph re-runs then, which is the same recovery the budget
  // path already relies on.
  let settled: boolean | null = null;
  try {
    settled = await withOrg(orgId, (tx) =>
      settleSchedule(tx, {
        orgId,
        scheduleId: input.scheduleId,
        leaseOwner: input.leaseOwner,
        now,
        lastRunId: runId,
        // Budget path: due again immediately, so the next tick resumes it the
        // moment the lease it still holds expires.
        nextRunAt:
          outcome === "budget_exhausted" ? now : advanceNextRunAt(now, input.cadenceMinutes),
        failureAccounting:
          outcome === "failed"
            ? "failure"
            : outcome === "budget_exhausted"
              ? "unchanged"
              : "success",
        // See rule 3: an engine that is still running keeps its lease.
        releaseLease: outcome !== "budget_exhausted",
      })
    );
  } catch (e) {
    captureError(e, { scope: "cron.inbox-tick.settle", extra: { orgId, graphKey } });
  }

  // A `false` here means the guarded `updateMany` matched no row: this tick's
  // lease was taken over by someone else (its `leaseUntil` had expired while
  // the engine ran), so ANOTHER tick now owns the schedule and this one must
  // not rewrite its cursor. Never silent — a run whose bookkeeping did not
  // land is exactly the state that makes a later "why did this run twice?"
  // unanswerable.
  if (settled === false) {
    captureError(new Error("inbox tick: settle matched no row (lease taken over)"), {
      scope: "cron.inbox-tick.settle_lost_lease",
      extra: { orgId, graphKey, leaseOwner: input.leaseOwner, outcome },
    });
  }

  return {
    orgId,
    graphKey,
    outcome,
    agentRunId: runId,
    timeboxMs,
    reason,
    detail,
    settled: settled === true,
  };
}

interface OrgTickInput {
  orgId: string;
  now: Date;
  clock: () => number;
  startedAt: number;
  budgetMs: number;
  minTimeboxMs: number;
  leaseTtlMs: number;
  leaseOwner: string;
  runners: InboxRunnerMap;
}

async function runOrgTick(
  input: OrgTickInput
): Promise<{ result: InboxTickOrgResult; skippedForDeadline: number }> {
  const { orgId, now, clock, startedAt, budgetMs } = input;
  const due = await withOrg(orgId, (tx) => findDueSchedules(tx, orgId, now));

  const runs: InboxTickRunResult[] = [];
  let lostRaces = 0;
  let skippedForDeadline = 0;

  for (let i = 0; i < due.length; i++) {
    const remaining = budgetMs - (clock() - startedAt);
    if (remaining <= 0) {
      skippedForDeadline = due.length - i;
      break;
    }
    // Split what is LEFT across what is LEFT: an early graph cannot pre-spend
    // the budget of the ones behind it, and the last one still gets a real box.
    const timeboxMs = Math.max(input.minTimeboxMs, Math.floor(remaining / (due.length - i)));

    const claimed = await withOrg(orgId, (tx) =>
      claimSchedule(tx, {
        orgId,
        scheduleId: due[i].id,
        now,
        leaseUntil: new Date(now.getTime() + input.leaseTtlMs),
        leaseOwner: input.leaseOwner,
      })
    );
    if (!claimed) {
      // Lost race — another tick owns this run. The ONLY correct response.
      lostRaces += 1;
      continue;
    }

    runs.push(
      await runClaimedSchedule({
        orgId,
        scheduleId: due[i].id,
        graphKey: due[i].graphKey,
        cadenceMinutes: due[i].cadenceMinutes,
        now,
        timeboxMs,
        leaseOwner: input.leaseOwner,
        runners: input.runners,
      })
    );
  }

  // Hooks run AFTER the org's runs so a signal-window closer observes this
  // pass's own work. Each is isolated: derivation must never fail a tick.
  // `remainingMs` is recomputed before EACH hook (not once before the loop) —
  // the same "split what is left across what is left" discipline the
  // schedule loop above uses — so a future second hook cannot be handed a
  // budget the first hook already partly spent.
  const hookErrors: string[] = [];
  for (const hook of inboxTickHooks()) {
    const remainingMs = Math.max(0, budgetMs - (clock() - startedAt));
    try {
      await hook.run({ orgId, now, remainingMs });
    } catch (e) {
      captureError(e, { scope: "cron.inbox-tick.hook", extra: { orgId, hook: hook.name } });
      hookErrors.push(hook.name);
    }
  }

  return {
    result: { orgId, due: due.length, lostRaces, runs, hookErrors },
    skippedForDeadline,
  };
}

/**
 * THE EXTERNAL DEAD-MAN — A LIVENESS SIGNAL, NOT A SUCCESS SIGNAL.
 *
 * A GET to `HEALTHCHECK_TICK_URL` at the END of every tick that COMPLETED,
 * including one where an engine failed, a run exhausted its budget, or a tenant
 * was left for the next invocation. It is the only signal that survives the
 * deployment itself being broken — `AgentRun` rows cannot be written by a build
 * that never boots, and a Sentry check-in cannot be sent by a process that
 * never started.
 *
 * WHY IT MUST NOT BE CONDITIONED ON SUCCESS. The two monitors answer different
 * questions and must not be wired to the same predicate:
 *
 *   Sentry check-in (`monitorCron`, driven by the route's `failed` flag)
 *     → "did this tick do everything it was asked to?"
 *   dead-man ping (this function)
 *     → "is the driver alive at all?"
 *
 * Suppressing the ping on a merely-imperfect tick makes a busy-but-healthy
 * deployment page the same alarm as a deployment that has stopped existing —
 * and, worse, trains the operator that the dead-man alarm is noise. A tick that
 * THREW never reaches this call at all, which is the honest way to withhold it.
 *
 * Unset env = no ping and no complaint. A failed ping is reported and NEVER
 * thrown: the monitor must not be able to fail the work it monitors.
 */
async function pingDeadMan(): Promise<boolean> {
  const url = process.env.HEALTHCHECK_TICK_URL?.trim();
  if (!url) return false;
  try {
    await fetch(url, { method: "GET", signal: AbortSignal.timeout(3_000) });
    return true;
  } catch (e) {
    captureError(e, { scope: "cron.inbox-tick.deadman" });
    return false;
  }
}

export async function runInboxTick(
  now: Date,
  options: InboxTickOptions = {}
): Promise<InboxTickResult> {
  const clock = options.clock ?? Date.now;
  const budgetMs = options.budgetMs ?? INBOX_TICK_BUDGET_MS;
  const maxOrgs = options.maxOrgs ?? INBOX_TICK_MAX_ORGS_PER_RUN;
  const minTimeboxMs = options.minTimeboxMs ?? INBOX_TICK_MIN_TIMEBOX_MS;
  const leaseTtlMs = options.leaseTtlMs ?? INBOX_TICK_LEASE_TTL_MS;
  const leaseOwner =
    options.leaseOwner ?? `tick:${now.toISOString()}:${Math.random().toString(36).slice(2, 10)}`;
  const runners = options.runners ?? defaultInboxRunners();
  const startedAt = clock();

  const cursorKey = options.cursorKey ?? INBOX_TICK_CURSOR_KEY;
  const { orgIds, reachedEnd } = await selectOrgPage(maxOrgs, cursorKey, options.onlyOrgId);

  const results: InboxTickOrgResult[] = [];
  let orgErrors = 0;
  let orgsSkippedForDeadline = 0;
  let runsSkippedForDeadline = 0;
  let completedAny = false;

  for (let i = 0; i < orgIds.length; i++) {
    const orgId = orgIds[i];
    if (clock() - startedAt >= budgetMs) {
      // Checked BEFORE scheduling a tenant, never mid-tenant: the cursor names
      // the last org that actually completed.
      orgsSkippedForDeadline = orgIds.length - i;
      break;
    }
    try {
      const org = await runOrgTick({
        orgId,
        now,
        clock,
        startedAt,
        budgetMs,
        minTimeboxMs,
        leaseTtlMs,
        leaseOwner,
        runners,
      });
      results.push(org.result);
      runsSkippedForDeadline += org.skippedForDeadline;
    } catch (e) {
      // Per-org isolation, the billing/verify/recon cron convention: one
      // tenant's throw must not abort the fan-out.
      captureError(e, { scope: "cron.inbox-tick.org", extra: { orgId } });
      orgErrors += 1;
      results.push({ orgId, due: 0, lostRaces: 0, runs: [], hookErrors: [], error: true });
    }
    // CHECKPOINT PER ORG, success or failure: a tenant that throws every pass
    // must not be re-served forever at the cost of the ones behind it.
    completedAny = true;
    if (!options.onlyOrgId) await writeCursor(cursorKey, orgId);
  }

  const wrapped = reachedEnd && orgsSkippedForDeadline === 0 && completedAny;
  if (wrapped && !options.onlyOrgId) await writeCursor(cursorKey, null);

  const allRuns = results.flatMap((r) => r.runs);
  const count = (outcome: InboxTickRunOutcome) =>
    allRuns.filter((r) => r.outcome === outcome).length;
  const failed = count("failed");
  const budgetExhausted = count("budget_exhausted");
  const unsettled = allRuns.filter((r) => !r.settled).length;
  const hookErrors = results.reduce((n, r) => n + r.hookErrors.length, 0);

  // Reaching this line IS the liveness event — see `pingDeadMan`'s header on
  // why it is deliberately not gated on the tick having been perfect. Success
  // is Sentry's question, and the route answers it with its `failed` flag.
  const deadManPinged = await pingDeadMan();

  return {
    orgs: results.length,
    orgErrors,
    orgsSkippedForDeadline,
    runsSkippedForDeadline,
    wrapped,
    claimed: allRuns.length,
    lostRaces: results.reduce((n, r) => n + r.lostRaces, 0),
    ran: count("ran"),
    skipped: count("skipped"),
    failed,
    budgetExhausted,
    unsettled,
    hookErrors,
    deadManPinged,
    results,
  };
}
