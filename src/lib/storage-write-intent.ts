/**
 * Durable object-write intents for the distributed PUT/receipt boundary.
 *
 * An S3-compatible PUT can commit remotely after the local request aborts. A
 * one-shot compensating DELETE can then race ahead of that late commit. Before
 * dispatching a document PUT we therefore persist the exact, tenant-namespaced
 * key in AgentCursor. `createDocumentRow` clears the intent in the SAME tenant
 * transaction as the durable Document receipt. Anything left after the
 * originating 300-second function is long dead is reconciled by retention.
 *
 * AgentCursor is intentionally a generic tenant `(orgId,key)->value` store and
 * already has full RLS. This avoids a schema migration for one small durable
 * state machine while preserving exact-key recovery.
 */
import "server-only";

import type { Prisma } from "@prisma/client";
import { withOrg } from "@/lib/with-org";
import { deleteDocument } from "@/lib/storage";
import { captureError } from "@/lib/observe";
import {
  ACCIDENT_POLICE_REPORT_WRITE_INTENT_PREFIX,
  CLAIM_REPAIR_INVOICE_WRITE_INTENT_PREFIX,
  FACTOR_NOA_STAMP_WRITE_INTENT_PREFIX,
  ROADSIDE_REPORT_WRITE_INTENT_PREFIX,
  STORAGE_WRITE_INTENT_PREFIX,
  STORAGE_WRITE_INTENT_QUARANTINE_PREFIX,
  isStorageWriteIntentKeyValid,
  storageWriteIntentCursorKey,
  storageWriteIntentReceiptSurface,
  storageWriteIntentSurfaceFromCursorKey,
  type StorageWriteIntentSurface,
  type StorageCleanupIntentSurface,
} from "@/lib/storage-write-intent-policy";

export {
  ACCIDENT_POLICE_REPORT_WRITE_INTENT_PREFIX,
  CLAIM_REPAIR_INVOICE_WRITE_INTENT_PREFIX,
  FACTOR_NOA_STAMP_WRITE_INTENT_PREFIX,
  ROADSIDE_REPORT_WRITE_INTENT_PREFIX,
  STORAGE_WRITE_INTENT_PREFIX,
  STORAGE_WRITE_INTENT_QUARANTINE_PREFIX,
  storageWriteIntentCursorKey,
};
export type { StorageCleanupIntentSurface, StorageWriteIntentSurface };

export const STORAGE_WRITE_INTENT_STALE_MS = 15 * 60_000;
export const STORAGE_WRITE_INTENT_DELETE_TIMEOUT_MS = 5_000;
// Deadline-driven cron work narrows each RLS transaction to a five-second
// acquire+transaction envelope. Two such spans plus one R2 DELETE must fit
// before a row is admitted, with settlement/response room left over.
export const STORAGE_WRITE_INTENT_DB_OPERATION_BUDGET_MS = 5_000;
export const STORAGE_WRITE_INTENT_DEADLINE_RESERVE_MS = 2_000;
export const STORAGE_WRITE_INTENT_ROW_START_HEADROOM_MS =
  STORAGE_WRITE_INTENT_DB_OPERATION_BUDGET_MS * 2 +
  STORAGE_WRITE_INTENT_DELETE_TIMEOUT_MS +
  STORAGE_WRITE_INTENT_DEADLINE_RESERVE_MS;

interface StorageWriteIntentValueV1 {
  version: 1;
  key: string;
  sha256: string;
}

interface StorageWriteIntentValueV2 {
  version: 2;
  surface: StorageWriteIntentSurface;
  operation: "put" | "delete";
  key: string;
  sha256: string | null;
}

interface ParsedStorageWriteIntent {
  version: 1 | 2;
  surface: StorageWriteIntentSurface;
  operation: "put" | "delete";
  key: string;
  sha256: string | null;
}

type IntentTx = Pick<Prisma.TransactionClient, "agentCursor">;

