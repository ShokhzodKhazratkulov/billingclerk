/**
 * Data-retention purge (SOC2 data-lifecycle). Operator AuditLog is deliberately
 * permanent; only processed ingestion jobs/idempotency noise are aged out. The
 * purge itself is audited. Runs daily.
 *
 * R10 — IT NOW ALSO REAPS GRAPH CHECKPOINTS, which two modules already named
 * this route as the owner of (`PrismaCheckpointSaver.deleteThread` throws and
 * refers here; `graphs/drain.ts` repeats the referral) while it had no such code
 * at all. The windows, and why whole threads rather than rows, live in
 * `src/lib/graph/graphs/retention.ts` — this route stays thin per house rule.
 *
 * Auth: Authorization: Bearer CRON_JOB_KEY. cron-job.org is the sole scheduler.
 */
// EXPLICIT, because this route now imports `src/lib/graph` (which pulls
// `withOrg → db → pg`): an App Router route handler is server-side by
// construction, and this marker makes that a machine-checkable fact rather than
// a framework convention the C-8 guard has to assume — see
// `src/lib/graph/quarantine.test.ts`.
import "server-only";
import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/db";
import { captureError } from "@/lib/observe";
import { monitorCron } from "@/lib/cron-monitor";
import { isCronJobRequestAuthorized } from "@/lib/cron-auth";
import { withOrg } from "@/lib/with-org";
import { logAction, systemActor } from "@/lib/audit";
import {
  reconcileStorageWriteIntents,
  type StorageWriteIntentReconcileSummary,
} from "@/lib/storage-write-intent";
import { reapGraphCheckpoints } from "@/lib/graph/graphs/retention";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

// Retention windows (days). AuditLog has NO age purge: it is the permanent
// operator history requested by operations. Finished ingestion jobs are
// operational noise, purge after 30d. ProcessedUpdate rows
// (inline-update idempotency claims) only matter for Telegram's re-delivery
// window (minutes) — 7d is generous headroom before they're noise.
const JOB_RETENTION_DAYS = 30;
const PROCESSED_UPDATE_RETENTION_DAYS = 7;
// At most ten stale intents per daily run. A durable global org cursor advances
// after every tenant inspected, so a persistently failing early tenant cannot
// starve later tenants under this bounded external-work budget.
const STORAGE_INTENT_CLEANUP_CAP = 10;
const STORAGE_INTENT_SWEEP_CURSOR_KEY =
  "cron:document-upload-intents:org-cursor";

function rotateAfterCursor(
  orgs: readonly { id: string }[],
  cursorOrgId: string | null
): { id: string }[] {
  if (!cursorOrgId || orgs.length < 2) return [...orgs];
  const index = orgs.findIndex((org) => org.id === cursorOrgId);
  if (index < 0) return [...orgs];
  return [...orgs.slice(index + 1), ...orgs.slice(0, index + 1)];
}

