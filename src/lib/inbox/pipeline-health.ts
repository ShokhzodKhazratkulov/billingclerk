/**
 * THE READ-PATH DEAD-MAN — "is the thing that fills this queue still alive?"
 *
 * SERVER-ONLY (C-8). The verdict type it returns lives in `./list-types.ts`
 * (zero server imports) so the banner component can be typed without pulling
 * `pg` into the bundle.
 *
 * ------------------------------------------------------------------------
 * WHY THIS EXISTS ON THE READ PATH, BEFORE ANY WRITER DOES
 * ------------------------------------------------------------------------
 * The 2026-08-11 intake outage was invisible because "nothing arrived" wrote
 * nothing — the queue rendered a small number of cards and a confident total,
 * and both were lies. A dead-man that lives in the WATCHER is no use then: if the
 * watcher is what died, it cannot report its own death. So the check runs HERE,
 * in the surface the owner is looking at, and it needs no writer to exist —
 * which is exactly the state of the tree today (`InboxSignal` ships in R2 with
 * no producer; the producer arrives in a sibling PR). With no observation
 * windows at all the verdict is `unknown` and the banner BLOCKS, because "we
 * have never measured whether intake works" is not a reassuring answer.
 *
 * ------------------------------------------------------------------------
 * DEVIATION, STATED RATHER THAN HIDDEN: THERE IS NO `closedAt` COLUMN
 * ------------------------------------------------------------------------
 * `InboxSignal` (prisma/schema.prisma, migration 20260818230000_inbox_spine)
 * carries `bucketStart`, `observedCount`, `zeroYieldCount`, `scannedCandidates`,
 * `createdAt`, `updatedAt` — and no `closedAt`. A bucket is therefore treated as
 * CLOSED when its hour-long window has ELAPSED (`bucketStart + 1h <= now`),
 * which is the same fact a `closedAt` column would have recorded, derived
 * instead of stored. The alternative — reading the newest bucket of ANY kind —
 * would call the CURRENT, still-filling hour a completed observation and report
 * a healthy pipeline from a window nothing has finished writing to.
 *
 * Adding `closedAt` would be a schema change to a table frozen in R2 with no
 * writer yet; when the signal writer lands it may add one, and this module's
 * predicate is the single place that would change.
 */
import "server-only";

import { withOrg } from "@/lib/with-org";
import {
  readClosureVerifierMode,
  INBOX_CLOSURE_VERIFY_STREAM_KEY,
  INBOX_CLOSURE_VERIFY_NIGHTLY_STREAM_KEY,
} from "./closure-verifier-mode";
import type { PipelineHealth } from "./list-types";

/** `InboxSignal.bucketStart` is hour-truncated UTC (schema comment). */
export const SIGNAL_BUCKET_MS = 60 * 60 * 1000;

/**
 * The lag ceiling, in hours. 26 and not 24 on purpose: every producer in
 * `vercel.json` is a DAILY cron, so two consecutive healthy runs are ~24h apart
 * and a 24h ceiling would alarm on ordinary scheduling jitter every single day.
 * An alarm that cries wolf daily is an alarm nobody reads — which is how the
 * outage stayed invisible in the first place. 26h tolerates two hours of drift
 * and still fires well inside one business morning.
 */
export const PIPELINE_MAX_LAG_HOURS = 26;

/**
 * R8 — the closure verifier's own last-run instant, read directly off its
 * `InboxSignal` buckets, and its current mode. Deliberately NOT folded into the
 * `status`/`lagHours` dead-man verdict above: that verdict answers "is INTAKE
 * alive", closure verification is a different pipeline with its own (much
 * slower — daily, not hourly-cadenced) coverage guarantee, and conflating the
 * two would make an intake outage and a closure-verifier gap indistinguishable
 * on the one banner both are meant to make legible.
 *
 * TWO STREAM KEYS, ONE ANSWER (HOLD review finding #5): the R5 tick hook's
 * frequent slice writes `closure_verify`, the nightly full-coverage sweep
 * writes `closure_verify_nightly` (`./closure-verifier.ts`'s own header) — a
 * liveness question is "did EITHER run recently", so this reads the NEWER
 * bucket across both rather than picking one key and going blind to the other.
 */
async function readClosureVerifierStatus(
  orgId: string
): Promise<PipelineHealth["closureVerifier"]> {
  const [mode, newest] = await Promise.all([
    readClosureVerifierMode(),
    withOrg(orgId, (tx) =>
      tx.inboxSignal.findFirst({
        where: {
          orgId,
          streamKey: { in: [INBOX_CLOSURE_VERIFY_STREAM_KEY, INBOX_CLOSURE_VERIFY_NIGHTLY_STREAM_KEY] },
        },
        orderBy: { bucketStart: "desc" },
        select: { bucketStart: true },
      })
    ),
  ]);
  return { mode, lastRunAt: newest?.bucketStart.toISOString() ?? null };
}

export async function readPipelineHealth(orgId: string, now: Date): Promise<PipelineHealth> {
  // A bucket counts only once its window has elapsed — see the header.
  const closedBefore = new Date(now.getTime() - SIGNAL_BUCKET_MS);
  const newest = await withOrg(orgId, (tx) =>
    tx.inboxSignal.findFirst({
      // ANY stream: this is a liveness question about the pipeline as a whole,
      // not about one producer. Per-stream drought is the watcher's job (§8) and
      // arrives as an inbox item in tier `Pipeline`.
      where: { orgId, bucketStart: { lte: closedBefore } },
      orderBy: { bucketStart: "desc" },
      select: { bucketStart: true },
    })
  );
  const closureVerifier = await readClosureVerifierStatus(orgId);

  const asOf = now.toISOString();
  if (newest === null) {
    // No closed window has ever been recorded for this tenant. NOT "healthy" —
    // unmeasured. The banner says so in those words.
    return {
      status: "unknown",
      lastClosedAt: null,
      lagHours: null,
      maxLagHours: PIPELINE_MAX_LAG_HOURS,
      asOf,
      closureVerifier,
    };
  }

  const closedAt = new Date(newest.bucketStart.getTime() + SIGNAL_BUCKET_MS);
  const lagHours = (now.getTime() - closedAt.getTime()) / SIGNAL_BUCKET_MS;
  return {
    status: lagHours > PIPELINE_MAX_LAG_HOURS ? "stale" : "ok",
    lastClosedAt: closedAt.toISOString(),
    // Rounded to one decimal for display; the COMPARISON above uses the exact
    // value, so a row that is 26.04h old is stale even though it renders "26".
    lagHours: Math.round(lagHours * 10) / 10,
    maxLagHours: PIPELINE_MAX_LAG_HOURS,
    asOf,
    closureVerifier,
  };
}