export interface StorageWriteIntentReconcileSummary {
  scanned: number;
  cleaned: number;
  receipted: number;
  failed: number;
  deadlineReached: boolean;
}

export class StorageIntentDeadlineExceededError extends Error {
  constructor() {
    super("Storage intent reconciliation deadline reached");
    this.name = "StorageIntentDeadlineExceededError";
  }
}

export function isStorageIntentDeadlineExceeded(
  error: unknown
): error is StorageIntentDeadlineExceededError {
  return error instanceof StorageIntentDeadlineExceededError;
}

function deadlineTransactionOptions(
  deadlineAt: number | undefined,
  clock: () => number
): { timeoutMs: number; maxWaitMs: number } | undefined {
  if (deadlineAt === undefined) return undefined;
  const remaining = Math.floor(
    deadlineAt - clock() - STORAGE_WRITE_INTENT_DEADLINE_RESERVE_MS
  );
  if (remaining < 2) throw new StorageIntentDeadlineExceededError();
  const operationBudget = Math.min(
    STORAGE_WRITE_INTENT_DB_OPERATION_BUDGET_MS,
    remaining
  );
  // Prisma applies maxWait before timeout, so their sum—not each value—owns
  // the bounded phase. Preserve most of the slice for the actual transaction.
  const maxWaitMs = Math.max(
    1,
    Math.min(1_000, Math.floor(operationBudget / 4))
  );
  return {
    timeoutMs: Math.max(1, operationBudget - maxWaitMs),
    maxWaitMs,
  };
}

function deleteTimeoutBeforeDeadline(
  requestedTimeoutMs: number,
  deadlineAt: number | undefined,
  clock: () => number
): number {
  if (deadlineAt === undefined) return requestedTimeoutMs;
  // A DELETE acknowledgement still needs one bounded RLS clear/defer span.
  const remaining = Math.floor(
    deadlineAt -
      clock() -
      STORAGE_WRITE_INTENT_DB_OPERATION_BUDGET_MS -
      STORAGE_WRITE_INTENT_DEADLINE_RESERVE_MS
  );
  if (remaining <= 0) throw new StorageIntentDeadlineExceededError();
  return Math.max(1, Math.min(requestedTimeoutMs, remaining));
}

function rowCanStart(deadlineAt: number | undefined, clock: () => number) {
  return (
    deadlineAt === undefined ||
    deadlineAt - clock() >= STORAGE_WRITE_INTENT_ROW_START_HEADROOM_MS
  );
}

/** Keep the original payload byte-shape for ordinary Document intents so a
 * rollback to the previous deploy can still reconcile them. The cursor prefix
 * carries the new surface distinction; old code ignores the new prefix. */
function serializePutIntent(
  key: string,
  sha256: string,
  surface: StorageWriteIntentSurface
): string {
  const value: StorageWriteIntentValueV1 | StorageWriteIntentValueV2 =
    surface === "document"
      ? { version: 1, key, sha256 }
      : {
          version: 2,
          surface,
          operation: "put",
          key,
          sha256,
        };
  return JSON.stringify(value);
}

function serializeCleanupIntent(
  key: string,
  surface: StorageCleanupIntentSurface
): string {
  const value: StorageWriteIntentValueV2 = {
    version: 2,
    surface,
    operation: "delete",
    key,
    sha256: null,
  };
  return JSON.stringify(value);
}

