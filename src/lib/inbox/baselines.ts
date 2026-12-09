/**
 * `InboxBaseline` — "what normal looks like", measured (R3,
 * `docs/INBOX_CONTRACT.md` §8).
 *
 * BAND, NOT HOUR-OF-DAY. The frozen schema's unique key is
 * `(orgId, streamKey, weekdayBand)` with exactly two bands, `"weekday"` and
 * `"weekend"` — NOT a per-weekday or per-hour-of-day bucket. A Sunday zero on
 * `gmail_ingest` is normal and a Tuesday zero is C-48; the two-band split is
 * the coarsest grain that still tells those apart, and it is what the
 * migration actually shipped (`InboxBaseline_orgId_streamKey_weekdayBand_key`)
 * — this module follows the schema, not the earlier synthesis draft's
 * "bucket-of-week" language, which the frozen table does not carry a column
 * for.
 *
 * `medianCount` is the MEDIAN of this stream's PER-HOUR-BUCKET
 * `InboxSignal.observedCount`, taken over the NON-ZERO buckets that fell on
 * a same-band day inside the trailing `windowDays` window — directly
 * comparable to one freshly closed hour bucket, which is what
 * `pipeline-alarms.ts` compares it against. Median, not mean: one burst hour
 * must not mask a drought the rest of the day.
 *
 * NON-ZERO ONLY, MEASURED NOT ASSUMED (HIGH finding, adversarial review on
 * 1986884c). A business-hours stream (`gmail_ingest`: ~10-13 active UTC hours
 * a day) is idle MORE than half of every dense 24-bucket day by construction.
 * Live production `org_default` on 2026-08-18, 14-day trailing window,
 * measured directly against `GmailReconIngestion`: weekday band 43.2% zero
 * buckets (104/241), weekend band 42.7% (41/96) — both already within single
 * digits of the 50% cliff where a median computed over ALL buckets
 * (including the dense zeros the closer is REQUIRED to write) collapses to 0
 * and stays there permanently: `median-incl-zeros` was 1 in both bands
 * today, `median-of-nonzero-only` was 5 (weekday) / 3 (weekend) — a
 * materially different number, and the one a REAL drought (zero for a whole
 * business day) needs to compare against. A medianCount of 0 makes Drought's
 * `baseline.medianCount >= 1` guard permanently false and Degradation's
 * `ceil(medianCount * 0.25)` permanently 0 — the exact stream C-48 happened
 * on becomes structurally unable to alarm. `sampleDays` (calendar-day
 * coverage, computed over ALL buckets including zeros — see below) remains
 * the enough-history gate; it is NOT relaxed by this exclusion.
 *
 * `sampleDays` FLOOR. Below the floor the watcher REFUSES to alarm — a new
 * org must not be paged for having no history (`docs/INBOX_CONTRACT.md` §8).
 * The floor is BAND-AWARE because a 14-day window contains roughly 10 weekday
 * dates but only ~4 weekend dates — one shared floor would make the weekend
 * band permanently unusable.
 *
 * RECOMPUTED AT CLOSE TIME, not by a separate nightly batch — "incrementally"
 * here means "triggered by every close cycle", not a stateful incremental
 * median. `InboxSignal`'s bounded window (≤ windowDays × 24 rows per stream)
 * makes a full recompute over the trailing window cheap enough that a real
 * incremental algorithm would be complexity spent for no measured benefit.
 */
import "server-only";

import type { Prisma } from "@prisma/client";
import { withOrg } from "@/lib/with-org";

export type BaselineTx = Pick<Prisma.TransactionClient, "inboxSignal" | "inboxBaseline">;

export const INBOX_BASELINE_WINDOW_DAYS = 14;

/** Same-band calendar days observed inside the window before Drought/
 *  Degradation may fire. A 14-day window holds ~10 weekday dates; require
 *  more than a third of a full week's worth before trusting the median. */
export const INBOX_BASELINE_WEEKDAY_SAMPLE_FLOOR = 5;
/** A 14-day window holds at most 4 weekend dates; a floor above 2 would make
 *  the weekend band permanently below-floor within the default window. */
export const INBOX_BASELINE_WEEKEND_SAMPLE_FLOOR = 2;

export type WeekdayBand = "weekday" | "weekend";

export function sampleDaysFloorFor(band: WeekdayBand): number {
  return band === "weekend" ? INBOX_BASELINE_WEEKEND_SAMPLE_FLOOR : INBOX_BASELINE_WEEKDAY_SAMPLE_FLOOR;
}

