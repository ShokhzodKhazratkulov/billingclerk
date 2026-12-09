/**
 * The PRODUCTION CALLER of `pipeline-alarms.ts`'s `runInboxSignalWatch` — one
 * bounded, tenant-fair sweep, invoked by `GET /api/cron/inbox-signals`.
 * Structure mirrors `needs-attention/reconcile-sweep.ts` deliberately (same
 * DEFECT_LOG D-2026-0719-9 fairness/deadline shape): a fan-out that always
 * starts at the same tenant and runs until the platform kills it serves the
 * same early orgs every pass while the tail starves.
 *
 *  - the sweep stops SCHEDULING new orgs once the execution budget is spent
 *    (route `maxDuration` 300s − 60s headroom), reports the orgs it did not
 *    reach, and marks the run failed so the miss is visible; and
 *  - org selection is an `id asc` keyset walk from a DURABLE cursor
 *    (`AppConfig`), checkpointed after EVERY completed org.
 *
 * PER-ORG ISOLATION: one tenant's throw must not abort the fan-out.
 * OBSERVED, NOT INFERRED: each org's pass is bracketed with `AgentRun`
 * telemetry under `INBOX_SIGNAL_WATCH_AGENT` — deliberately NOT added to the
 * `INBOX_KNOWN_AGENTS` roster (same reasoning as
 * `ATTENTION_RECONCILE_AGENT`: this sweep produces pipeline ALARM cards, not
 * a specialist's own backlog, so it stays out of that health strip's roster).
 */
import "server-only";

import prisma from "@/lib/db";
import { captureError } from "@/lib/observe";
import { boundedAgentRunErrorCode, finishAgentRun, startAgentRun } from "@/lib/inbox/agent-run";
import { runInboxSignalWatch, type RunInboxSignalWatchResult } from "@/lib/inbox/pipeline-alarms";
import {
  runInboxClosureVerify,
  INBOX_CLOSURE_VERIFY_BATCH,
  type InboxClosureVerifySummary,
} from "@/lib/inbox/closure-verifier";
import { INBOX_CLOSURE_VERIFY_NIGHTLY_STREAM_KEY } from "@/lib/inbox/closure-verifier-mode";
import {
  runInboxSnoozeExpirySweep,
  INBOX_SNOOZE_EXPIRY_BATCH,
  type InboxSnoozeExpirySummary,
} from "@/lib/inbox/snooze-expiry";

export const INBOX_SIGNAL_WATCH_AGENT = "inbox-signal-watch";

/** Route `maxDuration` is 300s; stop scheduling a full minute earlier so an
 *  in-flight org's transaction, the cursor checkpoint and the HTTP
 *  serialization all have room to finish. */
export const INBOX_SIGNAL_WATCH_EXECUTION_BUDGET_MS = 240_000;

export const INBOX_SIGNAL_WATCH_MAX_ORGS_PER_RUN = 200;

/** Durable fairness cursor — the same `AppConfig` key/value store
 *  `reconcile-sweep.ts`/`watch-renewal-candidates.ts` use for this. */
export const INBOX_SIGNAL_WATCH_CURSOR_KEY = "cron:inbox-signals:org-cursor";

const ORGANIZATION_ID_PATTERN = /^[A-Za-z0-9_-]{1,200}$/;

export type InboxSignalWatchOrgResult =
  | ({
      readonly orgId: string;
      readonly ok: true;
      /** null only when this org's own sub-sweep threw (isolated, reported via
       *  the sweep-level error counters below) — never a fabricated zero. */
      readonly closureVerify: InboxClosureVerifySummary | null;
      readonly snoozeExpiry: InboxSnoozeExpirySummary | null;
    } & RunInboxSignalWatchResult)
  | { readonly orgId: string; readonly error: true };

