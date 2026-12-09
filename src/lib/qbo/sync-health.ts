/**
 * QBO push retry backoff + dead-letter (P2-4, financial-architecture-audit §P2,
 * Phase B / Stage 2). SERVER-ONLY (imports withOrg → db/pg): never import from a
 * "use client" component (defect class C-8 — the bundle-boundary break).
 *
 * Today the QBO push "retry" is an EMERGENT property of the daily cron's
 * unfiltered selection: a failed row (qboDocId/qboBillId still null) is re-selected
 * and re-attempted every single run, forever. This module bounds that:
 *
 *  - Every push failure increments a per-row consecutive-failure counter
 *    (Financials.qboAttempts / Settlement.qboAttempts) and stamps a backoff
 *    timestamp (qboNextAttemptAt) the cron honours.
 *  - After QBO_MAX_ATTEMPTS consecutive failures the row is DEAD-LETTERED: the
 *    cron's positive `qboAttempts < MAX` predicate excludes it, so it stops
 *    auto-retrying and waits for a HUMAN to hit the manual retry endpoint (which
 *    resets the counter). Dead-lettered + error rows are surfaced in Settings →
 *    QBO sync health.
 *
 * A successful push resets the pair to (0, null) — that reset lives in the push
 * modules' success writes (invoice-sync / bill-sync), NOT here, so there is no
 * separate recordPushSuccess helper.
 */
import { withOrg } from "@/lib/with-org";
import { captureError } from "@/lib/observe";
import { logAction, type systemActor } from "@/lib/audit";
import type { OrgSession } from "@/lib/require-auth";

/**
 * Consecutive-failure ceiling. On the 5th failed push a row is dead-lettered:
 * excluded from the cron's auto-selection and retried only via the manual retry
 * endpoint (which resets qboAttempts to 0). Shared by the push modules, the cron
 * selection, and getSyncHealth's deadLettered flag so the threshold lives in ONE
 * place.
 */
export const QBO_MAX_ATTEMPTS = 5;

const ONE_DAY_MS = 24 * 60 * 60 * 1000;
const MAX_BACKOFF_MS = 7 * ONE_DAY_MS; // 7-day ceiling

/**
 * Backoff delay (ms) before a failed push may be auto-retried, as a function of
 * the NEW consecutive-attempt count.
 *
 * Schedule: `min(7 days, 1 day × 2^(attempts-1))` → attempts 1→+1d, 2→+2d,
 * 3→+4d, 4→+7d (capped), 5+→+7d. DAY-GRANULARITY is deliberate: the QBO sync cron
 * runs DAILY (one runner, Vercel Hobby's daily cadence), so a sub-day backoff
 * would be meaningless (the row can't be re-attempted before the next daily tick
 * anyway) and NO jitter is needed — there is exactly one runner, so there is no
 * thundering herd to spread (contrast process-jobs' backoffMs, which jitters
 * because many jobs retry on a ~1-min cadence).
 *
 * Pure + deterministic (unit-tested). `attempts` is clamped to ≥1 so a 0/negative
 * caller can't produce a shorter-than-first-attempt (or negative) delay — the
 * floor is always the attempts-1 value (+1 day).
 */
export function qboBackoffMs(attempts: number): number {
  const n = Math.max(1, Math.floor(attempts));
  const exp = ONE_DAY_MS * 2 ** (n - 1);
  return Math.min(MAX_BACKOFF_MS, exp);
}

type SyncEntity = "invoice" | "bill";

/**
 * Record a push FAILURE: increment the row's consecutive-attempt counter and
 * stamp qboNextAttemptAt = now + qboBackoffMs(newAttempts). One short withOrg tx
 * (no network). Returns the new attempts count (so a caller could log it), or the
 * OLD-value-unknown fallback 0 on a bookkeeping failure.
 *
 * FAIL-OPEN by contract: the push modules call this from INSIDE their existing
 * catch, AFTER they've already captured the real push error and written
 * qboStatus:"Error". A failure to update the counter here must NOT throw — it
 * would mask the original push error and could turn a handled failure into an
 * unhandled rejection in the cron loop. So everything is wrapped; on error we
 * captureError and return 0.
 *
 * Uses `{ increment: 1 }` for the counter (atomic at the DB) and reads the row's
 * post-increment attempts back to compute the backoff stamp in the SAME tx, so
 * the stamp always matches the counter it was derived from.
 */
