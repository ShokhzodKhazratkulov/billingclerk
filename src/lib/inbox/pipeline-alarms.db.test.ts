import { describe, it, expect, beforeAll } from "vitest";
import prisma from "../db";
import { withOrg } from "../with-org";
import { AR_AGENT } from "../ar-agent/dunning-payload";
import { INBOX_EXTERNALLY_TRIGGERED_AGENTS } from "./agent-roster";
import { HAS_DB } from "./spine-schema.db.fixture";
import { inboxDedupeKey } from "./contract";
import { AGENT_RUN_STREAM_KEYS, type ClosedBucketObservation } from "./signals";
import type { StreamBaseline } from "./baselines";
import {
  evaluateClosedBucketAlarms,
  evaluateNeverRan,
  evaluateTriggerMissing,
  runInboxSignalWatch,
  TRIGGER_MISSING_AFTER_MS,
  PIPELINE_WATCH_AGENT,
} from "./pipeline-alarms";

/**
 * The pipeline watcher — Drought / Degradation / NeverRan / TriggerMissing,
 * against real Postgres (R3, `docs/INBOX_CONTRACT.md` §8).
 *
 * WHAT EACH BLOCK PROVES
 *  1. Drought fires on a zero bucket against a real baseline, and RESOLVES on
 *     a subsequent bucket that meets baseline — a real `InboxItem`, a real
 *     `AuditLog` row on both transitions.
 *  2. Degradation fires below 25% of baseline and NOT at the boundary.
 *  3. Exactly ONE open card per (stream, alarm type) — the partial unique
 *     proof, at the alarm layer rather than the raw-insert layer
 *     `spine-schema.db.test.ts` already covers.
 *  4. NeverRan remains only for externally-triggered AR; tick graphs use their
 *     schedule receipt.
 *  5. TriggerMissing fires on stale external activity and resolves on a fresh
 *     observation.
 *  6. The production watcher retires undeclared hourly-volume alarms instead
 *     of claiming a zero-output hour is an outage.
 */

