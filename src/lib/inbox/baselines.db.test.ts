import { describe, it, expect, beforeAll } from "vitest";
import prisma from "../db";
import { withOrg } from "../with-org";
import { HAS_DB } from "./spine-schema.db.fixture";
import {
  recomputeStreamBaselineInTx,
  weekdayBandOf,
  sampleDaysFloorFor,
  INBOX_BASELINE_WEEKDAY_SAMPLE_FLOOR,
  INBOX_BASELINE_WEEKEND_SAMPLE_FLOOR,
} from "./baselines";

/**
 * `InboxBaseline` median math, against real Postgres — R3.
 *
 * The frozen schema's unique key is `(orgId, streamKey, weekdayBand)` with
 * exactly two bands — see `baselines.ts`'s header for why this file follows
 * the SHIPPED migration, not the earlier "bucket-of-week" synthesis draft.
 *
 * WHAT EACH BLOCK PROVES
 *  1. Median math + weekday/weekend separation: two disjoint value sets in
 *     the two bands never blend into one median.
 *  2. `sampleDays` floor: below the (band-aware) floor, `belowFloor` is true
 *     — the caller's own responsibility to refuse an alarm, not this
 *     module's, but the flag itself must be correct.
 *  3. `medianCents` stays NULL when no bucket in the band carried a real
 *     amount (C-5 — never a fabricated 0), and ignores NULLs when a mix
 *     exists.
 *  4. Recompute upserts in place — one row per band, never a duplicate.
 */