export async function recordPushFailure(
  orgId: string,
  entity: SyncEntity,
  id: string
): Promise<number> {
  try {
    return await withOrg(orgId, async (tx) => {
      if (entity === "invoice") {
        const updated = await tx.financials.update({
          where: { id },
          data: { qboAttempts: { increment: 1 } },
          select: { qboAttempts: true },
        });
        const attempts = updated.qboAttempts;
        await tx.financials.update({
          where: { id },
          data: { qboNextAttemptAt: new Date(Date.now() + qboBackoffMs(attempts)) },
        });
        return attempts;
      }
      const updated = await tx.settlement.update({
        where: { id },
        data: { qboAttempts: { increment: 1 } },
        select: { qboAttempts: true },
      });
      const attempts = updated.qboAttempts;
      await tx.settlement.update({
        where: { id },
        data: { qboNextAttemptAt: new Date(Date.now() + qboBackoffMs(attempts)) },
      });
      return attempts;
    });
  } catch (e) {
    // Bookkeeping is best-effort — never let it mask the push error the caller
    // already captured. Log + swallow (return 0 = "unknown").
    captureError(e, { scope: "qbo.recordPushFailure", extra: { orgId, entity, id } });
    return 0;
  }
}

/** One error/dead-letter row in the QBO sync-health view (invoice or bill). */
export interface SyncHealthInvoiceRow {
  id: string;
  loadId: string;
  loadNumber: string | null;
  customerName: string;
  qboLastError: string | null;
  qboAttempts: number;
  qboNextAttemptAt: Date | null;
  qboSyncedAt: Date | null;
  deadLettered: boolean;
}
export interface SyncHealthBillRow {
  id: string;
  statementNumber: number | null;
  payrollId: string | null;
  driverName: string;
  qboLastError: string | null;
  qboAttempts: number;
  qboNextAttemptAt: Date | null;
  qboSyncedAt: Date | null;
  deadLettered: boolean;
}
export interface SyncHealth {
  invoices: SyncHealthInvoiceRow[];
  bills: SyncHealthBillRow[];
  counts: { invoiceErrors: number; billErrors: number; deadLettered: number };
}

// Cap each list at 100 rows. The sync-health view is a triage surface, not an
// export — a healthy org has ~0 error rows; a pathological backlog is bounded here
// so the endpoint can't return an unbounded payload. Ordered most-recently-active
// first: bills by updatedAt (Settlement has it), invoices by qboNextAttemptAt
// (Financials has NO created/updatedAt column — the backoff stamp, rewritten on
// every failed attempt, is the best recency proxy; a just-reset row's null sorts
// last).
const SYNC_HEALTH_TAKE = 100;

/**
 * Read the current QBO push-error / dead-letter state for an org.
 *
 * Selection is `qboStatus: "Error"` — a POSITIVE equality on the annotation
 * column. This is the ONE read purpose qboStatus exists for; it is C-1-safe (no
 * `{not:}`, so no NULL-drop footgun) and intentional: an Error row is one whose
 * last push failed, whether or not it is yet dead-lettered. Each row carries
 * `deadLettered = qboAttempts >= QBO_MAX_ATTEMPTS` so the UI can split
 * "still auto-retrying" from "needs a manual retry".
 */
export async function getSyncHealth(orgId: string): Promise<SyncHealth> {
  const [invoiceRows, billRows] = await withOrg(orgId, async (tx) => {
    const invoices = await tx.financials.findMany({
      where: { orgId, qboStatus: "Error" },
      select: {
        id: true,
        loadId: true,
        qboLastError: true,
        qboAttempts: true,
        qboNextAttemptAt: true,
        qboSyncedAt: true,
        load: { select: { loadNumber: true, customerName: true } },
      },
      orderBy: { qboNextAttemptAt: { sort: "desc", nulls: "last" } },
      take: SYNC_HEALTH_TAKE,
    });
    const bills = await tx.settlement.findMany({
      where: { orgId, qboStatus: "Error" },
      select: {
        id: true,
        statementNumber: true,
        payrollId: true,
        qboLastError: true,
        qboAttempts: true,
        qboNextAttemptAt: true,
        qboSyncedAt: true,
        driver: { select: { name: true } },
      },
      orderBy: { updatedAt: "desc" },
      take: SYNC_HEALTH_TAKE,
    });
    return [invoices, bills] as const;
  });

  const invoices: SyncHealthInvoiceRow[] = invoiceRows.map((r) => ({
    id: r.id,
    loadId: r.loadId,
    loadNumber: r.load?.loadNumber ?? null,
    customerName: r.load?.customerName ?? "",
    qboLastError: r.qboLastError,
    qboAttempts: r.qboAttempts,
    qboNextAttemptAt: r.qboNextAttemptAt,
    qboSyncedAt: r.qboSyncedAt,
    deadLettered: r.qboAttempts >= QBO_MAX_ATTEMPTS,
  }));
  const bills: SyncHealthBillRow[] = billRows.map((r) => ({
    id: r.id,
    statementNumber: r.statementNumber,
    payrollId: r.payrollId,
    driverName: r.driver?.name ?? "",
    qboLastError: r.qboLastError,
    qboAttempts: r.qboAttempts,
    qboNextAttemptAt: r.qboNextAttemptAt,
    qboSyncedAt: r.qboSyncedAt,
    deadLettered: r.qboAttempts >= QBO_MAX_ATTEMPTS,
  }));

  const deadLettered =
    invoices.filter((r) => r.deadLettered).length +
    bills.filter((r) => r.deadLettered).length;

  return {
    invoices,
    bills,
    counts: { invoiceErrors: invoices.length, billErrors: bills.length, deadLettered },
  };
}

