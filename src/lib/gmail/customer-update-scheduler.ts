/**
 * Fair, bounded scheduler for Gmail customer-update outbox deliveries.
 *
 * This is intentionally trigger-agnostic. The short-cadence jobs route can
 * give it the time and delivery budget left in that invocation; Gmail send
 * work stays outside database transactions and every org is visited at most
 * once before an org with additional backlog gets a second turn.
 */
import "server-only";
import { captureError } from "@/lib/observe";
import {
  collectGmailCustomerUpdateOrgIds,
  MAX_GMAIL_CUSTOMER_UPDATE_ORGS_PER_RUN,
  persistGmailCustomerUpdateCursor,
} from "@/lib/gmail/customer-update-candidates";
import { deliverGmailCustomerUpdate } from "@/lib/gmail/customer-update-delivery";
import { claimNextGmailCustomerUpdate } from "@/lib/gmail/customer-update-outbox";

export const MAX_GMAIL_CUSTOMER_UPDATE_DELIVERIES_PER_RUN = 50;
export const GMAIL_CUSTOMER_UPDATE_SWEEP_BUDGET_MS = 25_000;
// A Gmail transport call alone may consume 20 seconds. Do not start another
// batch when the caller cannot give it that timeout plus local settlement room.
export const GMAIL_CUSTOMER_UPDATE_START_HEADROOM_MS = 21_000;
export const GMAIL_CUSTOMER_UPDATE_COLLECTION_TIMEOUT_MS = 3_000;
export const GMAIL_CUSTOMER_UPDATE_CURSOR_TIMEOUT_MS = 1_000;
const MAX_CONCURRENCY = 10;
const DEFAULT_CONCURRENCY = 5;
const ATTEMPT_SETTLEMENT_HEADROOM_MS = 1_000;

type CustomerUpdateSweepStatus =
  | "sent"
  | "failed"
  | "cancelled"
  | "unknown"
  | "error";

export interface GmailCustomerUpdateSweepResult {
  results: Array<{
    orgId: string;
    deliveryId?: string;
    status: CustomerUpdateSweepStatus;
    code?: string;
  }>;
  summary: {
    orgs: number;
    attempted: number;
    sent: number;
    failed: number;
    unknown: number;
    paused: number;
    recovered: number;
    errors: number;
    deadlineReached: boolean;
  };
}

interface SweepAttempt {
  orgId: string;
  hadWork: boolean;
  deliveryId?: string;
  status?: CustomerUpdateSweepStatus;
  code?: string;
  paused: number;
  recovered: number;
  timedOut?: boolean;
}

function boundedOperation<T>(
  operation: Promise<T>,
  timeoutMs: number,
  onLateError: (error: unknown) => void
): Promise<{ ok: true; value: T } | { ok: false }> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timeout = setTimeout(() => {
      settled = true;
      resolve({ ok: false });
    }, Math.max(1, timeoutMs));
    void operation.then(
      (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        resolve({ ok: true, value });
      },
      (error: unknown) => {
        if (settled) {
          onLateError(error);
          return;
        }
        settled = true;
        clearTimeout(timeout);
        reject(error);
      }
    );
  });
}

function boundedInteger(
  requested: number | undefined,
  maximum: number,
  fallback: number
): number {
  if (requested === undefined) return fallback;
  if (!Number.isFinite(requested)) return 0;
  return Math.max(0, Math.min(maximum, Math.floor(requested)));
}

async function attemptOneOrg(
  orgId: string,
  now: Date
): Promise<SweepAttempt> {
  let claimed: Awaited<ReturnType<typeof claimNextGmailCustomerUpdate>>;
  try {
    claimed = await claimNextGmailCustomerUpdate(orgId, now);
  } catch (error) {
    captureError(error, {
      scope: "cron.gmail-customer-update.claim",
      extra: { orgId },
    });
    return {
      orgId,
      hadWork: false,
      status: "error",
      code: "claim_failed",
      paused: 0,
      recovered: 0,
    };
  }
  if (!claimed.work) {
    return {
      orgId,
      hadWork: false,
      paused: claimed.paused,
      recovered: claimed.recovered,
    };
  }

  try {
    const result = await deliverGmailCustomerUpdate(claimed.work);
    return {
      orgId,
      hadWork: true,
      deliveryId: claimed.work.deliveryId,
      status: result.status,
      code: result.status === "sent" ? undefined : result.code,
      paused: claimed.paused,
      recovered: claimed.recovered,
    };
  } catch (error) {
    // The row remains Processing under a bounded lease. A later sweep
    // reconciles its GmailSendAttempt before deciding whether a retry is safe.
    captureError(error, {
      scope: "cron.gmail-customer-update.deliver",
      extra: {
        orgId,
        deliveryId: claimed.work.deliveryId,
      },
    });
    return {
      orgId,
      hadWork: true,
      deliveryId: claimed.work.deliveryId,
      status: "error",
      code: "delivery_failed_unexpectedly",
      paused: claimed.paused,
      recovered: claimed.recovered,
    };
  }
}

function attemptOneOrgBeforeDeadline(
  orgId: string,
  now: Date,
  deadlineAt: number,
  clock: () => number
): Promise<SweepAttempt> {
  const timeoutMs = Math.max(
    1,
    deadlineAt - clock() - ATTEMPT_SETTLEMENT_HEADROOM_MS
  );
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result: SweepAttempt) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      resolve(result);
    };
    const timeout = setTimeout(
      () =>
        finish({
          orgId,
          hadWork: false,
          status: "error",
          code: "attempt_deadline_exceeded",
          paused: 0,
          recovered: 0,
          timedOut: true,
        }),
      timeoutMs
    );
    void attemptOneOrg(orgId, now).then(finish);
  });
}