/** UTC day-of-week, matching `InboxSignal.bucketStart`'s "Hour-truncated UTC"
 *  contract — Saturday/Sunday (getUTCDay() 0 or 6) are "weekend". */
export function weekdayBandOf(d: Date): WeekdayBand {
  const day = d.getUTCDay();
  return day === 0 || day === 6 ? "weekend" : "weekday";
}

function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? Math.round((sorted[mid - 1] + sorted[mid]) / 2) : sorted[mid];
}

/** NULL unless at least one bucket in the band carried a non-null amount —
 *  C-5: a stream with no meaningful money signal reports NULL, never a
 *  fabricated 0 median. */
function medianAmountCents(values: readonly (number | null)[]): number | null {
  const real = values.filter((v): v is number => v !== null);
  if (real.length === 0) return null;
  return median(real);
}

export interface StreamBaseline {
  streamKey: string;
  weekdayBand: WeekdayBand;
  medianCount: number;
  medianCents: number | null;
  sampleDays: number;
  belowFloor: boolean;
}

/**
 * Recompute one stream's two band baselines from its trailing
 * `InboxSignal` rows, inside the CALLER's transaction, and upsert both.
 * Reads only — never writes `InboxSignal`.
 */
export async function recomputeStreamBaselineInTx(
  tx: BaselineTx,
  orgId: string,
  streamKey: string,
  now: Date,
  windowDays: number = INBOX_BASELINE_WINDOW_DAYS
): Promise<StreamBaseline[]> {
  const windowStart = new Date(now.getTime() - windowDays * 24 * 60 * 60 * 1000);
  const rows = await tx.inboxSignal.findMany({
    where: { orgId, streamKey, bucketStart: { gte: windowStart, lt: now } },
    select: { bucketStart: true, observedCount: true, observedAmountCents: true },
  });

  const byBand: Record<WeekdayBand, { counts: number[]; amounts: (number | null)[]; days: Set<string> }> = {
    weekday: { counts: [], amounts: [], days: new Set() },
    weekend: { counts: [], amounts: [], days: new Set() },
  };
  for (const row of rows) {
    const band = weekdayBandOf(row.bucketStart);
    byBand[band].counts.push(row.observedCount);
    byBand[band].amounts.push(row.observedAmountCents);
    byBand[band].days.add(row.bucketStart.toISOString().slice(0, 10));
  }

  const out: StreamBaseline[] = [];
  for (const band of ["weekday", "weekend"] as const) {
    const bucket = byBand[band];
    // sampleDays counts EVERY bucket (including zeros) — it measures how much
    // calendar history exists, not how busy the stream was. medianCount below
    // deliberately does NOT: see the module header's measured HIGH finding.
    const sampleDays = bucket.days.size;
    const nonZeroCounts = bucket.counts.filter((n) => n > 0);
    const baseline: StreamBaseline = {
      streamKey,
      weekdayBand: band,
      medianCount: median(nonZeroCounts),
      medianCents: medianAmountCents(bucket.amounts),
      sampleDays,
      belowFloor: sampleDays < sampleDaysFloorFor(band),
    };
    out.push(baseline);
    await tx.inboxBaseline.upsert({
      where: { orgId_streamKey_weekdayBand: { orgId, streamKey, weekdayBand: band } },
      create: {
        orgId,
        streamKey,
        weekdayBand: band,
        medianCount: baseline.medianCount,
        medianCents: baseline.medianCents,
        windowDays,
        sampleDays,
        computedAt: now,
      },
      update: {
        medianCount: baseline.medianCount,
        medianCents: baseline.medianCents,
        windowDays,
        sampleDays,
        computedAt: now,
      },
    });
  }
  return out;
}

/** Recompute every stream key given, returning a flat list of the (up to) two
 *  band baselines each produced. */
export async function recomputeBaselinesInTx(
  tx: BaselineTx,
  orgId: string,
  streamKeys: readonly string[],
  now: Date,
  windowDays: number = INBOX_BASELINE_WINDOW_DAYS
): Promise<StreamBaseline[]> {
  const out: StreamBaseline[] = [];
  for (const streamKey of streamKeys) {
    out.push(...(await recomputeStreamBaselineInTx(tx, orgId, streamKey, now, windowDays)));
  }
  return out;
}

export async function recomputeBaselines(
  orgId: string,
  streamKeys: readonly string[],
  now: Date,
  windowDays: number = INBOX_BASELINE_WINDOW_DAYS
): Promise<StreamBaseline[]> {
  return withOrg(orgId, (tx) => recomputeBaselinesInTx(tx, orgId, streamKeys, now, windowDays));
}