const RUN = `inboxr3alarm_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
const ORG_A = `${RUN}a`;
const ORG_NEVERRAN = `${RUN}nr`;
const ORG_TRIGGER = `${RUN}tm`;
const ORG_TRIGGER_EMPTY = `${RUN}tmempty`;
const ORG_E2E = `${RUN}e2e`;
const ORG_NEWBORN = `${RUN}newborn`;

/** Every test in this file reasons in Jan-2026 synthetic time
 *  (`WEEKDAY_HOUR`), which is BEHIND the real wall clock this test run
 *  actually executes at. Orgs default `createdAt` to real `now()`, so
 *  without an explicit backdate every org here would look "younger than
 *  TRIGGER_MISSING_AFTER_MS" relative to its own test's synthetic `now` —
 *  exactly the new-org floor `evaluateNeverRan` now enforces (LOW finding,
 *  adversarial review on 1986884c) — and every NeverRan assertion would
 *  silently start seeing an empty summary instead of a real one. */
const LONG_AGO = new Date(Date.UTC(2025, 0, 1));

beforeAll(async () => {
  if (!HAS_DB) return;
  for (const id of [ORG_A, ORG_NEVERRAN, ORG_TRIGGER, ORG_TRIGGER_EMPTY, ORG_E2E]) {
    await prisma.organization.create({ data: { id, name: `Inbox R3 alarms ${id}`, createdAt: LONG_AGO } });
  }
});

const WEEKDAY_HOUR = (d: number) => new Date(Date.UTC(2026, 0, d, 9, 0, 0)); // Jan 2026: 1,2,5,6,7 are weekdays.

function baseline(streamKey: string, medianCount: number, sampleDays = 5): StreamBaseline {
  return { streamKey, weekdayBand: "weekday", medianCount, medianCents: null, sampleDays, belowFloor: false };
}

function bucket(streamKey: string, bucketStart: Date, observedCount: number): ClosedBucketObservation {
  return { streamKey, bucketStart, observedCount, observedAmountCents: null };
}

describe.skipIf(!HAS_DB)("pipeline alarms — Drought fires and resolves", () => {
  const streamKey = `${RUN}_drought_stream`;

  it("fires on a zero bucket against a baseline >= 1, writing a critical audit row", async () => {
    const b = baseline(streamKey, 10);
    const result = await withOrg(ORG_A, (tx) =>
      evaluateClosedBucketAlarms(tx, ORG_A, WEEKDAY_HOUR(1), [bucket(streamKey, WEEKDAY_HOUR(1), 0)], [b])
    );
    expect(result.fired).toHaveLength(1);
    expect(result.fired[0]).toMatchObject({ streamKey, alarmType: "drought" });

    const item = await withOrg(ORG_A, (tx) => tx.inboxItem.findUniqueOrThrow({ where: { id: result.fired[0].itemId } }));
    expect(item.kind).toBe("pipeline_alarm");
    expect(item.reasonCode).toBe("drought");
    expect(item.priorityTier).toBe("Pipeline");
    expect(item.priorityRank).toBe(0);
    expect(item.state).toBe("Open");
    expect(item.sourceAgent).toBe(PIPELINE_WATCH_AGENT);
    expect(item.dedupeKey).toBe(inboxDedupeKey.pipeline(streamKey, "drought"));

    const audit = await withOrg(ORG_A, (tx) =>
      tx.auditLog.findFirst({ where: { orgId: ORG_A, entityId: item.id, action: "inbox.pipeline_alarm.fire" } })
    );
    expect(audit).not.toBeNull();
  });

  it("resolves on a later bucket that meets baseline, then can fire AGAIN as a NEW card", async () => {
    const b = baseline(streamKey, 10);
    // A bucket back at/above baseline resolves the open drought card.
    const resolveResult = await withOrg(ORG_A, (tx) =>
      evaluateClosedBucketAlarms(tx, ORG_A, WEEKDAY_HOUR(2), [bucket(streamKey, WEEKDAY_HOUR(2), 12)], [b])
    );
    expect(resolveResult.resolved.map((r) => r.alarmType)).toContain("drought");
    const resolvedId = resolveResult.resolved.find((r) => r.alarmType === "drought")!.itemId;
    const resolvedItem = await withOrg(ORG_A, (tx) => tx.inboxItem.findUniqueOrThrow({ where: { id: resolvedId } }));
    expect(resolvedItem.state).toBe("Resolved");
    expect(resolvedItem.resolvedAt).not.toBeNull();
    expect(resolvedItem.observedAt).not.toBeNull();
    const resolveAudit = await withOrg(ORG_A, (tx) =>
      tx.auditLog.findFirst({ where: { orgId: ORG_A, entityId: resolvedId, action: "inbox.pipeline_alarm.resolve" } })
    );
    expect(resolveAudit).not.toBeNull();

    // The slot released — a fresh drought re-fires as a DIFFERENT card.
    const refire = await withOrg(ORG_A, (tx) =>
      evaluateClosedBucketAlarms(tx, ORG_A, WEEKDAY_HOUR(5), [bucket(streamKey, WEEKDAY_HOUR(5), 0)], [b])
    );
    expect(refire.fired).toHaveLength(1);
    expect(refire.fired[0].itemId).not.toBe(resolvedId);
  });
});

describe.skipIf(!HAS_DB)(
  "pipeline alarms — D3 asymmetry: a zero/zero comparison never resolves (HIGH finding, adversarial review on 1986884c)",
  () => {
    it("does not resolve an open drought when the baseline's own medianCount has decayed to 0", async () => {
      const streamKey = `${RUN}_zero_median_stream`;
      const zeroBaseline = baseline(streamKey, 0); // medianCount 0 — a genuinely dead or bugged baseline.
      // Fire directly (bypassing the medianCount>=1 drought guard, which a
      // real caller never would) so there IS an open card to test the
      // resolve branch against.
      const fired = await withOrg(ORG_A, (tx) =>
        evaluateClosedBucketAlarms(
          tx,
          ORG_A,
          WEEKDAY_HOUR(1),
          [bucket(streamKey, WEEKDAY_HOUR(1), 0)],
          [baseline(streamKey, 5)] // a real baseline to get the initial fire...
        )
      );
      expect(fired.fired).toHaveLength(1);

      // ...then the baseline decays to medianCount 0 (e.g. a stream that has
      // now been silent long enough that even the non-zero-only median has
      // nothing left to sample). A SECOND zero bucket must NOT read as
      // "0 >= 0, recovered" — that would auto-resolve on a lie (D3: absence
      // of evidence may not close a card).
      const stillZero = await withOrg(ORG_A, (tx) =>
        evaluateClosedBucketAlarms(tx, ORG_A, WEEKDAY_HOUR(2), [bucket(streamKey, WEEKDAY_HOUR(2), 0)], [zeroBaseline])
      );
      expect(stillZero.resolved).toHaveLength(0);
      expect(stillZero.fired).toHaveLength(0); // drought's own medianCount>=1 guard also correctly declines.

      const item = await withOrg(ORG_A, (tx) =>
        tx.inboxItem.findFirst({ where: { orgId: ORG_A, dedupeKey: inboxDedupeKey.pipeline(streamKey, "drought") } })
      );
      expect(item?.state).toBe("Open"); // still open — never wrongly auto-resolved.
    });
  }
);

describe.skipIf(!HAS_DB)("pipeline alarms — reopenedCount (LOW finding, adversarial review on 1986884c)", () => {
  it("increments on each re-fire after a resolved episode for the same (stream, alarmType)", async () => {
    const streamKey = `${RUN}_reopen_stream`;
    const b = baseline(streamKey, 10);

    const first = await withOrg(ORG_A, (tx) =>
      evaluateClosedBucketAlarms(tx, ORG_A, WEEKDAY_HOUR(1), [bucket(streamKey, WEEKDAY_HOUR(1), 0)], [b])
    );
    const firstItem = await withOrg(ORG_A, (tx) =>
      tx.inboxItem.findUniqueOrThrow({ where: { id: first.fired[0].itemId } })
    );
    expect(firstItem.reopenedCount).toBe(0); // the FIRST episode is not a reopen.

    await withOrg(ORG_A, (tx) =>
      evaluateClosedBucketAlarms(tx, ORG_A, WEEKDAY_HOUR(2), [bucket(streamKey, WEEKDAY_HOUR(2), 12)], [b])
    );

    const second = await withOrg(ORG_A, (tx) =>
      evaluateClosedBucketAlarms(tx, ORG_A, WEEKDAY_HOUR(5), [bucket(streamKey, WEEKDAY_HOUR(5), 0)], [b])
    );
    const secondItem = await withOrg(ORG_A, (tx) =>
      tx.inboxItem.findUniqueOrThrow({ where: { id: second.fired[0].itemId } })
    );
    expect(secondItem.reopenedCount).toBe(1);
    expect(secondItem.id).not.toBe(firstItem.id);

    // A second full episode: resolve again, fire again — cumulative, not reset.
    await withOrg(ORG_A, (tx) =>
      evaluateClosedBucketAlarms(tx, ORG_A, WEEKDAY_HOUR(6), [bucket(streamKey, WEEKDAY_HOUR(6), 12)], [b])
    );
    const third = await withOrg(ORG_A, (tx) =>
      evaluateClosedBucketAlarms(tx, ORG_A, WEEKDAY_HOUR(7), [bucket(streamKey, WEEKDAY_HOUR(7), 0)], [b])
    );
    const thirdItem = await withOrg(ORG_A, (tx) =>
      tx.inboxItem.findUniqueOrThrow({ where: { id: third.fired[0].itemId } })
    );
    expect(thirdItem.reopenedCount).toBe(2);
  });
});

describe.skipIf(!HAS_DB)("pipeline alarms — Degradation: below 25% fires, at the boundary does not", () => {
  const streamKey = `${RUN}_degradation_stream`;

  it("fires below 25% of baseline", async () => {
    const b = baseline(streamKey, 20); // ceil(20*0.25) = 5
    const result = await withOrg(ORG_A, (tx) =>
      evaluateClosedBucketAlarms(tx, ORG_A, WEEKDAY_HOUR(6), [bucket(streamKey, WEEKDAY_HOUR(6), 3)], [b])
    );
    expect(result.fired).toHaveLength(1);
    expect(result.fired[0].alarmType).toBe("degradation");
  });

  it("does NOT fire at exactly the 25% boundary (the threshold is strict '<')", async () => {
    const streamKey2 = `${RUN}_degradation_boundary`;
    const b = baseline(streamKey2, 20); // threshold 5; observedCount === 5 must not fire.
    const result = await withOrg(ORG_A, (tx) =>
      evaluateClosedBucketAlarms(tx, ORG_A, WEEKDAY_HOUR(7), [bucket(streamKey2, WEEKDAY_HOUR(7), 5)], [b])
    );
    expect(result.fired).toHaveLength(0);
    expect(result.resolved).toHaveLength(0); // 5 < median(20) too, so no positive observation either.
  });
});

describe.skipIf(!HAS_DB)("pipeline alarms — exactly one OPEN card per (stream, alarm type)", () => {
  it("a second consecutive drought bucket does not create a second card", async () => {
    const streamKey = `${RUN}_one_slot_stream`;
    const b = baseline(streamKey, 10);
    const closed = [bucket(streamKey, WEEKDAY_HOUR(1), 0), bucket(streamKey, WEEKDAY_HOUR(2), 0)];
    const result = await withOrg(ORG_A, (tx) => evaluateClosedBucketAlarms(tx, ORG_A, WEEKDAY_HOUR(2), closed, [b]));
    expect(result.fired).toHaveLength(1); // the second bucket's fire is a P2002 no-op.

    const rows = await withOrg(ORG_A, (tx) =>
      tx.inboxItem.findMany({
        where: { orgId: ORG_A, sourceAgent: PIPELINE_WATCH_AGENT, dedupeKey: inboxDedupeKey.pipeline(streamKey, "drought") },
      })
    );
    expect(rows).toHaveLength(1);
  });
});

describe.skipIf(!HAS_DB)("pipeline alarms — NeverRan (roster-floor)", () => {
  it("fires for the externally-triggered roster and resolves the moment a run appears", async () => {
    const first = await withOrg(ORG_NEVERRAN, (tx) => evaluateNeverRan(tx, ORG_NEVERRAN, WEEKDAY_HOUR(1)));
    expect(first.fired.map((f) => f.streamKey).sort()).toEqual(
      [...INBOX_EXTERNALLY_TRIGGERED_AGENTS].map((a) => AGENT_RUN_STREAM_KEYS[a]).sort()
    );
    expect(first.fired.every((f) => f.alarmType === "never_ran")).toBe(true);

    // A run appears for the remaining external agent.
    await withOrg(ORG_NEVERRAN, (tx) =>
      tx.agentRun.create({ data: { orgId: ORG_NEVERRAN, agent: AR_AGENT, trigger: "manual", status: "Succeeded", startedAt: WEEKDAY_HOUR(2) } })
    );
    const second = await withOrg(ORG_NEVERRAN, (tx) => evaluateNeverRan(tx, ORG_NEVERRAN, WEEKDAY_HOUR(2)));
    expect(second.resolved.map((r) => r.streamKey)).toEqual([AGENT_RUN_STREAM_KEYS[AR_AGENT]]);
    expect(second.fired).toHaveLength(0);
    const stillOpen = await withOrg(ORG_NEVERRAN, (tx) =>
      tx.inboxItem.findMany({
        where: {
          orgId: ORG_NEVERRAN,
          sourceAgent: PIPELINE_WATCH_AGENT,
          reasonCode: "never_ran",
          // prisma-not-ok: InboxItem.state is non-nullable (see pipeline-alarms.ts).
          state: { not: "Resolved" },
        },
        select: { entityId: true },
      })
    );
    expect(stillOpen).toHaveLength(0);

    const arItem = await withOrg(ORG_NEVERRAN, (tx) =>
      tx.inboxItem.findFirst({
        where: { orgId: ORG_NEVERRAN, dedupeKey: inboxDedupeKey.pipeline(AGENT_RUN_STREAM_KEYS[AR_AGENT], "never_ran") },
      })
    );
    expect(arItem?.state).toBe("Resolved");
  });

  it("never pages an org younger than TRIGGER_MISSING_AFTER_MS (LOW finding, adversarial review on 1986884c)", async () => {
    const orgCreatedAt = WEEKDAY_HOUR(1);
    await prisma.organization.create({
      data: { id: ORG_NEWBORN, name: `Inbox R3 newborn ${ORG_NEWBORN}`, createdAt: orgCreatedAt },
    });
    // Just inside the floor: zero AgentRun rows for every rostered agent, but
    // the org itself is too young to trust the absence yet.
    const justInside = new Date(orgCreatedAt.getTime() + TRIGGER_MISSING_AFTER_MS / 2);
    const tooYoung = await withOrg(ORG_NEWBORN, (tx) => evaluateNeverRan(tx, ORG_NEWBORN, justInside));
    expect(tooYoung.fired).toHaveLength(0);
    expect(tooYoung.resolved).toHaveLength(0);

    // Past the floor, the SAME zero-runs org is old enough to page.
    const pastFloor = new Date(orgCreatedAt.getTime() + TRIGGER_MISSING_AFTER_MS + 60 * 60 * 1000);
    const oldEnough = await withOrg(ORG_NEWBORN, (tx) => evaluateNeverRan(tx, ORG_NEWBORN, pastFloor));
    expect(oldEnough.fired.length).toBe(INBOX_EXTERNALLY_TRIGGERED_AGENTS.length);
  });
});

describe.skipIf(!HAS_DB)("pipeline alarms — TriggerMissing (baseline-independent)", () => {
  it("fires on a stale gap past the floor and resolves on a fresh nonzero bucket", async () => {
    const streamKey = AGENT_RUN_STREAM_KEYS[AR_AGENT];
    const now = WEEKDAY_HOUR(8);
    const oldNonzero = new Date(now.getTime() - (TRIGGER_MISSING_AFTER_MS + 60 * 60 * 1000)); // > floor ago.
    await withOrg(ORG_TRIGGER, (tx) =>
      tx.inboxSignal.create({
        data: { orgId: ORG_TRIGGER, streamKey, bucketStart: oldNonzero, observedCount: 1, scannedCandidates: 1 },
      })
    );

    const fireResult = await withOrg(ORG_TRIGGER, (tx) => evaluateTriggerMissing(tx, ORG_TRIGGER, now));
    expect(fireResult.fired).toEqual(
      expect.arrayContaining([expect.objectContaining({ streamKey, alarmType: "trigger_missing" })])
    );

    // A fresh nonzero bucket lands close to `now`.
    const recentBucket = new Date(now.getTime() - 30 * 60 * 1000);
    await withOrg(ORG_TRIGGER, (tx) =>
      tx.inboxSignal.create({
        data: { orgId: ORG_TRIGGER, streamKey, bucketStart: recentBucket, observedCount: 4, scannedCandidates: 4 },
      })
    );
    const resolveResult = await withOrg(ORG_TRIGGER, (tx) => evaluateTriggerMissing(tx, ORG_TRIGGER, now));
    expect(resolveResult.resolved).toEqual(
      expect.arrayContaining([expect.objectContaining({ streamKey, alarmType: "trigger_missing" })])
    );
  });

  it("never fires for a stream with no InboxSignal history at all (nothing to measure a gap against)", async () => {
    const result = await withOrg(ORG_TRIGGER_EMPTY, (tx) =>
      evaluateTriggerMissing(tx, ORG_TRIGGER_EMPTY, WEEKDAY_HOUR(1))
    );
    // AR_AGENT's stream has never been observed in this org — must be skipped, not fired.
    expect(result.fired.map((f) => f.streamKey)).not.toContain(AGENT_RUN_STREAM_KEYS[AR_AGENT]);
  });
});

describe.skipIf(!HAS_DB)("pipeline alarms — end-to-end through runInboxSignalWatch", () => {
  it("does not infer an hourly gmail drought and retires a pre-existing false alarm", async () => {
    // Prime 6 weekday days of REAL InboxSignal history for gmail_ingest at a
    // steady count of 5/hour, INCLUDING the hour immediately preceding the
    // drought hour (this also plants the closer's cursor there, so the next
    // close call advances by exactly one hour — the drought hour itself).
    const primedDays = [1, 2, 5, 6, 7].map((d) => WEEKDAY_HOUR(d));
    const cursorPrime = new Date(WEEKDAY_HOUR(8).getTime() - 60 * 60 * 1000); // day 8, 08:00 — one hour before.
    for (const bucketStart of [...primedDays, cursorPrime]) {
      await withOrg(ORG_E2E, (tx) =>
        tx.inboxSignal.create({
          data: { orgId: ORG_E2E, streamKey: "gmail_ingest", bucketStart, observedCount: 5, scannedCandidates: 5 },
        })
      );
    }

    const prior = await withOrg(ORG_E2E, (tx) =>
      evaluateClosedBucketAlarms(
        tx,
        ORG_E2E,
        WEEKDAY_HOUR(8),
        [bucket("gmail_ingest", WEEKDAY_HOUR(8), 0)],
        [baseline("gmail_ingest", 5)]
      )
    );
    expect(prior.fired).toHaveLength(1);

    const now = new Date(WEEKDAY_HOUR(8).getTime() + 60 * 60 * 1000); // closes exactly the zero hour.
    const outcome = await runInboxSignalWatch(ORG_E2E, now);

    const droughtFire = outcome.alarms.fired.find(
      (event) => event.streamKey === "gmail_ingest" && event.alarmType === "drought"
    );
    expect(droughtFire).toBeUndefined();

    const item = await withOrg(ORG_E2E, (tx) =>
      tx.inboxItem.findUniqueOrThrow({ where: { id: prior.fired[0].itemId } })
    );
    expect(item.state).toBe("Resolved");
    expect(item.outcomeCode).toBe("alarm_policy_retired");
  });
});