export async function runGmailCustomerUpdateSweep(options: {
  now?: Date;
  deadlineAt?: number;
  maxDeliveries?: number;
  maxOrgs?: number;
  concurrency?: number;
  clock?: () => number;
} = {}): Promise<GmailCustomerUpdateSweepResult> {
  const clock = options.clock ?? Date.now;
  const now = options.now ?? new Date();
  const deadlineAt =
    options.deadlineAt ?? clock() + GMAIL_CUSTOMER_UPDATE_SWEEP_BUDGET_MS;
  const maxDeliveries = boundedInteger(
    options.maxDeliveries,
    MAX_GMAIL_CUSTOMER_UPDATE_DELIVERIES_PER_RUN,
    MAX_GMAIL_CUSTOMER_UPDATE_DELIVERIES_PER_RUN
  );
  const maxOrgs = boundedInteger(
    options.maxOrgs,
    MAX_GMAIL_CUSTOMER_UPDATE_ORGS_PER_RUN,
    MAX_GMAIL_CUSTOMER_UPDATE_ORGS_PER_RUN
  );
  const concurrency = boundedInteger(
    options.concurrency,
    MAX_CONCURRENCY,
    DEFAULT_CONCURRENCY
  );
  const summary: GmailCustomerUpdateSweepResult["summary"] = {
    orgs: 0,
    attempted: 0,
    sent: 0,
    failed: 0,
    unknown: 0,
    paused: 0,
    recovered: 0,
    errors: 0,
    deadlineReached: false,
  };
  const results: GmailCustomerUpdateSweepResult["results"] = [];
  if (maxDeliveries === 0 || maxOrgs === 0 || concurrency === 0) {
    return { results, summary };
  }

  const collectionBudget = Math.min(
    GMAIL_CUSTOMER_UPDATE_COLLECTION_TIMEOUT_MS,
    deadlineAt - clock() - GMAIL_CUSTOMER_UPDATE_START_HEADROOM_MS
  );
  if (collectionBudget <= 0) {
    summary.deadlineReached = true;
    return { results, summary };
  }
  const collection = await boundedOperation(
    collectGmailCustomerUpdateOrgIds(maxOrgs),
    collectionBudget,
    (error) =>
      captureError(error, {
        scope: "cron.gmail-customer-update.collect-late",
      })
  );
  if (!collection.ok) {
    summary.deadlineReached = true;
    summary.errors += 1;
    return { results, summary };
  }
  const candidates = collection.value;
  const visited = new Set<string>();
  let queue = candidates;
  let firstRound = true;
  let completedThroughOrgId: string | null = null;

  while (queue.length > 0 && summary.attempted < maxDeliveries) {
    const nextRound: string[] = [];
    let index = 0;
    while (index < queue.length && summary.attempted < maxDeliveries) {
      if (
        deadlineAt - clock() <
        GMAIL_CUSTOMER_UPDATE_START_HEADROOM_MS
      ) {
        summary.deadlineReached = true;
        break;
      }
      const remaining = maxDeliveries - summary.attempted;
      const batch = queue.slice(
        index,
        index + Math.min(concurrency, remaining)
      );
      const attempts = await Promise.all(
        batch.map((orgId) =>
          attemptOneOrgBeforeDeadline(
            orgId,
            now,
            deadlineAt,
            clock
          )
        )
      );
      index += batch.length;
      for (const attempt of attempts) {
        visited.add(attempt.orgId);
        summary.paused += attempt.paused;
        summary.recovered += attempt.recovered;
        if (attempt.timedOut) summary.deadlineReached = true;
        if (attempt.hadWork) {
          summary.attempted += 1;
          nextRound.push(attempt.orgId);
        }
        if (!attempt.status) continue;
        results.push({
          orgId: attempt.orgId,
          deliveryId: attempt.deliveryId,
          status: attempt.status,
          code: attempt.code,
        });
        if (attempt.status === "error") summary.errors += 1;
        else if (attempt.status === "sent") summary.sent += 1;
        else if (attempt.status === "failed") summary.failed += 1;
        else if (attempt.status === "unknown") summary.unknown += 1;
      }
      if (firstRound) {
        completedThroughOrgId = batch.at(-1) ?? completedThroughOrgId;
      }
      if (summary.deadlineReached) break;
    }
    if (summary.deadlineReached || summary.attempted >= maxDeliveries) break;
    if (!firstRound) {
      // Only orgs that produced work remain in subsequent rounds. This drains
      // bounded backlog without repeatedly probing idle tenants.
      queue = nextRound;
    } else {
      // Include work-producing orgs from the entire first pass, not just the
      // final batch.
      queue = nextRound;
      firstRound = false;
    }
  }

  summary.orgs = visited.size;
  if (completedThroughOrgId) {
    try {
      const cursorBudget = Math.min(
        GMAIL_CUSTOMER_UPDATE_CURSOR_TIMEOUT_MS,
        deadlineAt - clock()
      );
      if (cursorBudget <= 0) {
        summary.deadlineReached = true;
      } else {
        const persisted = await boundedOperation(
          persistGmailCustomerUpdateCursor(completedThroughOrgId),
          cursorBudget,
          (error) =>
            captureError(error, {
              scope: "cron.gmail-customer-update.persist-cursor-late",
              extra: { orgId: completedThroughOrgId },
            })
        );
        if (!persisted.ok) summary.errors += 1;
      }
    } catch (error) {
      summary.errors += 1;
      captureError(error, {
        scope: "cron.gmail-customer-update.persist-cursor",
        extra: { orgId: completedThroughOrgId },
      });
    }
  }
  return { results, summary };
}