function parseIntent(
  value: string,
  cursorSurface: StorageWriteIntentSurface
): ParsedStorageWriteIntent | null {
  try {
    const parsed = JSON.parse(value) as
      | Partial<StorageWriteIntentValueV1>
      | Partial<StorageWriteIntentValueV2>
      | null;
    if (!parsed || typeof parsed.key !== "string" || parsed.key.length === 0) {
      return null;
    }
    // Version 1 is deliberately still emitted. Its prefix supplies the
    // surface while keeping ordinary Document rows rollback-compatible.
    if (parsed.version === 1) {
      if (
        typeof parsed.sha256 !== "string" ||
        !/^[0-9a-f]{64}$/.test(parsed.sha256)
      ) {
        return null;
      }
      return {
        version: 1,
        surface: cursorSurface,
        operation: "put",
        key: parsed.key,
        sha256: parsed.sha256,
      };
    }
    if (
      parsed.version === 2 &&
      parsed.surface === cursorSurface &&
      (parsed.operation === "put" || parsed.operation === "delete") &&
      (
        (parsed.operation === "put" &&
          typeof parsed.sha256 === "string" &&
          /^[0-9a-f]{64}$/.test(parsed.sha256)) ||
        (parsed.operation === "delete" && parsed.sha256 === null)
      )
    ) {
      return {
        version: 2,
        surface: parsed.surface,
        operation: parsed.operation,
        key: parsed.key,
        sha256: parsed.sha256,
      };
    }
    return null;
  } catch {
    return null;
  }
}

async function upsertIntentInTx(
  tx: IntentTx,
  input: {
    orgId: string;
    cursorKey: string;
    key: string;
    value: string;
  }
): Promise<void> {
  await tx.agentCursor.upsert({
    where: { orgId_key: { orgId: input.orgId, key: input.cursorKey } },
    create: {
      orgId: input.orgId,
      key: input.cursorKey,
      value: input.value,
    },
    update: { value: input.value },
  });
}

/** Persist exact-key recovery state before the first external write byte. */
export async function createStorageWriteIntent(input: {
  orgId: string;
  key: string;
  sha256: string;
  surface?: StorageWriteIntentSurface;
}): Promise<void> {
  const surface = input.surface ?? "document";
  const cursorKey = storageWriteIntentCursorKey(input.key, surface);
  const value = serializePutIntent(input.key, input.sha256, surface);
  await withOrg(input.orgId, (tx) =>
    upsertIntentInTx(tx, {
      orgId: input.orgId,
      cursorKey,
      key: input.key,
      value,
    })
  );
}

/** Persist deletion retry state in the SAME transaction that replaces a
 * receipted pointer. Rollback leaves the old pointer and no cleanup intent;
 * commit leaves no pointer and a durable exact-key delete until R2 confirms. */
export async function createStorageCleanupIntentInTx(
  tx: IntentTx,
  input: {
    orgId: string;
    key: string;
    surface: StorageCleanupIntentSurface;
  }
): Promise<void> {
  await upsertIntentInTx(tx, {
    orgId: input.orgId,
    cursorKey: storageWriteIntentCursorKey(input.key, input.surface),
    key: input.key,
    value: serializeCleanupIntent(input.key, input.surface),
  });
}

/** Clear the intent inside the same tx that creates the Document receipt. */
export async function resolveStorageWriteIntentInTx(
  tx: IntentTx,
  orgId: string,
  objectKey: string,
  surface: StorageWriteIntentSurface = "document"
): Promise<void> {
  await tx.agentCursor.deleteMany({
    where: {
      orgId,
      key: storageWriteIntentCursorKey(objectKey, surface),
    },
  });
}

/**
 * Reconcile bounded stale intents for one tenant. Fifteen minutes is three
 * times the platform's 300-second maximum: the original request and any body
 * transmission are necessarily gone before a delete is attempted.
 */
