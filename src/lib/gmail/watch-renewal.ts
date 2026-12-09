/**
 * Fair, bounded Gmail watch renewal and history catch-up.
 *
 * Pub/Sub remains the primary ingestion path. This daily safety net renews
 * expiring users.watch registrations and independently rotates across active
 * mailboxes to recover delayed/dropped notifications through history.list.
 * The two workloads have separate cursors and budgets: fast watch calls can
 * scale without multiplying the slower AI/recon catch-up work.
 */
import "server-only";
import { withOrg } from "@/lib/with-org";
import { captureError } from "@/lib/observe";
import { processGmailHistoryCatchUp } from "@/lib/gmail/push";
import { classifyGmailCatchUpError } from "@/lib/gmail/watch-renewal-errors";
import { withGmailRequestDeadline } from "@/lib/gmail/request-deadline";
import {
  readCurrentGmailHistoryId,
  startGmailWatch,
} from "@/lib/gmail/watch";
import { GMAIL_CONNECTION_STATUSES } from "@/lib/gmail/types";
import {
  collectCatchUpCandidates,
  collectRenewalCandidates,
  MAX_GMAIL_HISTORY_CATCHUP_ORGS_PER_RUN,
  MAX_GMAIL_WATCH_RENEWAL_ORGS_PER_RUN,
  persistCatchUpCursor,
  persistRenewalCursor,
  type GmailHistoryCatchUpCandidate,
  type GmailWatchRenewalCandidate,
} from "@/lib/gmail/watch-renewal-candidates";

export {
  MAX_GMAIL_HISTORY_CATCHUP_ORGS_PER_RUN,
  MAX_GMAIL_WATCH_RENEWAL_ORGS_PER_RUN,
} from "@/lib/gmail/watch-renewal-candidates";

export const GMAIL_WATCH_RENEW_BEFORE_MS = 48 * 60 * 60_000;

// Vercel Hobby permits this cron only once per day. A 48-hour renewal window
// therefore has two scheduled passes. These bounds provide a 500-mailbox /
// 1,000-organization two-pass capacity envelope while keeping users.watch work
// within the route's 300-second ceiling under normal provider latency.
export const MAX_GMAIL_WATCH_RENEWALS_PER_RUN = 250;

// History catch-up may invoke AI and recon work, so it has an independent,
// intentionally smaller budget. Cursor rotation plus lastSyncAt ordering keeps
// this fair across tenants and across multiple mailboxes in one tenant.
export const MAX_GMAIL_HISTORY_CATCHUPS_PER_RUN = 50;

const GMAIL_WATCH_RENEWAL_CONCURRENCY = 10;
const GMAIL_HISTORY_CATCHUP_CONCURRENCY = 5;
// Vercel kills the route at 300 seconds. Stop scheduling provider work a full
// minute earlier so an in-flight 20-second Google request, state checkpoint,
// cron-monitor write, and HTTP serialization all have room to finish.
export const GMAIL_WATCH_RENEWAL_EXECUTION_BUDGET_MS = 240_000;
export const GMAIL_WATCH_RENEWAL_DEADLINE_HEADROOM_MS = 60_000;
// Tenant discovery opens one RLS context per organization. Bound that scan
// independently and reserve at least one provider-timeout window for the
// candidates it found; otherwise discovery itself can starve all useful work.
const GMAIL_CANDIDATE_COLLECTION_BUDGET_MS = 30_000;
const GMAIL_CANDIDATE_PROCESSING_RESERVE_MS = 25_000;
const WATCH_RENEWAL_ERROR_CODE = "gmail_watch_renewal_failed";
const HISTORY_CATCHUP_ERROR_CODE = "gmail_history_catchup_failed";

interface RenewalAttempt {
  result: GmailWatchRenewalSweepResult["results"][number];
  targetHistoryId?: string;
}

function boundedLimit(
  requested: number | undefined,
  maximum: number
): number {
  if (requested === undefined) return maximum;
  if (!Number.isFinite(requested)) return 0;
  return Math.max(0, Math.min(maximum, Math.floor(requested)));
}

function candidateKey(orgId: string, connectionId: string): string {
  return `${orgId}\u0000${connectionId}`;
}

