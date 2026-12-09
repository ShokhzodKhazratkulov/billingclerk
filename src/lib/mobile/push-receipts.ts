import "server-only";

import prisma from "@/lib/db";
import {
  ExpoPushDeadlineExceededError,
  getExpoPushReceipts,
  isExpoPushDeadlineExceeded,
} from "@/lib/mobile/expo-push";
import { captureError } from "@/lib/observe";
import { retryTransactionStart } from "@/lib/prisma-transaction-retry";
import { withOrg } from "@/lib/with-org";

const RECEIPT_RETRY_DELAY_MS = 15 * 60_000;
const RECEIPT_RETENTION_MS = 7 * 24 * 60 * 60_000;
const MAX_RECEIPT_ATTEMPTS = 8;
const RECEIPTS_PER_ORG = 100;
const DB_DEADLINE_RESERVE_MS = 25;
const RECEIPT_SWEEP_CURSOR_KEY = "cron:mobile-push-receipts:org-cursor";

interface PendingPushReceipt {
  id: string;
  receiptId: string;
  expoPushToken: string;
  attempts: number;
}

interface DeadlineTransactionBudget {
  timeoutMs: number;
  maxWaitMs: number;
}

export interface MobilePushReceiptSummary {
  orgs: number;
  requested: number;
  delivered: number;
  errors: number;
  pending: number;
  missing: number;
  disabledDevices: number;
  requestFailures: number;
  deadlineReached: boolean;
}

function emptySummary(): MobilePushReceiptSummary {
  return {
    orgs: 0,
    requested: 0,
    delivered: 0,
    errors: 0,
    pending: 0,
    missing: 0,
    disabledDevices: 0,
    requestFailures: 0,
    deadlineReached: false,
  };
}

function remainingBudgetMs(
  deadlineAt: number | undefined,
  clock: () => number
): number | null {
  if (deadlineAt === undefined) return null;
  const remaining = Math.floor(deadlineAt - clock() - DB_DEADLINE_RESERVE_MS);
  if (remaining <= 0) throw new ExpoPushDeadlineExceededError();
  return remaining;
}

function deadlineTransactionOptions(
  deadlineAt: number | undefined,
  clock: () => number
): DeadlineTransactionBudget | undefined {
  const remaining = remainingBudgetMs(deadlineAt, clock);
  if (remaining === null) return undefined;
  if (remaining < 2) throw new ExpoPushDeadlineExceededError();
  // Prisma applies maxWait before the transaction timeout. Budget both phases
  // inside the same absolute window instead of allowing maxWait + remaining.
  const maxWaitMs = Math.max(1, Math.min(500, Math.floor(remaining / 4)));
  return {
    timeoutMs: remaining - maxWaitMs,
    maxWaitMs,
  };
}

function isDeadlineDbTimeout(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const candidate = error as { code?: unknown; message?: unknown };
  return (
    (candidate.code === "P2028" || candidate.code === "P2024") &&
    typeof candidate.message === "string" &&
    /timed out|timeout|expired transaction/i.test(
      candidate.message
    )
  );
}

function deadlineWasConsumed(
  error: unknown,
  deadlineAt: number | undefined,
  clock: () => number
): boolean {
  return (
    deadlineAt !== undefined &&
    (clock() >= deadlineAt - DB_DEADLINE_RESERVE_MS ||
      isDeadlineDbTimeout(error))
  );
}

function settleDatabaseWorkBeforeDeadline<T>(
  operation: Promise<T>,
  deadlineAt: number | undefined,
  clock: () => number
): Promise<T> {
  if (deadlineAt === undefined) return operation;
  const remaining = Math.floor(
    deadlineAt - clock() - DB_DEADLINE_RESERVE_MS
  );
  if (remaining <= 0) {
    // The operation was already created; consume its eventual rejection even
    // when computing its initial budget used the last of our wall-clock time.
    void operation.catch(() => undefined);
    return Promise.reject(new ExpoPushDeadlineExceededError());
  }

  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const timeout = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new ExpoPushDeadlineExceededError());
    }, Math.max(1, remaining));
    void operation.then(
      (value) => {
        if (settled) return;
        if (clock() >= deadlineAt - DB_DEADLINE_RESERVE_MS) {
          settled = true;
          clearTimeout(timeout);
          reject(new ExpoPushDeadlineExceededError());
          return;
        }
        settled = true;
        clearTimeout(timeout);
        resolve(value);
      },
      (error: unknown) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        reject(error);
      }
    );
  });
}

type ReceiptSweepOrgClaim =
  | { status: "claimed"; orgId: string }
  | { status: "empty" | "busy" };

