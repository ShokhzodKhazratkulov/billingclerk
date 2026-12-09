/**
 * Document-parse job worker. Drains Pending IngestionJob rows: re-fetches the
 * Telegram file, runs the shared ingest (parse → load), replies to the chat,
 * and marks the job Done. Transient failures increment attempts and stay
 * Pending until maxAttempts, then go Failed (with a user-facing message).
 *
 * Decouples the slow AI document parse from the webhook: the webhook enqueues + acks
 * instantly, so it never times out and a burst of uploads has backpressure.
 *
 * Triggered on a short cadence (~every minute) by cron-job.org, authenticated
 * with Authorization: Bearer CRON_JOB_KEY. No Vercel Cron is registered.
 */
import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/db";
import { downloadByFileId, ingestDocument, sendTelegramMessage } from "@/lib/telegram/ingest";
import { captureError } from "@/lib/observe";
import { monitorCron } from "@/lib/cron-monitor";
import { isCronJobRequestAuthorized } from "@/lib/cron-auth";
import { withOrg } from "@/lib/with-org";
import { isUniqueViolation } from "@/lib/prisma-errors";
import {
  runGmailCustomerUpdateSweep,
  type GmailCustomerUpdateSweepResult,
} from "@/lib/gmail/customer-update-scheduler";
import {
  runMobilePushReceiptSweep,
  type MobilePushReceiptSummary,
} from "@/lib/mobile/push-receipts";
import {
  processTelegramAlbumJobs,
} from "@/lib/telegram/process-album-job";
import { PermanentIngestionInputError } from "@/lib/telegram/ingestion-errors";
import { TelegramFileTooLargeError } from "@/lib/telegram/download-file";
import {
  BASE_BACKOFF_MS,
  ROUTE_WORK_DEADLINE_MS,
  backoffMs,
  ingestionUnitCapacity,
  ingestionUnitReservationMs,
  rotateOrganizationsForFairness,
} from "@/lib/telegram/process-jobs-budget";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Next 16 statically extracts segment config and rejects imported/computed
// values even when they resolve to the same number. Keep the literal here,
// synchronized with the 300-second limit in process-jobs-budget.ts.
export const maxDuration = 300;

// Album settle window. A Telegram photo album (a rate-con photographed as 2-4
// photos) arrives as N separate webhook updates within ~1-2s — but the worker
// must NOT parse a HALF-ARRIVED album (that would drop the not-yet-enqueued
// pages). So an album group becomes claimable only once its NEWEST member's
// createdAt is older than this window: one worker cadence (~60s). A full window
// past the last member landing means Telegram has finished delivering the album
// (its members arrive back-to-back, far inside 60s), so the group is complete.
// One cadence (not less) so a single slow-arriving member never splits a group.
const ALBUM_SETTLE_MS = 60_000;

// Upper bound on the pending rows we materialize per org per tick. We can only
// ever CLAIM BATCH work units, but grouping needs to see all members of an album
// together, so we can't just `take: BATCH` (that could split a group). This cap
// keeps the worker's memory/latency bounded even when an org accumulates a large
// Pending backlog (a burst of forwards, a stuck queue) — createdAt-asc order means
// we always scan the OLDEST rows first, so nothing starves permanently. Chosen
// well above any realistic single-tick album/single mix.
const MAX_PENDING_SCAN = 200;

/** The IngestionJob fields the worker reads. Kept structural (not the full Prisma
 *  row) so the claim query's `findMany` result satisfies it. */
interface JobRow {
  id: string;
  fileId: string;
  chatId: string;
  kind: string;
  mimeType: string | null;
  filename: string | null;
  orgId: string;
  attempts: number;
  maxAttempts: number;
  mediaGroupId: string | null;
  createdAt: Date;
}

/**
 * A unit of work the worker claims + settles ATOMICALLY: either ONE standalone
 * job (a PDF/single photo/legacy voice row/text) or a whole ALBUM group (N photo members of
 * one media_group_id → one Load). All of a unit's jobs share status/attempts/
 * retry: the group succeeds, dedups, or fails as a whole (idempotent re-claim via
 * the album contentHash). `jobs[0]` is the anchor (its chatId is the reply target;
 * they all share one chat). `isAlbum` picks the album ingest + reply text.
 */