export interface GmailWatchRenewalSweepResult {
  results: {
    orgId: string;
    connectionId: string;
    ok: boolean;
    watchExpiresAt?: string;
  }[];
  catchUps: {
    orgId: string;
    connectionId: string;
    targetSource: "watch" | "profile";
    status: "noop" | "processed" | "recovered" | "deferred" | "failed";
    code?: string;
    refs?: number;
    classified?: number;
    review?: number;
    skipped?: number;
    failedMessages?: number;
  }[];
  summary: {
    orgs: number;
    candidates: number;
    connections: number;
    renewed: number;
    failed: number;
    orgScanLimitReached: boolean;
    renewalLimitReached: boolean;
    catchUpOrgs: number;
    catchUpCandidates: number;
    catchUps: number;
    caughtUp: number;
    catchUpDeferred: number;
    catchUpFailed: number;
    catchUpFailedMessages: number;
    catchUpOrgScanLimitReached: boolean;
    catchUpLimitReached: boolean;
    deadlineReached: boolean;
  };
  failed: boolean;
}

async function renewCandidate(
  candidate: GmailWatchRenewalCandidate,
  attemptedAt: Date
): Promise<RenewalAttempt> {
  const { orgId, connectionId } = candidate;
  try {
    const watch = await startGmailWatch(orgId, connectionId);
    await withOrg(orgId, (tx) =>
      tx.gmailConnection.updateMany({
        where: {
          id: connectionId,
          orgId,
          status: GMAIL_CONNECTION_STATUSES.ACTIVE,
          lastErrorCode: WATCH_RENEWAL_ERROR_CODE,
        },
        data: { lastErrorCode: null, lastErrorAt: null },
      })
    );
    return {
      result: {
        orgId,
        connectionId,
        ok: true,
        watchExpiresAt: watch.expiresAt.toISOString(),
      },
      targetHistoryId: watch.historyId,
    };
  } catch (error) {
    captureError(error, {
      scope: "cron.gmail-watch-renewal.connection",
      extra: { orgId, connectionId },
    });
    await withOrg(orgId, (tx) =>
      tx.gmailConnection.updateMany({
        where: {
          id: connectionId,
          orgId,
          status: GMAIL_CONNECTION_STATUSES.ACTIVE,
          OR: [
            { lastErrorCode: null },
            { lastErrorCode: WATCH_RENEWAL_ERROR_CODE },
          ],
        },
        data: {
          lastErrorCode: WATCH_RENEWAL_ERROR_CODE,
          lastErrorAt: attemptedAt,
        },
      })
    ).catch((stateError) =>
      captureError(stateError, {
        scope: "cron.gmail-watch-renewal.record-error",
        extra: { orgId, connectionId },
      })
    );
    return { result: { orgId, connectionId, ok: false } };
  }
}

async function recordCatchUpAttempt(
  candidate: GmailHistoryCatchUpCandidate,
  attemptedAt: Date,
  failed: boolean
): Promise<void> {
  const active = {
    id: candidate.connectionId,
    orgId: candidate.orgId,
    status: GMAIL_CONNECTION_STATUSES.ACTIVE,
  };
  await withOrg(candidate.orgId, async (tx) => {
    await tx.gmailConnection.updateMany({
      where: active,
      data: { lastSyncAt: attemptedAt },
    });
    if (failed) {
      await tx.gmailConnection.updateMany({
        where: {
          ...active,
          OR: [
            { lastErrorCode: null },
            { lastErrorCode: HISTORY_CATCHUP_ERROR_CODE },
          ],
        },
        data: {
          lastErrorCode: HISTORY_CATCHUP_ERROR_CODE,
          lastErrorAt: attemptedAt,
        },
      });
      return;
    }
    await tx.gmailConnection.updateMany({
      where: {
        ...active,
        lastErrorCode: HISTORY_CATCHUP_ERROR_CODE,
      },
      data: { lastErrorCode: null, lastErrorAt: null },
    });
  }).catch((error) =>
    captureError(error, {
      scope: "cron.gmail-history-catchup.record-state",
      extra: {
        orgId: candidate.orgId,
        connectionId: candidate.connectionId,
      },
    })
  );
}

