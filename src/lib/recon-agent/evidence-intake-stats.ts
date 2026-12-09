/**
 * Reconciliation agent — R12 INTAKE STATS strip: last-N-days daily counts from
 * GmailReconIngestion (the per-message ledger behind the Gmail OAuth-push bridge,
 * `@/lib/gmail/recon-bridge.ts`). The retired mailbox poller never wrote this ledger.
 * writes no ledger row at all; it is a separate intake surface with its own cursor.
 *
 * EVERY day in the window is emitted, even a day with ZERO rows — a silently-missing day
 * is exactly the "poller went dark on a weekday" class this strip exists to make visible
 * (measured live 2026-08-18: 2026-08-11 has zero GmailReconIngestion rows for the org's
 * only populated tenant, sandwiched between 96 rows on 08-10 and 196 on 08-12 — the
 * pattern this panel is built to catch).
 *
 * ADVERSARIAL-REVIEW FIX (finding 9, LOW):
 *  (a) `status` defaults to "Processing" (a message still mid-flight, or one whose worker
 *      crashed before ever reaching a terminal status) — the first cut counted it toward
 *      `ingested` but gave it no bucket of its own, so it silently disappeared from
 *      collected+skipped+needsReview+failed. It now has its own `stuck` bucket so
 *      `ingested` always equals the sum of the five named buckets — a completeness
 *      invariant, not just a display nicety.
 *  (b) the fetch is now bounded (`INTAKE_STATS_FETCH_CAP`) with the same cap+captureError
 *      pattern evidence-queue.ts uses. The review asked for a Prisma `groupBy` instead;
 *      that isn't achievable here without raw SQL — Prisma's `groupBy` groups on stored
 *      COLUMNS, not a derived day-truncated expression, and this strip's whole point is a
 *      per-DAY breakdown (a `groupBy(status)` alone would collapse all 14 days into one
 *      row). Introducing a raw `date_trunc` query trades a bounded-but-safe read for new
 *      raw-SQL surface with its own semantics risk (C-1/C-20) for a LOW-severity finding —
 *      the bounded-fetch fix gives the same safety property (no unbounded read) without
 *      that risk. Stated here rather than silently substituted.
 *
 * SERVER-ONLY (C-8).
 */
import "server-only";
import { withOrg } from "@/lib/with-org";
import { captureError } from "@/lib/observe";
import { addDaysUTC, startOfDayUTC, toDayStringUTC } from "@/lib/date-utils";

export interface IntakeDayStats {
  day: string; // "YYYY-MM-DD" (UTC)
  /** Every row created that day, any status — always equals collected+skipped+
   *  needsReview+failed+stuck (a completeness invariant; see module header). */
  ingested: number;
  /** status = "Processed" — the message reached a terminal, non-noise outcome. */
  collected: number;
  /** status = "Skipped" — the relevance gate classified it as noise. */
  skipped: number;
  /** status = "Review" — the ledger's own terminal for a message that could not be
   *  automatically inspected after repeated attempts (recon-bridge.ts
   *  surfaceExhaustedMessage), distinct from (but the same SPIRIT as) a
   *  `recon_needs_review` card. */
  needsReview: number;
  /** status = "Failed" — a claimed attempt errored (may still retry). */
  failed: number;
  /** status = "Processing" (or any other non-terminal/unrecognized value) as of this
   *  read — the message never reached ANY terminal status. A row from days ago still
   *  here is a real stuck-in-flight signal (a crashed worker, a lost claim); one from
   *  today may simply be legitimately in progress. Fail-safe bucket: unknown statuses
   *  land here too, never silently dropped. */
  stuck: number;
}

export const INTAKE_STATS_DEFAULT_DAYS = 14;

/** Generous vs. measured live volume (~1,300 rows/day peak) over a 14-day window — see
 *  evidence-queue.ts's UNIFIED_FETCH_CAP for the same reasoning. A hit fires
 *  captureError; the strip still renders (a partial window), never throws. */
const INTAKE_STATS_FETCH_CAP = 50_000;

const TERMINAL_BUCKET: Record<string, keyof Pick<IntakeDayStats, "collected" | "skipped" | "needsReview" | "failed">> = {
  Processed: "collected",
  Skipped: "skipped",
  Review: "needsReview",
  Failed: "failed",
};

/**
 * Pure bucketing: given the window start and a flat list of (createdAt, status) rows,
 * build exactly `days` IntakeDayStats entries (oldest first), every day present even at
 * zero. Exported (and separated from the DB fetch) so the "every day always appears, a
 * boundary row lands in the right bucket, ingested always foots" behavior is
 * unit-testable without a live DB — see evidence-intake-stats.test.ts.
 */
export function bucketIntakeRows(
  windowStart: Date,
  days: number,
  rows: { createdAt: Date; status: string }[]
): IntakeDayStats[] {
  const byDay = new Map<string, IntakeDayStats>();
  for (let i = 0; i < days; i++) {
    const day = toDayStringUTC(addDaysUTC(windowStart, i));
    byDay.set(day, { day, ingested: 0, collected: 0, skipped: 0, needsReview: 0, failed: 0, stuck: 0 });
  }
  for (const row of rows) {
    const day = toDayStringUTC(row.createdAt);
    const bucket = byDay.get(day);
    if (!bucket) continue; // outside the window (a createdAt right at the boundary edge)
    bucket.ingested += 1;
    const terminalKey = TERMINAL_BUCKET[row.status];
    if (terminalKey) bucket[terminalKey] += 1;
    else bucket.stuck += 1; // "Processing" or any unrecognized value — never silently dropped
  }
  return [...byDay.values()];
}

/** Last `days` UTC calendar days (inclusive of today), grouped GmailReconIngestion
 *  counts by day and status. Always returns exactly `days` entries, oldest first. */
export async function getIntakeStats(
  orgId: string,
  days: number = INTAKE_STATS_DEFAULT_DAYS
): Promise<IntakeDayStats[]> {
  const today = startOfDayUTC(new Date());
  const windowStart = addDaysUTC(today, -(days - 1));

  return withOrg(orgId, async (tx) => {
    const rows = await tx.gmailReconIngestion.findMany({
      where: { orgId, createdAt: { gte: windowStart } },
      select: { createdAt: true, status: true },
      take: INTAKE_STATS_FETCH_CAP,
    });
    if (rows.length >= INTAKE_STATS_FETCH_CAP) {
      captureError(new Error("evidence-intake-stats: fetch hit INTAKE_STATS_FETCH_CAP"), {
        scope: "recon-agent.evidence-intake-stats.cap",
        extra: { orgId, cap: INTAKE_STATS_FETCH_CAP, days },
      });
    }
    return bucketIntakeRows(windowStart, days, rows);
  });
}