interface WorkUnit {
  jobs: JobRow[];
  isAlbum: boolean;
  // STRAGGLER: this group's members arrived AFTER the album was already claimed +
  // ingested on a prior tick (a Telegram-delayed / retried member landing late).
  // Re-parsing them would mint a SECOND phantom Load with a different album hash
  // (a member-subset hash can never collide with the full-album hash, so @@unique
  // does NOT dedup it) — the exact N-photos→N-loads defect this feature exists to
  // kill. So a straggler is NOT ingested: it's marked Done (linked to the sibling's
  // loadId) with no new Load. `existingLoadId` is that already-created load.
  straggler?: boolean;
  existingLoadId?: string | null;
}

/** Process a single claimed standalone job. Throws on failure (caller retries). */
async function runJob(job: JobRow): Promise<{ loadId: string; needsReview: boolean }> {
  if (job.kind === "voice") {
    // Voice was never successfully supported, but historical Pending rows may
    // still exist. Settle them honestly without downloading or sending audio to
    // a model, and direct the sender to the supported text path.
    await sendTelegramMessage(
      job.chatId,
      "🎙️ Voice messages aren’t supported yet. Send the request as text and I’ll handle it."
    );
    return { loadId: "(voice unsupported)", needsReview: false };
  }

  // document | photo
  const { buffer, base64 } = await downloadByFileId(job.fileId);
  return ingestDocument(
    base64,
    buffer,
    job.mimeType ?? "application/octet-stream",
    job.filename ?? "document",
    "Telegram Upload (async)",
    job.orgId
  );
}

/** Run a work unit (album → runAlbum, otherwise the standalone job). */
function runUnit(unit: WorkUnit): Promise<{ loadId: string; needsReview: boolean }> {
  return unit.isAlbum ? processTelegramAlbumJobs(unit.jobs) : runJob(unit.jobs[0]);
}