/**
 * Manually requeue a dead-lettered (or any error) push: reset the retry budget so
 * the next cron run re-attempts it. Resets ONLY qboAttempts→0 + qboNextAttemptAt→
 * null. Deliberately leaves qboStatus / qboLastError UNTOUCHED: the row must stay
 * VISIBLE in the sync-health (Error) view until it actually succeeds — the next
 * successful push is what clears qboStatus + qboLastError (invoice-sync /
 * bill-sync success writes). Clearing them here would hide a row that hasn't
 * recovered yet.
 *
 * Optionally audits inside the same tx (pass actor for the route's HUMAN retry).
 * Org-scoped by withOrg; the where also pins orgId so it can't cross tenants.
 * Returns true iff a row was found + reset (a caller maps false → 404).
 */
export async function retryPush(
  orgId: string,
  entity: SyncEntity,
  id: string,
  actor?: OrgSession | ReturnType<typeof systemActor>,
  route?: string
): Promise<boolean> {
  return withOrg(orgId, async (tx) => {
    // updateMany (not update) so a wrong-org / missing id matches 0 rows and
    // returns false instead of throwing P2025 — mirrors jobs/retry's idempotent
    // scoped requeue.
    const result =
      entity === "invoice"
        ? await tx.financials.updateMany({
            where: { id, orgId },
            data: { qboAttempts: 0, qboNextAttemptAt: null },
          })
        : await tx.settlement.updateMany({
            where: { id, orgId },
            data: { qboAttempts: 0, qboNextAttemptAt: null },
          });
    const found = result.count > 0;
    if (found && actor) {
      await logAction(
        actor,
        {
          action: "qbo.retry",
          entityType: entity === "invoice" ? "Financials" : "Settlement",
          entityId: id,
          changes: { after: { entity, id } },
          route,
        },
        tx
      );
    }
    return found;
  });
}

// OrgConfig keys for the documented manual ref-cache recovery below. These mirror
// the constants in invoice-sync (qbo_item_ref), bill-sync (qbo_bill_account_ref),
// and class-sync (qbo_truck_class_refs) — kept in lockstep so resetQboRefs clears
// exactly the caches those modules populate.
const QBO_REF_KEYS = ["qbo_item_ref", "qbo_bill_account_ref", "qbo_truck_class_refs"] as const;

/**
 * Clear the org's cached QBO ref pointers (ItemRef, Bill expense AccountRef, truck
 * Class refs). These caches have NO auto-invalidation by design (see
 * resolveItemRef / resolveBillAccountRef): if the org deletes/renames the
 * referenced QBO object, every push fails VISIBLY until the cache is cleared, at
 * which point the next push re-resolves a fresh ref. This is the documented manual
 * recovery the audit called for ("ItemRef cache has no clear path"). One
 * deleteMany over the three keys; returns the number of rows deleted.
 *
 * Optionally audits inside the same tx (pass actor for the route's HUMAN reset) so
 * the delete + its `qbo.refs_reset` evidence (carrying the deleted count) commit
 * together — logAction needs the withOrg tx's RLS GUC.
 */
export async function resetQboRefs(
  orgId: string,
  actor?: OrgSession | ReturnType<typeof systemActor>,
  route?: string
): Promise<number> {
  return withOrg(orgId, async (tx) => {
    const result = await tx.orgConfig.deleteMany({
      where: { orgId, key: { in: [...QBO_REF_KEYS] } },
    });
    if (actor) {
      await logAction(
        actor,
        {
          action: "qbo.refs_reset",
          entityType: "OrgConfig",
          changes: { after: { cleared: result.count, keys: [...QBO_REF_KEYS] } },
          route,
        },
        tx
      );
    }
    return result.count;
  });
}