export async function reconcileStorageWriteIntents(
  orgId: string,
  options: {
    now?: Date;
    limit?: number;
    deleteTimeoutMs?: number;
    deadlineAt?: number;
    clock?: () => number;
  } = {}
): Promise<StorageWriteIntentReconcileSummary> {
  const now = options.now ?? new Date();
  const clock = options.clock ?? Date.now;
  const limit = Math.max(0, Math.min(20, options.limit ?? 4));
  const cutoff = new Date(now.getTime() - STORAGE_WRITE_INTENT_STALE_MS);
  const summary: StorageWriteIntentReconcileSummary = {
    scanned: 0,
    cleaned: 0,
    receipted: 0,
    failed: 0,
    deadlineReached: false,
  };
  if (limit === 0) return summary;

  let rows: Array<{
    id: string;
    key: string;
    value: string;
    updatedAt: Date;
  }>;
  try {
    rows = await withOrg(
      orgId,
      (tx) =>
        tx.agentCursor.findMany({
          where: {
            orgId,
            OR: [
              { key: { startsWith: STORAGE_WRITE_INTENT_PREFIX } },
              { key: { startsWith: ROADSIDE_REPORT_WRITE_INTENT_PREFIX } },
              { key: { startsWith: CLAIM_REPAIR_INVOICE_WRITE_INTENT_PREFIX } },
              { key: { startsWith: ACCIDENT_POLICE_REPORT_WRITE_INTENT_PREFIX } },
              { key: { startsWith: FACTOR_NOA_STAMP_WRITE_INTENT_PREFIX } },
            ],
            updatedAt: { lt: cutoff },
          },
          select: { id: true, key: true, value: true, updatedAt: true },
          orderBy: { updatedAt: "asc" },
          take: limit,
        }),
      deadlineTransactionOptions(options.deadlineAt, clock)
    );
  } catch (error) {
    if (isStorageIntentDeadlineExceeded(error)) {
      summary.deadlineReached = true;
      return summary;
    }
    throw error;
  }
  // Charge every selected row to the caller's admission ceiling even when the
  // absolute deadline stops this tenant partway through the batch.
  summary.scanned = rows.length;

  for (const row of rows) {
    if (!rowCanStart(options.deadlineAt, clock)) {
      summary.deadlineReached = true;
      break;
    }
    const cursorSurface = storageWriteIntentSurfaceFromCursorKey(row.key);
    const intent = cursorSurface
      ? parseIntent(row.value, cursorSurface)
      : null;
    // d718ab14 wrote roadside v1 payloads under the generic Document prefix.
    // During a rolling deploy the new reader must infer that legacy surface
    // from the exact tenant-owned key, while retaining the original cursor
    // surface below for hash binding and compare-and-swap authority.
    const receiptSurface = intent && cursorSurface
      ? storageWriteIntentReceiptSurface(intent, cursorSurface, orgId)
      : null;
    const keyIsValid = Boolean(
      intent && receiptSurface &&
      isStorageWriteIntentKeyValid(intent.key, receiptSurface, orgId)
    );
    // The digest is part of the delete capability, not merely an index. A
    // corrupt/imported row must not be able to keep a valid cursor key while
    // swapping its JSON payload to name a different same-tenant object.
    const cursorKeyMatchesIntent = Boolean(
      intent && cursorSurface &&
      row.key === storageWriteIntentCursorKey(intent.key, cursorSurface)
    );
    if (!intent || !receiptSurface || !keyIsValid || !cursorKeyMatchesIntent) {
      summary.failed += 1;
      captureError(new Error("Malformed, unbound, or cross-tenant storage write intent"), {
        scope: "storage.intent.invalid",
        extra: { orgId, cursorKey: row.key },
      });
      // Preserve the malformed receipt for operator diagnosis, but move it out
      // of the active prefix so it cannot monopolize every bounded sweep and
      // starve valid cleanup work behind it.
      try {
        await withOrg(
          orgId,
          (tx) =>
            tx.agentCursor.updateMany({
              where: {
                id: row.id,
                orgId,
                key: row.key,
                value: row.value,
                updatedAt: row.updatedAt,
              },
              data: {
                key: `${STORAGE_WRITE_INTENT_QUARANTINE_PREFIX}${row.id}`,
              },
            }),
          deadlineTransactionOptions(options.deadlineAt, clock)
        );
      } catch (error) {
        if (isStorageIntentDeadlineExceeded(error)) {
          summary.deadlineReached = true;
          break;
        }
        throw error;
      }
      continue;
    }

    let receiptExists: { id: string } | null;
    try {
      receiptExists = await withOrg(
        orgId,
        (tx) =>
          receiptSurface === "document"
            ? tx.document.findFirst({
                where: { orgId, key: intent.key },
                select: { id: true },
              })
            : receiptSurface === "roadside-report"
              ? tx.roadsideInspection.findFirst({
                  where: { orgId, reportFileKey: intent.key },
                  select: { id: true },
                })
              : receiptSurface === "claim-repair-invoice"
                ? tx.claimDamageLink.findFirst({
                    where: { orgId, repairInvoiceFileKey: intent.key },
                    select: { id: true },
                  })
                : receiptSurface === "accident-police-report"
                  ? tx.complianceDocVersion.findFirst({
                      where: { orgId, fileKey: intent.key },
                      select: { id: true },
                    })
                  : tx.factor.findFirst({
                      where: { orgId, noaStampFileKey: intent.key },
                      select: { id: true },
                    }),
        deadlineTransactionOptions(options.deadlineAt, clock)
      );
    } catch (error) {
      if (isStorageIntentDeadlineExceeded(error)) {
        summary.deadlineReached = true;
        break;
      }
      throw error;
    }
    if (receiptExists) {
      try {
        await withOrg(
          orgId,
          (tx) =>
            tx.agentCursor.deleteMany({
              where: {
                id: row.id,
                orgId,
                key: row.key,
                value: row.value,
                updatedAt: row.updatedAt,
              },
            }),
          deadlineTransactionOptions(options.deadlineAt, clock)
        );
      } catch (error) {
        if (isStorageIntentDeadlineExceeded(error)) {
          summary.deadlineReached = true;
          break;
        }
        throw error;
      }
      summary.receipted += 1;
      continue;
    }

    try {
      await deleteDocument(
        intent.key,
        AbortSignal.timeout(
          deleteTimeoutBeforeDeadline(
            options.deleteTimeoutMs ?? STORAGE_WRITE_INTENT_DELETE_TIMEOUT_MS,
            options.deadlineAt,
            clock
          )
        )
      );
      await withOrg(
        orgId,
        (tx) =>
          tx.agentCursor.deleteMany({
            where: {
              id: row.id,
              orgId,
              key: row.key,
              value: row.value,
              updatedAt: row.updatedAt,
            },
          }),
        deadlineTransactionOptions(options.deadlineAt, clock)
      );
      summary.cleaned += 1;
    } catch (error) {
      summary.failed += 1;
      captureError(error, {
        scope: "storage.intent.cleanup_failed",
        extra: {
          orgId,
          sha256: intent.sha256,
          surface: receiptSurface,
          operation: intent.operation,
        },
      });
      if (isStorageIntentDeadlineExceeded(error)) {
        summary.deadlineReached = true;
        break;
      }
      try {
        // A provider-failed oldest row must not own every short external run.
        // Move only the exact selected generation to the tail; a concurrent
        // byte-identical refresh changes updatedAt and survives this CAS.
        await withOrg(
          orgId,
          (tx) =>
            tx.agentCursor.updateMany({
              where: {
                id: row.id,
                orgId,
                key: row.key,
                value: row.value,
                updatedAt: row.updatedAt,
              },
              data: { updatedAt: now },
            }),
          deadlineTransactionOptions(options.deadlineAt, clock)
        );
      } catch (deferError) {
        captureError(deferError, {
          scope: "storage.intent.retry_defer_failed",
          extra: { orgId, surface: receiptSurface },
        });
        if (isStorageIntentDeadlineExceeded(deferError)) {
          summary.deadlineReached = true;
        }
        // A row whose retry generation could not be advanced stays durable.
        // Stop this tenant so it cannot exceed the outer admission budget.
        break;
      }
    }
  }

  return summary;
}