async function catchUpCandidate(
  candidate: GmailHistoryCatchUpCandidate,
  renewalHistoryIds: ReadonlyMap<string, string>,
  attemptedAt: Date,
  deadlineAtMs: number
): Promise<GmailWatchRenewalSweepResult["catchUps"][number]> {
  const renewedTarget = renewalHistoryIds.get(
    candidateKey(candidate.orgId, candidate.connectionId)
  );
  const targetSource = renewedTarget ? "watch" : "profile";
  try {
    const targetHistoryId =
      renewedTarget ??
      (await readCurrentGmailHistoryId(
        candidate.orgId,
        candidate.connectionId
      ));
    const result = await processGmailHistoryCatchUp(
      {
        orgId: candidate.orgId,
        connectionId: candidate.connectionId,
        historyId: candidate.historyId,
      },
      targetHistoryId,
      { deadlineAtMs }
    );
    await recordCatchUpAttempt(candidate, attemptedAt, false);
    return {
      orgId: candidate.orgId,
      connectionId: candidate.connectionId,
      targetSource,
      status: result.status === "unmatched" ? "noop" : result.status,
      refs: result.refs,
      classified: result.classified,
      review: result.review,
      skipped: result.skipped,
      failedMessages: result.failed,
    };
  } catch (error) {
    const { deferred, code } = classifyGmailCatchUpError(error);
    if (!deferred) {
      captureError(error, {
        scope: "cron.gmail-history-catchup.connection",
        extra: {
          orgId: candidate.orgId,
          connectionId: candidate.connectionId,
          code,
        },
      });
    }
    await recordCatchUpAttempt(candidate, attemptedAt, !deferred);
    return {
      orgId: candidate.orgId,
      connectionId: candidate.connectionId,
      targetSource,
      status: deferred ? "deferred" : "failed",
      code,
    };
  }
}

