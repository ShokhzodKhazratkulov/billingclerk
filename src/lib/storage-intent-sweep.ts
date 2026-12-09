import "server-only";

import type { Prisma } from "@prisma/client";
import prisma from "@/lib/db";
import { captureError } from "@/lib/observe";
import { errorText } from "@/lib/prisma-errors";
import {
  STORAGE_WRITE_INTENT_ROW_START_HEADROOM_MS,
  StorageIntentDeadlineExceededError,
  reconcileStorageWriteIntents,
  isStorageIntentDeadlineExceeded,
  type StorageWriteIntentReconcileSummary,
} from "@/lib/storage-write-intent";

/** cron-job.org runs the storage-only endpoint every 15 minutes. Intents are
 * deliberately ineligible for their first 15 minutes, so a tighter cadence
 * buys little. Forty service-wide and twenty per-org are admission ceilings,
 * not a promised drain count: the shared 24-second route deadline may stop a
 * run earlier, and `deadlineReached` makes that truncation operationally loud. */
export const STORAGE_INTENT_SWEEP_CAP = 40;
export const STORAGE_INTENT_PER_ORG_CAP = 20;
export const STORAGE_INTENT_ORG_SCAN_CAP = 40;
export const STORAGE_INTENT_SWEEP_CURSOR_KEY =
  "cron:storage-write-intents:org-cursor";
export const STORAGE_INTENT_SWEEP_DB_BUDGET_MS = 3_000;
export const STORAGE_INTENT_SWEEP_RESPONSE_RESERVE_MS = 1_000;
const STORAGE_INTENT_ORG_START_HEADROOM_MS =
  STORAGE_WRITE_INTENT_ROW_START_HEADROOM_MS +
  STORAGE_INTENT_SWEEP_DB_BUDGET_MS;

const emptySummary = (): StorageWriteIntentReconcileSummary => ({
  scanned: 0,
  cleaned: 0,
  receipted: 0,
  failed: 0,
  deadlineReached: false,
});

export interface StorageIntentSweepResult {
  orgsExamined: number;
  summary: StorageWriteIntentReconcileSummary;
  perOrg: Array<{
    orgId: string;
    storageIntents: StorageWriteIntentReconcileSummary;
  }>;
}

function sweepTransactionOptions(
  deadlineAt: number | undefined,
  clock: () => number
): { timeout: number; maxWait: number } | undefined {
  if (deadlineAt === undefined) return undefined;
  const remaining = Math.floor(
    deadlineAt - clock() - STORAGE_INTENT_SWEEP_RESPONSE_RESERVE_MS
  );
  if (remaining < 2) throw new StorageIntentDeadlineExceededError();
  const operationBudget = Math.min(
    STORAGE_INTENT_SWEEP_DB_BUDGET_MS,
    remaining
  );
  const maxWait = Math.max(
    1,
    Math.min(500, Math.floor(operationBudget / 4))
  );
  return {
    timeout: Math.max(1, operationBudget - maxWait),
    maxWait,
  };
}

async function withSweepTransaction<T>(
  execute: (tx: Prisma.TransactionClient) => Promise<T>,
  deadlineAt: number | undefined,
  clock: () => number
): Promise<T> {
  if (deadlineAt === undefined) {
    return execute(prisma as unknown as Prisma.TransactionClient);
  }
  // Share one operation budget across retries. A transient pool-acquisition
  // failure must not restart the 3s budget or replay a callback that may have
  // already written the cursor. Production hit this before the callback began
  // at 2026-09-26T07:15Z (500ms maxWait, 749ms total failed invocation).
  const operationDeadline = Math.min(
    deadlineAt,
    clock() + STORAGE_INTENT_SWEEP_DB_BUDGET_MS +
      STORAGE_INTENT_SWEEP_RESPONSE_RESERVE_MS
  );
  for (let attempt = 0; ; attempt += 1) {
    let started = false;
    try {
      return await prisma.$transaction((tx) => {
        started = true;
        return execute(tx);
      }, sweepTransactionOptions(operationDeadline, clock));
    } catch (error) {
      if (
        started || attempt >= 2 ||
        !errorText(error).includes("Unable to start a transaction in the given time.")
      ) {
        throw error;
      }
      console.warn("[storage-intents] retrying transaction acquisition", {
        attempt: attempt + 1,
      });
    }
  }
}