const RUN = `inboxr3base_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
const ORG_A = `${RUN}a`;

// A calendar window verified by inspection (see PR description): Jan 2026
// days 1-14 UTC contain exactly 10 weekday dates and 4 weekend dates.
const NOW = new Date(Date.UTC(2026, 0, 15, 0, 0, 0));
const WEEKDAY_DATES = [1, 2, 5, 6, 7].map((d) => new Date(Date.UTC(2026, 0, d, 9, 0, 0)));
const WEEKEND_DATES = [3, 4].map((d) => new Date(Date.UTC(2026, 0, d, 9, 0, 0)));

beforeAll(async () => {
  if (!HAS_DB) return;
  await prisma.organization.create({ data: { id: ORG_A, name: `Inbox R3 baselines ${ORG_A}` } });
  for (const d of [...WEEKDAY_DATES, ...WEEKEND_DATES]) {
    expect(weekdayBandOf(d)).toBe(WEEKDAY_DATES.includes(d) ? "weekday" : "weekend");
  }
});

async function seedBucket(
  streamKey: string,
  bucketStart: Date,
  observedCount: number,
  observedAmountCents: number | null = null
) {
  await withOrg(ORG_A, (tx) =>
    tx.inboxSignal.create({
      data: { orgId: ORG_A, streamKey, bucketStart, observedCount, observedAmountCents, scannedCandidates: observedCount },
    })
  );
}

describe.skipIf(!HAS_DB)("InboxBaseline — median math and weekday/weekend separation", () => {
  it("computes each band's median independently from disjoint value sets", async () => {
    const streamKey = `${RUN}_median_a`;
    const weekdayCounts = [10, 20, 30, 40, 50]; // median = 30
    const weekendCounts = [2, 8]; // median = 5
    for (let i = 0; i < WEEKDAY_DATES.length; i++) await seedBucket(streamKey, WEEKDAY_DATES[i], weekdayCounts[i]);
    for (let i = 0; i < WEEKEND_DATES.length; i++) await seedBucket(streamKey, WEEKEND_DATES[i], weekendCounts[i]);

    const results = await withOrg(ORG_A, (tx) => recomputeStreamBaselineInTx(tx, ORG_A, streamKey, NOW));
    const weekday = results.find((r) => r.weekdayBand === "weekday")!;
    const weekend = results.find((r) => r.weekdayBand === "weekend")!;

    expect(weekday.medianCount).toBe(30);
    expect(weekday.sampleDays).toBe(5);
    expect(weekday.belowFloor).toBe(false); // 5 === the weekday floor exactly.
    expect(weekend.medianCount).toBe(5);
    expect(weekend.sampleDays).toBe(2);
    expect(weekend.belowFloor).toBe(false); // 2 === the weekend floor exactly.

    // Persisted, not just returned.
    const row = await withOrg(ORG_A, (tx) =>
      tx.inboxBaseline.findUniqueOrThrow({
        where: { orgId_streamKey_weekdayBand: { orgId: ORG_A, streamKey, weekdayBand: "weekday" } },
      })
    );
    expect(row.medianCount).toBe(30);
    expect(row.sampleDays).toBe(5);
  });

  it("below the band-aware sampleDays floor, belowFloor is true", async () => {
    const streamKey = `${RUN}_floor_a`;
    // 3 weekday days (< 5 floor), 1 weekend day (< 2 floor).
    for (const d of WEEKDAY_DATES.slice(0, 3)) await seedBucket(streamKey, d, 7);
    await seedBucket(streamKey, WEEKEND_DATES[0], 7);

    const results = await withOrg(ORG_A, (tx) => recomputeStreamBaselineInTx(tx, ORG_A, streamKey, NOW));
    const weekday = results.find((r) => r.weekdayBand === "weekday")!;
    const weekend = results.find((r) => r.weekdayBand === "weekend")!;
    expect(weekday.sampleDays).toBe(3);
    expect(weekday.belowFloor).toBe(true);
    expect(weekend.sampleDays).toBe(1);
    expect(weekend.belowFloor).toBe(true);
    expect(sampleDaysFloorFor("weekday")).toBe(INBOX_BASELINE_WEEKDAY_SAMPLE_FLOOR);
    expect(sampleDaysFloorFor("weekend")).toBe(INBOX_BASELINE_WEEKEND_SAMPLE_FLOOR);

    // A stream with ZERO signal history at all: both bands report sampleDays 0
    // and belowFloor true — "no history, no alarm" from a genuinely cold start.
    const cold = await withOrg(ORG_A, (tx) =>
      recomputeStreamBaselineInTx(tx, ORG_A, `${RUN}_never_seen`, NOW)
    );
    for (const band of cold) {
      expect(band.sampleDays).toBe(0);
      expect(band.belowFloor).toBe(true);
      expect(band.medianCount).toBe(0);
    }
  });
});

describe.skipIf(!HAS_DB)("InboxBaseline — median excludes dense zero buckets (HIGH finding, adversarial review on 1986884c)", () => {
  it("a business-hours stream (>50% idle hourly buckets) still gets a non-zero median", async () => {
    const streamKey = `${RUN}_business_hours`;
    // 4 dense hourly buckets per weekday date: 3 idle (0) + 1 active (20) —
    // 75% zero overall, mirroring the measured live shape (gmail_ingest:
    // ~43% zero at the whole-day grain, materially worse within a single
    // business day). A median computed over ALL buckets would be 0 (more
    // than half the samples are 0); the fix computes it over the non-zero
    // buckets only.
    for (const d of WEEKDAY_DATES) {
      await seedBucket(streamKey, new Date(d.getTime() - 3 * 60 * 60 * 1000), 0);
      await seedBucket(streamKey, new Date(d.getTime() - 2 * 60 * 60 * 1000), 0);
      await seedBucket(streamKey, new Date(d.getTime() - 1 * 60 * 60 * 1000), 0);
      await seedBucket(streamKey, d, 20); // the active hour.
    }

    const results = await withOrg(ORG_A, (tx) => recomputeStreamBaselineInTx(tx, ORG_A, streamKey, NOW));
    const weekday = results.find((r) => r.weekdayBand === "weekday")!;

    // sampleDays is UNCHANGED by the exclusion — it counts calendar-day
    // coverage (dense buckets, zeros included), not activity.
    expect(weekday.sampleDays).toBe(5);
    expect(weekday.belowFloor).toBe(false);
    // The bug this guards: median-over-all-buckets here would be 0 (15 of 20
    // samples are zero). The fix must report the real, comparable-to-a-real-
    // drought-bucket number.
    expect(weekday.medianCount).toBe(20);
    expect(weekday.medianCount).not.toBe(0);
  });

  it("a genuinely dead stream (every bucket zero) reports medianCount 0 — the honest answer, not a fabricated one", async () => {
    const streamKey = `${RUN}_truly_dead`;
    for (const d of WEEKDAY_DATES) await seedBucket(streamKey, d, 0);
    const results = await withOrg(ORG_A, (tx) => recomputeStreamBaselineInTx(tx, ORG_A, streamKey, NOW));
    const weekday = results.find((r) => r.weekdayBand === "weekday")!;
    expect(weekday.sampleDays).toBe(5); // history exists — the dense zero rows ARE the history.
    expect(weekday.belowFloor).toBe(false);
    expect(weekday.medianCount).toBe(0); // no non-zero sample exists to median.
  });
});

describe.skipIf(!HAS_DB)("InboxBaseline — medianCents (C-5: NULL, never a fabricated 0)", () => {
  it("stays NULL when no bucket in the band carried a real amount", async () => {
    const streamKey = `${RUN}_cents_null`;
    for (const d of WEEKDAY_DATES) await seedBucket(streamKey, d, 5, null);
    const results = await withOrg(ORG_A, (tx) => recomputeStreamBaselineInTx(tx, ORG_A, streamKey, NOW));
    const weekday = results.find((r) => r.weekdayBand === "weekday")!;
    expect(weekday.medianCents).toBeNull();
  });

  it("ignores NULLs and medians only the buckets that named an amount", async () => {
    const streamKey = `${RUN}_cents_mixed`;
    const amounts = [null, 100_00, 300_00, null, 500_00]; // real: [100, 300, 500] -> median 300
    for (let i = 0; i < WEEKDAY_DATES.length; i++) {
      await seedBucket(streamKey, WEEKDAY_DATES[i], 1, amounts[i]);
    }
    const results = await withOrg(ORG_A, (tx) => recomputeStreamBaselineInTx(tx, ORG_A, streamKey, NOW));
    const weekday = results.find((r) => r.weekdayBand === "weekday")!;
    expect(weekday.medianCents).toBe(300_00);
  });
});

describe.skipIf(!HAS_DB)("InboxBaseline — recompute upserts in place", () => {
  it("a second recompute overwrites the same row rather than duplicating it", async () => {
    const streamKey = `${RUN}_upsert_a`;
    for (const d of WEEKDAY_DATES) await seedBucket(streamKey, d, 10);
    await withOrg(ORG_A, (tx) => recomputeStreamBaselineInTx(tx, ORG_A, streamKey, NOW));

    // Change the underlying signal and recompute again.
    await seedBucket(streamKey, new Date(Date.UTC(2026, 0, 8, 9, 0, 0)), 100); // a 6th weekday sample.
    await withOrg(ORG_A, (tx) => recomputeStreamBaselineInTx(tx, ORG_A, streamKey, NOW));

    const rows = await withOrg(ORG_A, (tx) =>
      tx.inboxBaseline.findMany({ where: { orgId: ORG_A, streamKey } })
    );
    expect(rows).toHaveLength(2); // exactly one per band, never a duplicate.
    const weekday = rows.find((r) => r.weekdayBand === "weekday")!;
    expect(weekday.sampleDays).toBe(6);
  });
});
