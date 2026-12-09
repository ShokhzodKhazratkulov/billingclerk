import { describe, it, expect, beforeAll } from "vitest";
import { withOrg } from "../with-org";
import { listInboxItems } from "./read";
import { evaluateClosedBucketAlarms } from "./pipeline-alarms";
import { inboxPriorityRank } from "./priority-rank";
import type { StreamBaseline } from "./baselines";
import type { ClosedBucketObservation } from "./signals";
import { HAS_DB, createOrg, ensureCursorSecret, seedItems } from "./pricing.db.fixture";

/**
 * SEAM 1 (R3 x R4): THE RANK LAW, end to end through a REAL alarm and the
 * REAL read path.
 *
 * `priority-rank.test.ts` pins `inboxPriorityRank` in isolation, and
 * `read.db.test.ts` proves a HAND-SEEDED Pipeline-tier row outranks a
 * hand-seeded $1,000,000 Now-tier row. Neither proves R3's PRODUCER actually
 * mints its rank through R4's LAW rather than a locally hand-copied
 * convention of its own (`pipeline-alarms.ts` used to compute
 * `PRIORITY_TIERS.indexOf("Pipeline")` directly). This test closes that gap:
 * fire a REAL alarm through `evaluateClosedBucketAlarms` (the exact function
 * `runInboxSignalWatch` calls), seed a REAL $1,000,000 "Now"-tier item next
 * to it, and read both back through `listInboxItems`'s actual index-backed
 * ORDER BY — the same query the owner's screen runs.
 */

const RUN = `inboxr345_ranklaw_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
const ORG = `${RUN}o`;
const STREAM_KEY = `${RUN}_drought_stream`;

const WEEKDAY_HOUR = (d: number) => new Date(Date.UTC(2026, 0, d, 9, 0, 0)); // Jan 2026 weekday.

function baseline(medianCount: number): StreamBaseline {
  return { streamKey: STREAM_KEY, weekdayBand: "weekday", medianCount, medianCents: null, sampleDays: 5, belowFloor: false };
}

function bucket(bucketStart: Date, observedCount: number): ClosedBucketObservation {
  return { streamKey: STREAM_KEY, bucketStart, observedCount, observedAmountCents: null };
}

beforeAll(async () => {
  if (!HAS_DB) return;
  ensureCursorSecret();
  await createOrg(ORG, `Inbox R3xR4 rank law ${ORG}`);
});

describe.skipIf(!HAS_DB)("rank law seam — a real fired pipeline alarm outranks a real $1,000,000 item", () => {
  it("lands ABOVE the seeded dollar item in listInboxItems' actual order", async () => {
    // A real alarm, fired through R3's own evaluator (the exact function
    // `runInboxSignalWatch` calls) — not a hand-built InboxItem row.
    const fired = await withOrg(ORG, (tx) =>
      evaluateClosedBucketAlarms(tx, ORG, WEEKDAY_HOUR(1), [bucket(WEEKDAY_HOUR(1), 0)], [baseline(10)])
    );
    expect(fired.fired).toHaveLength(1);
    const alarmItemId = fired.fired[0].itemId;

    // The loudest possible dollar figure, one tier below it — seeded directly
    // (R4's own `read.db.test.ts` fixture pattern) so this test isolates the
    // PRODUCER seam rather than re-testing seeding plumbing.
    await seedItems(ORG, [
      {
        id: `${RUN}_million`,
        over: {
          sourceAgent: "ar",
          kind: "ar_dunning_draft",
          reasonCode: "invoice_overdue",
          priorityTier: "Now",
          priorityRank: inboxPriorityRank("Now"),
          priorityAt: WEEKDAY_HOUR(1),
          exposureCents: 100_000_000,
          exposureBand: 0,
          exposureBasis: "invoice",
        },
      },
    ]);

    // A REAL instant, not the synthetic Jan-2026 alarm clock: `listInboxItems`
    // bounds its page by `createdAt <= asOf` (§11 asOf discipline, `read.ts`),
    // and every row here was written with the database's real `now()` as its
    // `createdAt` — a synthetic historical `asOf` would filter out both rows
    // before the rank ordering is ever reached.
    const page = await listInboxItems({ orgId: ORG, now: new Date(), limit: 10 });
    const ids = page.items.map((i) => i.id);
    expect(ids).toContain(alarmItemId);
    expect(ids).toContain(`${RUN}_million`);
    // THE ASSERTION: the real fired alarm's position beats the real
    // $1,000,000 item's position in the SAME server-ordered page.
    expect(ids.indexOf(alarmItemId)).toBeLessThan(ids.indexOf(`${RUN}_million`));

    const alarmItem = page.items.find((i) => i.id === alarmItemId)!;
    expect(alarmItem.priorityTier).toBe("Pipeline");
    // Minted through the LAW, not a hand-copied convention — see
    // `pipeline-alarms.ts`'s `PIPELINE_ALARM_PRIORITY_RANK`.
    expect(alarmItem.priorityRank).toBe(inboxPriorityRank("Pipeline"));
  });
});