/** Bounded, tenant-rotating orchestration for the frequent storage-only job.
 * Reconciliation owns namespace validation, live-receipt checks, CAS, RLS,
 * and DELETE timeouts; this layer owns only service-wide throughput/fairness. */
export async function sweepStorageWriteIntents(
  now = new Date(),
  options: {
    deadlineAt?: number;
    clock?: () => number;
  } = {}
): Promise<StorageIntentSweepResult> {
  const clock = options.clock ?? Date.now;
  const summary = emptySummary();
  let orderedOrgs: Array<{ id: string }>;
  try {
    orderedOrgs = await withSweepTransaction(async (tx) => {
      const cursor = await tx.appConfig.findUnique({
        where: { key: STORAGE_INTENT_SWEEP_CURSOR_KEY },
        select: { value: true },
      });
      const cursorOrgId = cursor?.value ?? null;
      if (cursorOrgId === null) {
        return tx.organization.findMany({
          select: { id: true },
          orderBy: { id: "asc" },
          take: STORAGE_INTENT_ORG_SCAN_CAP,
        });
      }

      const tail = await tx.organization.findMany({
        select: { id: true },
        orderBy: { id: "asc" },
        where: { id: { gt: cursorOrgId } },
        take: STORAGE_INTENT_ORG_SCAN_CAP,
      });
      if (tail.length === STORAGE_INTENT_ORG_SCAN_CAP) return tail;

      const head = await tx.organization.findMany({
        select: { id: true },
        orderBy: { id: "asc" },
        where: { id: { lte: cursorOrgId } },
        take: STORAGE_INTENT_ORG_SCAN_CAP - tail.length,
      });
      return [...tail, ...head];
    }, options.deadlineAt, clock);
  } catch (error) {
    if (isStorageIntentDeadlineExceeded(error)) {
      summary.deadlineReached = true;
      return { orgsExamined: 0, summary, perOrg: [] };
    }
    throw error;
  }
  let remaining = STORAGE_INTENT_SWEEP_CAP;
  const perOrg: StorageIntentSweepResult["perOrg"] = [];

  for (const { id: orgId } of orderedOrgs) {
    if (remaining === 0 || perOrg.length === STORAGE_INTENT_ORG_SCAN_CAP) {
      break;
    }
    if (
      options.deadlineAt !== undefined &&
      options.deadlineAt - clock() < STORAGE_INTENT_ORG_START_HEADROOM_MS
    ) {
      summary.deadlineReached = true;
      break;
    }
    const requestedLimit = Math.min(STORAGE_INTENT_PER_ORG_CAP, remaining);
    let storageIntents = emptySummary();
    try {
      storageIntents = await reconcileStorageWriteIntents(orgId, {
        now,
        limit: requestedLimit,
        ...(options.deadlineAt === undefined
          ? {}
          : { deadlineAt: options.deadlineAt, clock }),
      });
    } catch (error) {
      storageIntents.failed = 1;
      // Reconciliation may have completed irreversible DELETEs before a later
      // database phase threw. Charge the whole admitted slice when its precise
      // partial count is unavailable so no invocation can exceed 40 dispatches.
      remaining -= requestedLimit;
      captureError(error, {
        scope: "cron.storage-intents.tenant",
        extra: { orgId },
      });
    }
    if (storageIntents.scanned > 0) {
      remaining -= Math.min(remaining, storageIntents.scanned);
    }
    summary.scanned += storageIntents.scanned;
    summary.cleaned += storageIntents.cleaned;
    summary.receipted += storageIntents.receipted;
    summary.failed += storageIntents.failed;
    summary.deadlineReached ||= storageIntents.deadlineReached;
    perOrg.push({ orgId, storageIntents });

    // Advance even after a tenant failure. Its durable rows remain, while the
    // cursor prevents one poison tenant from owning every external run.
    try {
      await withSweepTransaction(
        (tx) =>
          tx.appConfig.upsert({
            where: { key: STORAGE_INTENT_SWEEP_CURSOR_KEY },
            create: {
              key: STORAGE_INTENT_SWEEP_CURSOR_KEY,
              value: orgId,
              isSecret: true,
            },
            update: { value: orgId, isSecret: true },
          }),
        options.deadlineAt,
        clock
      );
    } catch (error) {
      if (isStorageIntentDeadlineExceeded(error)) {
        summary.deadlineReached = true;
        break;
      }
      throw error;
    }
    if (summary.deadlineReached) break;
  }

  return { orgsExamined: perOrg.length, summary, perOrg };
}