export async function GET(request: NextRequest) {
  if (!isCronJobRequestAuthorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  return monitorCron("process-jobs", async () => {
    const ingestionDeadlineAt = Date.now() + ROUTE_WORK_DEADLINE_MS;
    let pushReceipts: MobilePushReceiptSummary = {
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
    try {
      pushReceipts = await runMobilePushReceiptSweep({
        deadlineAt: Date.now() + 15_000,
        maxOrgs: 100,
      });
    } catch (error) {
      pushReceipts.requestFailures = 1;
      captureError(error, { scope: "cron.process-jobs.mobile-push-receipts" });
    }

  // Incoming Gmail is push-driven. Recurring customer status emails are a
  // separate, explicitly scheduled outbound workflow, so give that outbox a
  // small bounded slice of this existing short-cadence worker. A scheduler
  // outage must not starve the unrelated Telegram ingestion queue.
  let gmailUpdates: GmailCustomerUpdateSweepResult["summary"] = {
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
  try {
    const sweep = await runGmailCustomerUpdateSweep({
      deadlineAt: Date.now() + 25_000,
      maxDeliveries: 10,
      maxOrgs: 50,
      concurrency: 3,
    });
    gmailUpdates = sweep.summary;
  } catch (error) {
    gmailUpdates.errors = 1;
    captureError(error, { scope: "cron.process-jobs.gmail-customer-updates" });
  }

  // IngestionJob is RLS-governed (P3), so we can't scan the queue globally under
  // the rls_app role (no GUC → 0 rows). Drain PER ORG: enumerate orgs from the
  // non-governed Organization table (outside any tenant scope), then for each org
  // claim + process its pending jobs inside that org's withOrg tx. runJob does
  // network I/O (file download), so it runs BETWEEN the claim tx and the status
  // tx — never inside one.
  const BATCH = 5;
  const orgs = rotateOrganizationsForFairness(
    await prisma.organization.findMany({
      select: { id: true },
      orderBy: { id: "asc" },
    }),
    Date.now()
  );

  let claimed = 0;
  let done = 0;
  let failed = 0;
  let retried = 0;
  let reaped = 0;
  let deferredByDeadline = 0;
  let ingestionDeadlineReached = false;

  // A job that was claimed (→ Processing) but whose result-write never landed —
  // e.g. a transient rls_app/connection failure between runJob and the status
  // update — would otherwise stay Processing forever (the claim guard only
  // re-takes Pending rows), never retried, never failed, never surfaced to the
  // user. Requeue any Processing row idle past this cutoff back to Pending so it
  // self-recovers on the next run. attempts is NOT reset: the wedged run already
  // consumed one, so a genuinely-bad job still exhausts maxAttempts and fails
  // cleanly instead of looping forever.
  const STALE_PROCESSING_MS = 10 * 60_000;

  orgLoop: for (const { id: orgId } of orgs) {
    if (ingestionUnitCapacity(Date.now(), ingestionDeadlineAt) === 0) {
      ingestionDeadlineReached = true;
      break;
    }
    // ONE `now` per org iteration, used for the claim gate, the reaper stamp, and
    // staleCutoff — so backoff math and the lte-now filter never disagree mid-loop.
    const now = new Date();
    const staleCutoff = new Date(now.getTime() - STALE_PROCESSING_MS);

    // Reap this org's wedged Processing jobs before claiming new Pending ones.
    // Stamp nextAttemptAt to a 60s floor (not null) so a job that repeatedly
    // wedges in Processing can't hot-loop at the 10-min reaper cadence.
    const reapedThisOrg = await withOrg(orgId, (tx) =>
      tx.ingestionJob.updateMany({
        where: { orgId, status: "Processing", updatedAt: { lt: staleCutoff } },
        data: { status: "Pending", nextAttemptAt: new Date(now.getTime() + BASE_BACKOFF_MS) },
      })
    );
    reaped += reapedThisOrg.count;

    // The album settle cutoff: an album group whose NEWEST member's createdAt is
    // still AFTER this instant is HALF-ARRIVED (Telegram may still be delivering
    // its pages) — hold off claiming it this tick. A group settles once its last
    // member is older than one worker cadence (see ALBUM_SETTLE_MS).
    const albumSettleCutoff = new Date(now.getTime() - ALBUM_SETTLE_MS);

    // Claim a batch of WORK UNITS for THIS org atomically inside its tx. A unit is
    // either one standalone job (today's path — album grouping does NOT touch it)
    // or a whole settled album group (all members of one media_group_id). The
    // status guard makes a second worker's concurrent claim a no-op. LOAD-BEARING:
    // the nextAttemptAt OR-gate is what makes backoff real — without it every
    // Pending row is claimed every tick and the backoff stamp does nothing.
    const claimedUnits = await withOrg(orgId, async (tx): Promise<WorkUnit[]> => {
      const pending = await tx.ingestionJob.findMany({
        where: {
          orgId,
          status: "Pending",
          OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }],
        },
        orderBy: { createdAt: "asc" },
        // BOUNDED (not `take: BATCH`): grouping must see all members of an album
        // together, so we scan a fixed cap of the OLDEST due rows rather than the
        // org's entire Pending backlog (an unbounded findMany is a memory/latency
        // regression on the cron path). We still only ever CLAIM BATCH units.
        take: MAX_PENDING_SCAN,
      });

      // Group the due-Pending rows: standalone jobs (mediaGroupId NULL) stay 1-per-
      // unit; album members collapse into one unit keyed by (chatId, mediaGroupId).
      // createdAt-asc order is preserved into each group → members are page-ordered.
      const singles: JobRow[] = [];
      const albumGroups = new Map<string, JobRow[]>();
      for (const job of pending) {
        if (job.mediaGroupId == null) {
          singles.push(job);
        } else {
          const key = `${job.chatId} ${job.mediaGroupId}`;
          const g = albumGroups.get(key);
          if (g) g.push(job);
          else albumGroups.set(key, [job]);
        }
      }

      // STRAGGLER DETECTION (F1/F4/F5): a group whose album was ALREADY claimed +
      // ingested on a prior tick (a member arrived late, past the settle window,
      // via a Telegram retry / network stall) must NOT be re-parsed into a second
      // Load. A member-subset album hash can never collide with the full album's
      // hash, so @@unique([orgId,contentHash]) would NOT dedup it and a phantom
      // second Load (doubled AR) would land. Find, per group key, any sibling job
      // in a non-Pending state (Processing/Done/Failed) proving the album was
      // already handled; one grouped query for all groups this tick.
      const priorLoadByKey = new Map<string, string | null>();
      if (albumGroups.size > 0) {
        const mgIds = [...new Set([...albumGroups.values()].map((m) => m[0].mediaGroupId as string))];
        const siblings = await tx.ingestionJob.findMany({
          // IngestionJob.status is NON-nullable (String @default("Pending")), so `{ not: "Pending" }`
          // cannot drop NULL rows (there are none) — it is exactly the set of already-handled
          // siblings (Processing/Done/Failed) we want to detect.
          // prisma-not-ok: status is non-nullable; excluding non-existent NULLs is intended.
          where: { orgId, mediaGroupId: { in: mgIds }, status: { not: "Pending" } },
          select: { chatId: true, mediaGroupId: true, loadId: true },
        });
        for (const s of siblings) {
          const key = `${s.chatId} ${s.mediaGroupId}`;
          if (!albumGroups.has(key)) continue;
          // Keep the first non-null loadId (a Done sibling's real load); once a key
          // is present at all, the group is a known straggler.
          if (priorLoadByKey.get(key) == null) priorLoadByKey.set(key, s.loadId ?? null);
        }
      }

      // Build candidate units in createdAt order so singles and album groups
      // INTERLEAVE into the shared BATCH budget (F3/F7): a steady stream of single
      // jobs must not starve settled albums out of every tick. sortAt = the unit's
      // oldest member's createdAt (page 1 for an album).
      type Candidate = { jobs: JobRow[]; isAlbum: boolean; straggler: boolean; existingLoadId: string | null; sortAt: number };
      const candidates: Candidate[] = [];
      for (const job of singles) {
        candidates.push({ jobs: [job], isAlbum: false, straggler: false, existingLoadId: null, sortAt: job.createdAt.getTime() });
      }
      for (const [key, members] of albumGroups) {
        const newest = members.reduce((max, j) => (j.createdAt > max ? j.createdAt : max), members[0].createdAt);
        const isStraggler = priorLoadByKey.has(key);
        // A settled straggler is always eligible (it is marked Done, not parsed, so
        // no settle wait is needed). A FRESH group must clear the settle window.
        if (!isStraggler && newest > albumSettleCutoff) continue; // half-arrived
        // F2: a group that resolved to a SINGLE Pending member and is NOT a known
        // straggler routes through the standalone photo path, so its dedup key is
        // the raw byte sha256 (compatible with the same photo re-forwarded plain),
        // not a one-element album hash that can never dedup against anything.
        const asAlbum = isStraggler || members.length > 1;
        candidates.push({
          jobs: members,
          isAlbum: asAlbum,
          straggler: isStraggler,
          existingLoadId: isStraggler ? priorLoadByKey.get(key) ?? null : null,
          sortAt: members[0].createdAt.getTime(),
        });
      }
      candidates.sort((a, b) => a.sortAt - b.sortAt);
      const units: WorkUnit[] = [];
      const availableWorkMs = Math.max(0, ingestionDeadlineAt - Date.now());
      let reservedWorkMs = 0;
      for (const cand of candidates) {
        if (units.length >= BATCH) break;
        const reservationMs = ingestionUnitReservationMs(
          cand.jobs.length,
          cand.isAlbum
        );
        if (reservedWorkMs + reservationMs > availableWorkMs) {
          ingestionDeadlineReached = true;
          continue;
        }
        // Claim ALL of the unit's members atomically (one row for a single, N for an
        // album). If any member is no longer Pending (a concurrent worker took it),
        // skip the whole unit this tick (that worker owns it). Each unit = one BATCH
        // slot, whether a lone job or a multi-page album.
        let claimedAll = true;
        for (const job of cand.jobs) {
          const claim = await tx.ingestionJob.updateMany({
            where: { id: job.id, status: "Pending" },
            data: { status: "Processing", attempts: { increment: 1 } },
          });
          if (claim.count === 0) {
            claimedAll = false;
            break;
          }
        }
        if (claimedAll) {
          units.push({ jobs: cand.jobs, isAlbum: cand.isAlbum, straggler: cand.straggler, existingLoadId: cand.existingLoadId });
          reservedWorkMs += reservationMs;
        }
      }
      return units;
    });
    claimed += claimedUnits.reduce((n, u) => n + u.jobs.length, 0);

    for (let unitIndex = 0; unitIndex < claimedUnits.length; unitIndex += 1) {
      const unit = claimedUnits[unitIndex];
      const unitReservationMs = ingestionUnitReservationMs(
        unit.jobs.length,
        unit.isAlbum
      );
      if (ingestionDeadlineAt - Date.now() < unitReservationMs) {
        const unstarted = claimedUnits.slice(unitIndex);
        const unstartedIds = unstarted.flatMap((pendingUnit) =>
          pendingUnit.jobs.map((job) => job.id)
        );
        // Capacity is reserved before a unit starts. If an earlier unit ran
        // longer than its reservation, release every not-yet-started claim now
        // and undo the claim attempt so the next tick can take it immediately.
        await withOrg(orgId, (tx) =>
          tx.ingestionJob.updateMany({
            where: { id: { in: unstartedIds }, status: "Processing" },
            data: { status: "Pending", attempts: { decrement: 1 } },
          })
        );
        claimed -= unstartedIds.length;
        deferredByDeadline += unstartedIds.length;
        ingestionDeadlineReached = true;
        break orgLoop;
      }
      // The reply target + failure-accounting anchor. All jobs in a unit share one
      // chat; jobs[0] is page 1 for an album.
      const anchor = unit.jobs[0];
      const jobIds = unit.jobs.map((j) => j.id);

      // STRAGGLER (F1/F4/F5): these members belong to an album that was already
      // ingested on a prior tick. Do NOT parse them (that mints a phantom second
      // Load with a subset hash that never dedups). Mark them Done, linked to the
      // sibling's existing load, and stay silent (the user already got the album
      // reply). No user-facing message: a straggler is invisible plumbing, and a
      // second "already in the Ledger" note on a normal album would confuse.
      if (unit.straggler) {
        await withOrg(orgId, (tx) =>
          tx.ingestionJob.updateMany({
            where: { id: { in: jobIds } },
            data: {
              status: "Done",
              loadId: unit.existingLoadId ?? undefined,
              processedAt: new Date(),
              lastError: "late album member (merged into existing load)",
            },
          })
        );
        done++;
        continue;
      }

      try {
        const { loadId, needsReview } = await runUnit(unit); // network + governed writes (own withOrg inside ingest)
        await withOrg(orgId, (tx) =>
          tx.ingestionJob.updateMany({
            where: { id: { in: jobIds } },
            data: { status: "Done", loadId, processedAt: new Date(), lastError: null },
          })
        );
        // Audit #6: a flagged extraction (validation fallback, or a $0 gross from
        // an absent rate) must not get the unqualified success reply — that's how
        // a $0 load read as a normal one. Tell the dispatcher to eyeball it. An
        // album reply names the page count → one load (mirrors the single reply).
        const pages = unit.jobs.length;
        // Album page count = the members that ARRIVED + settled. Telegram's
        // media_group_id carries no member count, so the worker can't know if a
        // page was dropped upstream (e.g. one member tripped the enqueue rate
        // limit and was never queued) — a later-arriving member IS reconciled (it
        // merges into this load as a straggler), but a truly-dropped one can't be
        // detected here (F8). So name the count and nudge the user to confirm the
        // page total matches what they sent, rather than implying completeness.
        const okReply = unit.isAlbum
          ? `✅ Parsed ${pages} page${pages === 1 ? "" : "s"} into ONE load and added to the Ledger! (Confirm all pages are here — reply if a page is missing.)`
          : "✅ Parsed and added to the Ledger!";
        const reviewReply = unit.isAlbum
          ? `⚠️ Added ${pages} pages as ONE load to the Ledger, but the extraction was UNCERTAIN (rate missing or unverified) — please review this load's numbers in the dashboard.`
          : "⚠️ Added to the Ledger, but the extraction was UNCERTAIN (rate missing or unverified) — please review this load's numbers in the dashboard.";
        await sendTelegramMessage(anchor.chatId, needsReview ? reviewReply : okReply);
        done++;
      } catch (error) {
        // Duplicate load (same rate-con / album sent twice) is NOT a parse failure —
        // the load already exists (album re-forward dedups via its contentHash).
        // Mark the whole unit Done (don't waste retries, don't alarm the user).
        const e = error as { code?: string; message?: string };
        if (isUniqueViolation(error)) {
          await withOrg(orgId, (tx) =>
            tx.ingestionJob.updateMany({
              where: { id: { in: jobIds } },
              data: { status: "Done", processedAt: new Date(), lastError: "duplicate (already in ledger)" },
            })
          );
          await sendTelegramMessage(anchor.chatId, "ℹ️ That load is already in the Ledger (duplicate) — skipped.");
          done++;
          continue;
        }
        // attempts was already incremented once at claim; READ it here, don't
        // increment again (a second increment would hit maxAttempts one retry early).
        // For an album every member incremented in lockstep, so the anchor's count
        // represents the whole group; give up when it hits maxAttempts.
        const attempts = anchor.attempts + 1;
        const permanentInputFailure =
          error instanceof PermanentIngestionInputError ||
          error instanceof TelegramFileTooLargeError;
        const giveUp = permanentInputFailure || attempts >= anchor.maxAttempts;
        captureError(e, {
          scope: "cron.process-jobs",
          extra: { jobId: anchor.id, jobIds, isAlbum: unit.isAlbum, attempts, giveUp, permanentInputFailure },
        });
        await withOrg(orgId, (tx) =>
          tx.ingestionJob.updateMany({
            where: { id: { in: jobIds } },
            data: {
              status: giveUp ? "Failed" : "Pending", // back to Pending = retried next run (whole group)
              lastError: e?.message?.slice(0, 500) ?? "unknown",
              // Retry → back off (won't be re-claimed until nextAttemptAt). Give up
              // → clear it (dead-lettered as Failed; status keeps it out of claims).
              nextAttemptAt: giveUp ? null : new Date(now.getTime() + backoffMs(attempts)),
              ...(giveUp ? { processedAt: new Date() } : {}),
            },
          })
        );
        if (giveUp) {
          await sendTelegramMessage(
            anchor.chatId,
            permanentInputFailure
              ? `❌ ${e?.message ?? "This upload exceeds the supported document limits."}`
              : "❌ Failed to parse after several tries. Ensure it's a clear Dispatch Sheet or Rate Con."
          );
          failed++;
        } else {
          retried++;
        }
      }
    }
  }

    const summary = {
      claimed,
      done,
      failed,
      retried,
      reaped,
      deferredByDeadline,
      ingestionDeadlineReached,
      gmailUpdatesAttempted: gmailUpdates.attempted,
      gmailUpdatesSent: gmailUpdates.sent,
      gmailUpdatesFailed: gmailUpdates.failed,
      gmailUpdatesUnknown: gmailUpdates.unknown,
      gmailUpdatesErrors: gmailUpdates.errors,
      gmailUpdatesDeadlineReached: gmailUpdates.deadlineReached,
      pushReceiptsRequested: pushReceipts.requested,
      pushReceiptsDelivered: pushReceipts.delivered,
      pushReceiptErrors: pushReceipts.errors,
      pushReceiptMissing: pushReceipts.missing,
      pushReceiptRequestFailures: pushReceipts.requestFailures,
      pushReceiptDeadlineReached: pushReceipts.deadlineReached,
    };
    return {
      result: NextResponse.json({
        ...summary,
        gmailCustomerUpdates: gmailUpdates,
        mobilePushReceipts: pushReceipts,
      }),
      failed:
        failed > 0 ||
        retried > 0 ||
        gmailUpdates.failed > 0 ||
        gmailUpdates.unknown > 0 ||
        gmailUpdates.errors > 0 ||
        pushReceipts.errors > 0 ||
        pushReceipts.missing > 0 ||
        pushReceipts.requestFailures > 0 ||
        pushReceipts.deadlineReached ||
        ingestionDeadlineReached,
      summary,
    };
  });
}