export interface InboxSignalWatchSweepResult {
  readonly orgs: number;
  readonly orgErrors: number;
  readonly orgsSkippedForDeadline: number;
  readonly wrapped: boolean;
  readonly firedTotal: number;
  readonly resolvedTotal: number;
  readonly results: readonly InboxSignalWatchOrgResult[];
  /**
   * R8 — NIGHTLY COVERAGE. This route is the once-a-day (or better, per the
   * external cron cadence) driver that guarantees the closure verifier and the
   * snooze-expiry sweep touch EVERY org at least once daily, independent of
   * whether that org's R5 tick is running at all — the tick hook
   * (`./closure-verifier.ts`'s `"closure-verify"` registration) is a much
   * smaller, more frequent slice; this is the backstop. Isolated from the
   * pipeline-alarm `AgentRun` bracket above on purpose: a closure-verify or
   * snooze-expiry failure must not be misattributed to the signal watcher's
   * own liveness clock, and must not abort either sub-sweep for that org
   * (per-concern isolation, same doctrine as per-org isolation).
   */
  readonly closureVerifyErrors: number;
  readonly closureAutoResolvedTotal: number;
  readonly closureReopenedTotal: number;
  /** Orgs whose closure-verify pass this run TRUNCATED (scanned a full page —
   *  HOLD review finding #2). Nonzero marks the run failed: a truncated report
   *  is a lower bound, not a completed daily sweep. */
  readonly closureVerifyTruncatedOrgs: number;
  /** Orgs whose closure-verify pass tripped the enforce-mode circuit breaker
   *  this run (HOLD review finding #3). Nonzero marks the run failed — an
   *  implausible flood of positive verdicts is worth paging on immediately,
   *  not waiting for tomorrow's report to be read. */
  readonly closureVerifyCircuitOpenOrgs: number;
  readonly snoozeExpiryErrors: number;
  readonly snoozeRestoredTotal: number;
}

export interface InboxSignalWatchSweepOptions {
  readonly clock?: () => number;
  readonly budgetMs?: number;
  readonly maxOrgs?: number;
}

async function readCursor(): Promise<string | null> {
  try {
    const row = await prisma.appConfig.findUnique({
      where: { key: INBOX_SIGNAL_WATCH_CURSOR_KEY },
      select: { value: true },
    });
    return row && ORGANIZATION_ID_PATTERN.test(row.value) ? row.value : null;
  } catch (e) {
    captureError(e, { scope: "cron.inbox-signals.cursor_read" });
    return null;
  }
}

async function writeCursor(orgId: string | null): Promise<void> {
  try {
    if (orgId === null) {
      await prisma.appConfig.deleteMany({ where: { key: INBOX_SIGNAL_WATCH_CURSOR_KEY } });
      return;
    }
    await prisma.appConfig.upsert({
      where: { key: INBOX_SIGNAL_WATCH_CURSOR_KEY },
      update: { value: orgId, isSecret: true },
      create: { key: INBOX_SIGNAL_WATCH_CURSOR_KEY, value: orgId, isSecret: true },
    });
  } catch (e) {
    captureError(e, { scope: "cron.inbox-signals.cursor_write", extra: { orgId } });
  }
}

async function selectOrgPage(maxOrgs: number): Promise<{ orgIds: string[]; reachedEnd: boolean }> {
  const after = await readCursor();
  const tail = await prisma.organization.findMany({
    ...(after === null ? {} : { where: { id: { gt: after } } }),
    select: { id: true },
    orderBy: { id: "asc" },
    take: maxOrgs,
  });
  const orgIds = tail.map((o) => o.id);
  const reachedEnd = tail.length < maxOrgs;
  if (after !== null && reachedEnd) {
    const head = await prisma.organization.findMany({
      select: { id: true },
      orderBy: { id: "asc" },
      take: maxOrgs - tail.length,
    });
    const seen = new Set(orgIds);
    for (const { id } of head) if (!seen.has(id)) orgIds.push(id);
  }
  return { orgIds, reachedEnd };
}