export async function runGmailWatchRenewalSweep(options: {
  now?: Date;
  limit?: number;
  catchUpLimit?: number;
  clock?: () => number;
} = {}): Promise<GmailWatchRenewalSweepResult> {
  const now = options.now ?? new Date();
  const clock = options.clock ?? Date.now;
  const workDeadlineMs =
    clock() + GMAIL_WATCH_RENEWAL_EXECUTION_BUDGET_MS;
  const dueBy = new Date(now.getTime() + GMAIL_WATCH_RENEW_BEFORE_MS);
  const renewalLimit = boundedLimit(
    options.limit,
    MAX_GMAIL_WATCH_RENEWALS_PER_RUN
  );
  const catchUpLimit = boundedLimit(
    options.catchUpLimit,
    MAX_GMAIL_HISTORY_CATCHUPS_PER_RUN
  );
  const collectionDeadline = () =>
    Math.min(
      workDeadlineMs - GMAIL_CANDIDATE_PROCESSING_RESERVE_MS,
      clock() + GMAIL_CANDIDATE_COLLECTION_BUDGET_MS
    );
  const canStartWork = () => clock() < workDeadlineMs;

  const renewalCollectionDeadlineMs = collectionDeadline();
  const renewalCollection = await collectRenewalCandidates({
    dueBy,
    limit: renewalLimit,
    shouldContinue: () => clock() < renewalCollectionDeadlineMs,
  });
  const renewalAttempts: RenewalAttempt[] = [];
  let renewalCandidatesProcessed = 0;
  let persistedRenewalOrgId: string | null = null;
  for (
    let offset = 0;
    offset < renewalCollection.candidates.length;
    offset += GMAIL_WATCH_RENEWAL_CONCURRENCY
  ) {
    if (!canStartWork()) break;
    const batch = renewalCollection.candidates.slice(
      offset,
      offset + GMAIL_WATCH_RENEWAL_CONCURRENCY
    );
    renewalAttempts.push(
      ...(await Promise.all(
        batch.map((candidate) => renewCandidate(candidate, now))
      ))
    );
    renewalCandidatesProcessed += batch.length;
    const completedThroughOrgId = batch.at(-1)?.orgId;
    if (
      completedThroughOrgId &&
      completedThroughOrgId !== persistedRenewalOrgId
    ) {
      await persistRenewalCursor(completedThroughOrgId);
      persistedRenewalOrgId = completedThroughOrgId;
    }
  }
  if (
    renewalCandidatesProcessed === renewalCollection.candidates.length &&
    renewalCollection.lastScannedOrgId &&
    renewalCollection.lastScannedOrgId !== persistedRenewalOrgId
  ) {
    await persistRenewalCursor(renewalCollection.lastScannedOrgId);
    persistedRenewalOrgId = renewalCollection.lastScannedOrgId;
  }

  const renewalHistoryIds = new Map<string, string>();
  for (const attempt of renewalAttempts) {
    if (!attempt.targetHistoryId) continue;
    renewalHistoryIds.set(
      candidateKey(attempt.result.orgId, attempt.result.connectionId),
      attempt.targetHistoryId
    );
  }

  const catchUpCollectionDeadlineMs = collectionDeadline();
  const catchUpCollection = await collectCatchUpCandidates(
    catchUpLimit,
    () => clock() < catchUpCollectionDeadlineMs
  );
  const catchUps: GmailWatchRenewalSweepResult["catchUps"] = [];
  let catchUpCandidatesProcessed = 0;
  let persistedCatchUpOrgId: string | null = null;
  for (
    let offset = 0;
    offset < catchUpCollection.candidates.length;
    offset += GMAIL_HISTORY_CATCHUP_CONCURRENCY
  ) {
    if (!canStartWork()) break;
    const batch = catchUpCollection.candidates.slice(
      offset,
      offset + GMAIL_HISTORY_CATCHUP_CONCURRENCY
    );
    catchUps.push(
      ...(await Promise.all(
        batch.map((candidate) =>
          withGmailRequestDeadline(workDeadlineMs, () =>
            catchUpCandidate(
              candidate,
              renewalHistoryIds,
              now,
              workDeadlineMs
            )
          )
        )
      ))
    );
    catchUpCandidatesProcessed += batch.length;
    const completedThroughOrgId = batch.at(-1)?.orgId;
    if (
      completedThroughOrgId &&
      completedThroughOrgId !== persistedCatchUpOrgId
    ) {
      await persistCatchUpCursor(completedThroughOrgId);
      persistedCatchUpOrgId = completedThroughOrgId;
    }
  }
  if (
    catchUpCandidatesProcessed === catchUpCollection.candidates.length &&
    catchUpCollection.lastScannedOrgId &&
    catchUpCollection.lastScannedOrgId !== persistedCatchUpOrgId
  ) {
    await persistCatchUpCursor(catchUpCollection.lastScannedOrgId);
    persistedCatchUpOrgId = catchUpCollection.lastScannedOrgId;
  }

  const results = renewalAttempts.map(({ result }) => result);
  const failed = results.filter((result) => !result.ok).length;
  // A daily job with a 48-hour renewal window must complete a full due-watch
  // pass within two runs. Saturating either production bound is therefore an
  // operational error even if every attempted users.watch call succeeded.
  const orgScanLimitReached =
    renewalCollection.orgsScanned >=
    MAX_GMAIL_WATCH_RENEWAL_ORGS_PER_RUN;
  const renewalLimitReached =
    renewalLimit === MAX_GMAIL_WATCH_RENEWALS_PER_RUN &&
    renewalCollection.candidates.length >= renewalLimit;
  const catchUpOrgScanLimitReached =
    catchUpCollection.orgsScanned >=
    MAX_GMAIL_HISTORY_CATCHUP_ORGS_PER_RUN;
  const catchUpLimitReached =
    catchUpLimit === MAX_GMAIL_HISTORY_CATCHUPS_PER_RUN &&
    catchUpCollection.candidates.length >= catchUpLimit;
  const catchUpDeferred = catchUps.filter(
    ({ status }) => status === "deferred"
  ).length;
  const catchUpFailed = catchUps.filter(
    ({ status }) => status === "failed"
  ).length;
  const catchUpFailedMessages = catchUps.reduce(
    (total, result) => total + (result.failedMessages ?? 0),
    0
  );
  const caughtUp = catchUps.length - catchUpDeferred - catchUpFailed;
  const capacityLimited = orgScanLimitReached || renewalLimitReached;
  const deadlineReached =
    renewalCollection.stoppedEarly ||
    renewalCandidatesProcessed < renewalCollection.candidates.length ||
    catchUpCollection.stoppedEarly ||
    catchUpCandidatesProcessed < catchUpCollection.candidates.length;

  return {
    results,
    catchUps,
    summary: {
      orgs: renewalCollection.orgsScanned,
      candidates: renewalCollection.candidates.length,
      connections: results.length,
      renewed: results.length - failed,
      failed,
      orgScanLimitReached,
      renewalLimitReached,
      catchUpOrgs: catchUpCollection.orgsScanned,
      catchUpCandidates: catchUpCollection.candidates.length,
      catchUps: catchUps.length,
      caughtUp,
      catchUpDeferred,
      catchUpFailed,
      catchUpFailedMessages,
      catchUpOrgScanLimitReached,
      catchUpLimitReached,
      deadlineReached,
    },
    failed:
      failed > 0 ||
      capacityLimited ||
      deadlineReached ||
      catchUpFailed > 0 ||
      catchUpFailedMessages > 0,
  };
}