export async function GET(request: NextRequest) {
  if (!isCronJobRequestAuthorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  return monitorCron("retention", async () => {
    const now = Date.now();
    const jobCutoff = new Date(now - JOB_RETENTION_DAYS * 86_400_000);

    try {
    // Purge per-org, not in one global sweep. Tenant segregation: each org's
    // retention is computed + reported separately (and a later per-org window
    // policy plugs in here), so one tenant's data lifecycle is never silently
    // bundled with another's. Totals are summed for the response.
    //
    // Organization is NOT RLS-governed (bootstrap table), so the enumeration runs
    // outside any tenant scope. AuditLog + IngestionJob ARE governed, so each
    // org's deletes run inside that org's withOrg tx (the GUC backstops the
    // already-present orgId WHERE filter).
    const orgs = await prisma.organization.findMany({
      select: { id: true },
      orderBy: { id: "asc" },
    });
    const storageCursor = await prisma.appConfig.findUnique({
      where: { key: STORAGE_INTENT_SWEEP_CURSOR_KEY },
      select: { value: true },
    });
    const orderedOrgs = rotateAfterCursor(
      orgs,
      storageCursor?.value ?? null
    );
    let totalAudits = 0;
    let totalJobs = 0;
    const updateCutoff = new Date(now - PROCESSED_UPDATE_RETENTION_DAYS * 86_400_000);
    let totalUpdates = 0;
    let storageIntentBudget = STORAGE_INTENT_CLEANUP_CAP;
    let totalCheckpoints = 0;
    const totalStorageIntents: StorageWriteIntentReconcileSummary = {
      scanned: 0,
      cleaned: 0,
      receipted: 0,
      failed: 0,
      deadlineReached: false,
    };
    const perOrg: Array<{
      orgId: string;
      purgedAuditLogs: number;
      purgedJobs: number;
      purgedUpdates: number;
      purgedCheckpoints: number;
      storageIntents: StorageWriteIntentReconcileSummary;
    }> = [];
    for (const { id: orgId } of orderedOrgs) {
      // BEFORE the audited deletes, and OUTSIDE their transaction: the reaper
      // opens its own per-thread `withOrg` transactions (whole threads at a
      // time, keyset-batched, budget-bounded), so it must not run inside one.
      // Its count is folded into the same per-org receipt below.
      const checkpoints = await reapGraphCheckpoints(orgId, new Date(now));

      const { auditCount, jobCount, updateCount } = await withOrg(orgId, async (tx) => {
        const jobs = await tx.ingestionJob.deleteMany({
          where: { orgId, status: { in: ["Done", "Failed"] }, createdAt: { lt: jobCutoff } },
        });
        const updates = await tx.processedUpdate.deleteMany({ where: { orgId, createdAt: { lt: updateCutoff } } });
        // P1 audit-trail: make the header's "logs the purge itself" claim TRUE.
        // ONE row per org per run (not per deleted row), with per-table counts,
        // written INSIDE this org's withOrg tx (AuditLog is RLS-governed; the GUC
        // is set here). Logged AFTER the deletes, timestamped now() — so this
        // fresh row is never itself caught by the older-than-cutoff sweep above.
        // fail-open: a failed audit write never aborts the purge.
        await logAction(
          systemActor(orgId, "cron"),
          {
            action: "retention.purge",
            entityType: "Organization",
            entityId: orgId,
            changes: {
              after: {
                purgedAuditLogs: 0,
                purgedJobs: jobs.count,
                purgedUpdates: updates.count,
                purgedCheckpoints: checkpoints.checkpointsDeleted,
                purgedCheckpointWrites: checkpoints.writesDeleted,
                reapedThreads: checkpoints.threadsReaped,
                // A reap that ran out of budget is REPORTED, never silent: an
                // unbounded table that "was purged" every night is exactly the
                // shape this finding took the first time.
                checkpointReapTruncated: checkpoints.truncated,
              },
            },
            route: "GET /api/cron/retention",
          },
          tx
        );
        return { auditCount: 0, jobCount: jobs.count, updateCount: updates.count };
      });
      totalAudits += auditCount;
      totalJobs += jobCount;
      totalUpdates += updateCount;
      let storageIntents: StorageWriteIntentReconcileSummary = {
        scanned: 0,
        cleaned: 0,
        receipted: 0,
        failed: 0,
        deadlineReached: false,
      };
      if (storageIntentBudget > 0) {
        try {
          storageIntents = await reconcileStorageWriteIntents(orgId, {
            now: new Date(now),
            limit: Math.min(2, storageIntentBudget),
          });
          storageIntentBudget -= storageIntents.scanned;
        } catch (error) {
          storageIntents.failed = 1;
          captureError(error, {
            scope: "cron.retention.storage-intents",
            extra: { orgId },
          });
        }
        // Advance even when this tenant's cleanup failed. Its durable intent
        // remains for the next rotation, while the cursor guarantees that one
        // poison tenant cannot monopolize every daily run.
        await prisma.appConfig.upsert({
          where: { key: STORAGE_INTENT_SWEEP_CURSOR_KEY },
          create: {
            key: STORAGE_INTENT_SWEEP_CURSOR_KEY,
            value: orgId,
            isSecret: true,
          },
          update: { value: orgId, isSecret: true },
        });
      }
      totalStorageIntents.scanned += storageIntents.scanned;
      totalStorageIntents.cleaned += storageIntents.cleaned;
      totalStorageIntents.receipted += storageIntents.receipted;
      totalStorageIntents.failed += storageIntents.failed;
      totalStorageIntents.deadlineReached ||=
        storageIntents.deadlineReached;
      totalCheckpoints += checkpoints.checkpointsDeleted;
      perOrg.push({
        orgId,
        purgedAuditLogs: auditCount,
        purgedJobs: jobCount,
        purgedUpdates: updateCount,
        purgedCheckpoints: checkpoints.checkpointsDeleted,
        storageIntents,
      });
    }
      return {
        result: NextResponse.json({
          orgs: perOrg.length,
          purgedAuditLogs: totalAudits,
          purgedJobs: totalJobs,
          purgedUpdates: totalUpdates,
          storageIntents: totalStorageIntents,
          purgedCheckpoints: totalCheckpoints,
          perOrg,
        }),
        summary: {
          orgs: perOrg.length,
          purgedAuditLogs: totalAudits,
          purgedJobs: totalJobs,
          purgedUpdates: totalUpdates,
          storageIntentsScanned: totalStorageIntents.scanned,
          storageIntentsCleaned: totalStorageIntents.cleaned,
          storageIntentsReceipted: totalStorageIntents.receipted,
          storageIntentsFailed: totalStorageIntents.failed,
          purgedCheckpoints: totalCheckpoints,
        },
      };
    } catch (e) {
      captureError(e, { scope: "cron.retention" });
      return {
        result: NextResponse.json(
          { error: "retention purge failed" },
          { status: 500 }
        ),
        summary: { failed: true },
      };
    }
  });
}