export async function runInboxSignalWatchSweep(
  now: Date,
  options: InboxSignalWatchSweepOptions = {}
): Promise<InboxSignalWatchSweepResult> {
  const clock = options.clock ?? Date.now;
  const budgetMs = options.budgetMs ?? INBOX_SIGNAL_WATCH_EXECUTION_BUDGET_MS;
  const maxOrgs = options.maxOrgs ?? INBOX_SIGNAL_WATCH_MAX_ORGS_PER_RUN;
  const startedAt = clock();

  const { orgIds, reachedEnd } = await selectOrgPage(maxOrgs);

  const results: InboxSignalWatchOrgResult[] = [];
  let orgErrors = 0;
  let orgsSkippedForDeadline = 0;
  let firedTotal = 0;
  let resolvedTotal = 0;
  let completedAny = false;
  let closureVerifyErrors = 0;
  let closureAutoResolvedTotal = 0;
  let closureReopenedTotal = 0;
  let closureVerifyTruncatedOrgs = 0;
  let closureVerifyCircuitOpenOrgs = 0;
  let snoozeExpiryErrors = 0;
  let snoozeRestoredTotal = 0;

  for (let i = 0; i < orgIds.length; i++) {
    const orgId = orgIds[i];
    if (clock() - startedAt >= budgetMs) {
      orgsSkippedForDeadline = orgIds.length - i;
      break;
    }
    const runId = await startAgentRun({ orgId, agent: INBOX_SIGNAL_WATCH_AGENT, trigger: "cron", now });
    try {
      const outcome = await runInboxSignalWatch(orgId, now);
      firedTotal += outcome.alarms.fired.length;
      resolvedTotal += outcome.alarms.resolved.length;

      // R8 nightly coverage — isolated from the pipeline-alarm AgentRun bracket
      // above (see this file's `InboxSignalWatchSweepResult` doc): a failure
      // here must not be misattributed to the signal watcher's own liveness
      // clock, and the two sub-sweeps are isolated from EACH OTHER too.
      let closureVerify: InboxClosureVerifySummary | null = null;
      try {
        // R8 finding #5: the NIGHTLY pass writes its OWN stream key, so it never
        // clobbers the tick hook's more frequent `closure_verify` bucket within
        // the same hour.
        closureVerify = await runInboxClosureVerify(orgId, now, {
          batchSize: INBOX_CLOSURE_VERIFY_BATCH,
          streamKey: INBOX_CLOSURE_VERIFY_NIGHTLY_STREAM_KEY,
        });
        closureAutoResolvedTotal += closureVerify.autoResolved;
        closureReopenedTotal += closureVerify.reopened;
        if (closureVerify.truncated) closureVerifyTruncatedOrgs += 1;
        if (closureVerify.circuitOpen) closureVerifyCircuitOpenOrgs += 1;
      } catch (e) {
        captureError(e, { scope: "cron.inbox-signals.closure_verify", extra: { orgId } });
        closureVerifyErrors += 1;
      }

      let snoozeExpiry: InboxSnoozeExpirySummary | null = null;
      try {
        snoozeExpiry = await runInboxSnoozeExpirySweep(orgId, now, { batchSize: INBOX_SNOOZE_EXPIRY_BATCH });
        snoozeRestoredTotal += snoozeExpiry.restored;
      } catch (e) {
        captureError(e, { scope: "cron.inbox-signals.snooze_expiry", extra: { orgId } });
        snoozeExpiryErrors += 1;
      }

      results.push({ ...outcome, orgId, ok: true, closureVerify, snoozeExpiry });
      await finishAgentRun({ orgId, runId, status: "Succeeded", now });
    } catch (e) {
      captureError(e, { scope: "cron.inbox-signals.org", extra: { orgId } });
      orgErrors += 1;
      results.push({ orgId, error: true });
      await finishAgentRun({
        orgId,
        runId,
        status: "Failed",
        now,
        errorCode: boundedAgentRunErrorCode(e),
      });
    }
    completedAny = true;
    await writeCursor(orgId);
  }

  const wrapped = reachedEnd && orgsSkippedForDeadline === 0 && completedAny;
  if (wrapped) await writeCursor(null);

  return {
    orgs: results.length,
    orgErrors,
    orgsSkippedForDeadline,
    wrapped,
    firedTotal,
    resolvedTotal,
    results,
    closureVerifyErrors,
    closureAutoResolvedTotal,
    closureReopenedTotal,
    closureVerifyTruncatedOrgs,
    closureVerifyCircuitOpenOrgs,
    snoozeExpiryErrors,
    snoozeRestoredTotal,
  };
}