async function claimNextReceiptSweepOrganization(
  deadlineAt: number,
  clock: () => number
): Promise<ReceiptSweepOrgClaim> {
  try {
    const claim = retryTransactionStart((markStarted) => {
      const budget = deadlineTransactionOptions(deadlineAt, clock);
      if (!budget) throw new ExpoPushDeadlineExceededError();
      return prisma.$transaction(
      async (tx): Promise<ReceiptSweepOrgClaim> => {
        markStarted();
        // The cursor is global, so claiming its next tenant must be global too.
        // The TRY variant returns bool (not PostgreSQL void) and never waits;
        // Prisma's interactive timeout does not cancel an in-flight advisory
        // lock query, so the blocking form would violate the absolute deadline.
        const [lock] = await tx.$queryRaw<Array<{ locked: boolean }>>`
          SELECT pg_try_advisory_xact_lock(
            hashtextextended(${"mobile-push-receipt-sweep"}, 0)
          ) AS locked
        `;
        if (!lock?.locked) return { status: "busy" } as const;

        const cursor = await tx.appConfig.findUnique({
          where: { key: RECEIPT_SWEEP_CURSOR_KEY },
          select: { value: true },
        });
        const tail = await tx.organization.findFirst({
          ...(cursor
            ? { where: { id: { gt: cursor.value } } }
            : {}),
          orderBy: { id: "asc" },
          select: { id: true },
        });
        const next =
          tail ??
          (await tx.organization.findFirst({
            orderBy: { id: "asc" },
            select: { id: true },
          }));
        if (!next) return { status: "empty" } as const;

        // Connection establishment is outside Prisma's interactive timeout in
        // the driver-adapter path. Recheck the wall clock before the durable
        // write so a late-started transaction cannot advance an unprocessed
        // cursor after the caller has already returned for its deadline.
        if (clock() >= deadlineAt - DB_DEADLINE_RESERVE_MS) {
          throw new ExpoPushDeadlineExceededError();
        }

        await tx.appConfig.upsert({
          where: { key: RECEIPT_SWEEP_CURSOR_KEY },
          update: { value: next.id, isSecret: true },
          create: {
            key: RECEIPT_SWEEP_CURSOR_KEY,
            value: next.id,
            isSecret: true,
          },
        });
        return { status: "claimed", orgId: next.id } as const;
      },
      { timeout: budget.timeoutMs, maxWait: budget.maxWaitMs }
      );
    });
    return await settleDatabaseWorkBeforeDeadline(claim, deadlineAt, clock);
  } catch (error) {
    if (deadlineWasConsumed(error, deadlineAt, clock)) {
      throw new ExpoPushDeadlineExceededError();
    }
    throw error;
  }
}

export async function processMobilePushReceiptsForOrg(
  orgId: string,
  now: Date = new Date(),
  options: { deadlineAt?: number; clock?: () => number } = {}
): Promise<MobilePushReceiptSummary> {
  const summary = emptySummary();
  summary.orgs = 1;
  const clock = options.clock ?? Date.now;
  let pending: PendingPushReceipt[];
  try {
    pending = await settleDatabaseWorkBeforeDeadline(
      retryTransactionStart((markStarted) => withOrg(
        orgId,
        (tx) => {
          markStarted();
          return tx.mobilePushReceipt.findMany({
            where: {
              orgId,
              status: "Pending",
              availableAt: { lte: now },
            },
            orderBy: [{ availableAt: "asc" }, { id: "asc" }],
            select: {
              id: true,
              receiptId: true,
              expoPushToken: true,
              attempts: true,
            },
            take: RECEIPTS_PER_ORG,
          });
        },
        deadlineTransactionOptions(options.deadlineAt, clock)
      )),
      options.deadlineAt,
      clock
    );
  } catch (error) {
    if (deadlineWasConsumed(error, options.deadlineAt, clock)) {
      throw new ExpoPushDeadlineExceededError();
    }
    throw error;
  }
  summary.requested = pending.length;

  const receipts =
    pending.length === 0
      ? []
      : await getExpoPushReceipts(pending.map((row) => row.receiptId), {
          deadlineAt: options.deadlineAt,
          clock,
        });
  const receiptById = new Map(receipts.map((receipt) => [receipt.id, receipt]));
  const providerErrorCodes: string[] = [];
  const retentionCutoff = new Date(now.getTime() - RECEIPT_RETENTION_MS);

  try {
    await settleDatabaseWorkBeforeDeadline(
      retryTransactionStart((markStarted) => withOrg(
        orgId,
        async (tx) => {
        markStarted();
        for (const row of pending) {
          const receipt = receiptById.get(row.receiptId);
          const attempts = row.attempts + 1;
          const missing = !receipt && attempts >= MAX_RECEIPT_ATTEMPTS;
          const status = receipt
            ? receipt.status === "ok"
              ? "Ok"
              : "Error"
            : missing
              ? "Missing"
              : "Pending";
          const errorCode = receipt?.status === "error" ? receipt.code : null;
          const errorMessage =
            receipt?.status === "error"
              ? receipt.message?.slice(0, 500) ??
                "Expo reported a receipt error."
              : missing
                ? "Expo did not return a receipt before the retry budget expired."
                : null;
          const updated = await tx.mobilePushReceipt.updateMany({
            where: {
              id: row.id,
              orgId,
              status: "Pending",
              attempts: row.attempts,
            },
            data: {
              status,
              attempts,
              checkedAt: now,
              errorCode,
              errorMessage,
              ...(status === "Pending"
                ? {
                    availableAt: new Date(
                      now.getTime() + RECEIPT_RETRY_DELAY_MS
                    ),
                  }
                : {}),
            },
          });
          if (updated.count === 0) continue;

          if (status === "Ok") summary.delivered += 1;
          if (status === "Pending") summary.pending += 1;
          if (status === "Missing") summary.missing += 1;
          if (status === "Error" && errorCode !== "DeviceNotRegistered") {
            summary.errors += 1;
            providerErrorCodes.push(errorCode ?? "UnknownReceiptError");
          }
          if (errorCode === "DeviceNotRegistered") {
            const disabled = await tx.mobileDevice.updateMany({
              where: {
                orgId,
                status: "Active",
                expoPushToken: row.expoPushToken,
              },
              data: { expoPushToken: null, status: "Disabled" },
            });
            summary.disabledDevices += disabled.count;
          }
        }

        await tx.mobilePushReceipt.deleteMany({
          where: {
            orgId,
            status: { in: ["Ok", "Error", "Missing"] },
            checkedAt: { lt: retentionCutoff },
          },
        });
        },
        deadlineTransactionOptions(options.deadlineAt, clock)
      )),
      options.deadlineAt,
      clock
    );
  } catch (error) {
    if (deadlineWasConsumed(error, options.deadlineAt, clock)) {
      throw new ExpoPushDeadlineExceededError();
    }
    throw error;
  }

  for (const code of providerErrorCodes) {
    captureError(new Error(`Expo push receipt failed: ${code}`), {
      scope: "mobile.push.receipt",
      extra: { orgId, code },
    });
  }
  return summary;
}

export async function runMobilePushReceiptSweep(input: {
  deadlineAt: number;
  maxOrgs?: number;
  now?: Date;
  clock?: () => number;
}): Promise<MobilePushReceiptSummary> {
  const summary = emptySummary();
  const now = input.now ?? new Date();
  const clock = input.clock ?? Date.now;
  if (clock() >= input.deadlineAt - DB_DEADLINE_RESERVE_MS) {
    summary.deadlineReached = true;
    return summary;
  }
  const requestedMaxOrgs = input.maxOrgs ?? 100;
  const maxOrgs = Number.isFinite(requestedMaxOrgs)
    ? Math.max(0, Math.floor(requestedMaxOrgs))
    : 0;
  if (maxOrgs === 0) return summary;

  // Checkpoint before each attempt. Unlike wall-clock rotation, this remains
  // fair for every scheduler cadence and resumes after the last org actually
  // claimed when a deadline truncates the batch.
  const claimedThisRun = new Set<string>();
  for (let index = 0; index < maxOrgs; index += 1) {
    if (clock() >= input.deadlineAt - DB_DEADLINE_RESERVE_MS) {
      summary.deadlineReached = true;
      break;
    }
    let claim: ReceiptSweepOrgClaim;
    try {
      claim = await claimNextReceiptSweepOrganization(input.deadlineAt, clock);
    } catch (error) {
      if (isExpoPushDeadlineExceeded(error)) {
        summary.deadlineReached = true;
        break;
      }
      throw error;
    }
    if (claim.status !== "claimed") break;
    if (claimedThisRun.has(claim.orgId)) break;
    claimedThisRun.add(claim.orgId);
    const orgId = claim.orgId;

    if (clock() >= input.deadlineAt - DB_DEADLINE_RESERVE_MS) {
      summary.deadlineReached = true;
      break;
    }
    try {
      const result = await processMobilePushReceiptsForOrg(orgId, now, {
        deadlineAt: input.deadlineAt,
        clock,
      });
      summary.orgs += result.orgs;
      summary.requested += result.requested;
      summary.delivered += result.delivered;
      summary.errors += result.errors;
      summary.pending += result.pending;
      summary.missing += result.missing;
      summary.disabledDevices += result.disabledDevices;
      if (clock() >= input.deadlineAt - DB_DEADLINE_RESERVE_MS) {
        summary.deadlineReached = true;
        break;
      }
    } catch (error) {
      if (isExpoPushDeadlineExceeded(error)) {
        summary.deadlineReached = true;
        break;
      }
      summary.requestFailures += 1;
      captureError(error, {
        scope: "mobile.push.receipt.request",
        extra: { orgId },
      });
    }
  }
  return summary;
}
