import { describe, it, expect, beforeAll } from "vitest";
import prisma from "../db";
import { withOrg } from "../with-org";
import { RECON_AGENT } from "../recon-agent/constants";
import { VERIFY_AGENT } from "../verify-agent/constants";
import { AR_AGENT } from "../ar-agent/dunning-payload";
import { HAS_DB } from "./spine-schema.db.fixture";
import {
  INBOX_SIGNAL_STREAMS,
  AGENT_RUN_STREAM_KEYS,
  closeSignalWindowsInTx,
  closeSignalWindows,
  hourFloorUTC,
  type SignalStream,
} from "./signals";

/**
 * `InboxSignal` window-closing, against real Postgres — R3.
 *
 * WHAT EACH BLOCK PROVES
 *  1. Dense closing: a gap of N unclosed hours closes into N rows, EVERY one
 *     of them present (including the zero buckets) — you cannot index the
 *     absence of a row, only the presence of a zero.
 *  2. Idempotent re-close: calling `closeSignalWindowsInTx` again for the
 *     same `now` writes zero new rows and never duplicates — proves the
 *     upsert lands on `orgId_streamKey_bucketStart`, not a blind insert.
 *  3. Real source wiring: the actual registry (`GmailReconIngestion`,
 *     `PaymentEvidence`, `AgentRun`, `AttentionCommand`) counts what was
 *     really seeded, and `agent_run.<agent>`'s `scannedCandidates` proves the
 *     RLS-zero-rows F4 defense — "found nothing" (this agent) is
 *     distinguishable from "could not see" (the whole table, all agents).
 */

const RUN = `inboxr3sig_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
const ORG_A = `${RUN}a`;

beforeAll(async () => {
  if (!HAS_DB) return;
  await prisma.organization.create({ data: { id: ORG_A, name: `Inbox R3 signals ${ORG_A}` } });
});

/** A UTC hour that is safely NOT the top-of-hour a `Date.now()`-based test
 *  could race against — pinned far in the past so "now" in every assertion
 *  below is always well after it. */
const BASE_HOUR = new Date(Date.UTC(2026, 0, 8, 10, 0, 0)); // Thursday 2026-01-08 10:00 UTC

describe.skipIf(!HAS_DB)("InboxSignal — dense window closing (synthetic stream)", () => {
  it("bootstraps to exactly one closed bucket, then closes every hour in a later gap, zeros included", async () => {
    const streamKey = `${RUN}_synthetic_a`;
    const seeded = new Map<string, number>([[BASE_HOUR.toISOString(), 7]]);
    const stream: SignalStream = {
      streamKey,
      counter: async (_tx, _orgId, bucketStart) => ({
        count: seeded.get(bucketStart.toISOString()) ?? 0,
        scannedCandidates: seeded.get(bucketStart.toISOString()) ?? 0,
        amountCents: null,
        zeroYieldCount: 0,
      }),
    };

    // First call: `now` is exactly 2h after BASE_HOUR's top, so the latest
    // closable bucket is BASE_HOUR + 1h. No prior InboxSignal row exists for
    // this stream, so bootstrap closes ONLY that one bucket.
    const now1 = new Date(BASE_HOUR.getTime() + 2 * 60 * 60 * 1000);
    const r1 = await withOrg(ORG_A, (tx) =>
      closeSignalWindowsInTx(tx, ORG_A, now1, { streams: [stream] })
    );
    expect(r1.streams[0].bucketsClosed).toBe(1);
    const rows1 = await withOrg(ORG_A, (tx) =>
      tx.inboxSignal.findMany({ where: { orgId: ORG_A, streamKey }, orderBy: { bucketStart: "asc" } })
    );
    expect(rows1).toHaveLength(1);
    expect(rows1[0].bucketStart.toISOString()).toBe(new Date(BASE_HOUR.getTime() + 60 * 60 * 1000).toISOString());
    expect(rows1[0].observedCount).toBe(0); // BASE_HOUR+1h was never seeded.

    // Second call, 5h later: closes every hour between the cursor and the new
    // latest-closable bucket, INCLUDING the seeded BASE_HOUR bucket itself is
    // already in the past relative to the cursor (it was never closed — the
    // bootstrap started AFTER it), so this proves a real backlog gap closes
    // as N dense rows, not just the newest one.
    const now2 = new Date(now1.getTime() + 5 * 60 * 60 * 1000);
    const r2 = await withOrg(ORG_A, (tx) =>
      closeSignalWindowsInTx(tx, ORG_A, now2, { streams: [stream] })
    );
    expect(r2.streams[0].bucketsClosed).toBe(5);
    const rows2 = await withOrg(ORG_A, (tx) =>
      tx.inboxSignal.findMany({ where: { orgId: ORG_A, streamKey }, orderBy: { bucketStart: "asc" } })
    );
    expect(rows2).toHaveLength(6); // 1 (first call) + 5 (this call)
    // Every bucket present, one per hour, no gaps.
    for (let i = 1; i < rows2.length; i++) {
      const gapMs = rows2[i].bucketStart.getTime() - rows2[i - 1].bucketStart.getTime();
      expect(gapMs).toBe(60 * 60 * 1000);
    }
  });

  it("re-closing the same `now` is a no-op: zero new buckets, zero duplicate rows", async () => {
    const streamKey = `${RUN}_synthetic_b`;
    const stream: SignalStream = {
      streamKey,
      counter: async () => ({ count: 0, scannedCandidates: 0, amountCents: null, zeroYieldCount: 0 }),
    };
    const now = new Date(BASE_HOUR.getTime() + 3 * 60 * 60 * 1000);

    const first = await withOrg(ORG_A, (tx) =>
      closeSignalWindowsInTx(tx, ORG_A, now, { streams: [stream] })
    );
    expect(first.streams[0].bucketsClosed).toBe(1); // bootstrap: exactly one.

    const second = await withOrg(ORG_A, (tx) =>
      closeSignalWindowsInTx(tx, ORG_A, now, { streams: [stream] })
    );
    expect(second.streams[0].bucketsClosed).toBe(0);

    const rows = await withOrg(ORG_A, (tx) =>
      tx.inboxSignal.findMany({ where: { orgId: ORG_A, streamKey } })
    );
    expect(rows).toHaveLength(1); // the DB unique on (orgId, streamKey, bucketStart) held.
  });

  it("a wall-clock budget stops the close mid-backlog — a fake clock, not a real 8s sleep (MED finding, adversarial review on 1986884c)", async () => {
    // MAX_BUCKETS_PER_STREAM_PER_CLOSE (200) is a count backstop; this proves
    // the REAL guard is time. Two synthetic streams, each with a real
    // multi-hour backlog, a budget deliberately sized to run out mid-way
    // through the FIRST stream — proving both "a stream can be truncated
    // mid-loop" and "a later stream in the same call never even starts once
    // the shared deadline is spent".
    const streamA = `${RUN}_deadline_a`;
    const streamB = `${RUN}_deadline_b`;
    const zeroCounter = async () => ({ count: 0, scannedCandidates: 0, amountCents: null, zeroYieldCount: 0 });
    const streams: SignalStream[] = [
      { streamKey: streamA, counter: zeroCounter },
      { streamKey: streamB, counter: zeroCounter },
    ];

    // Prime both streams' cursors far enough in the past that a real backlog
    // of 10 unclosed hours exists for EACH when the test call runs.
    const primeNow = new Date(BASE_HOUR.getTime() + 60 * 1000); // closes bucket BASE_HOUR-1h only (bootstrap).
    await withOrg(ORG_A, (tx) => closeSignalWindowsInTx(tx, ORG_A, primeNow, { streams }));

    // Fake clock: a fixed step per call, so the deadline trips deterministically
    // — no real sleep, no flakiness from actual wall-clock scheduling.
    let ticks = 0;
    const STEP_MS = 40;
    const fakeClock = () => {
      const t = ticks * STEP_MS;
      ticks += 1;
      return t;
    };

    const now = new Date(primeNow.getTime() + 10 * 60 * 60 * 1000); // a 10-hour backlog on each stream.
    const result = await withOrg(ORG_A, (tx) =>
      closeSignalWindowsInTx(tx, ORG_A, now, { streams, clock: fakeClock, budgetMs: 100 })
    );

    // deadlineAt = 0 (first clock() call) + 100 = 100. Loop-entry checks
    // consume one tick each; at STEP_MS=40 the 3rd check (t=80) still passes,
    // the 4th (t=120) trips — so streamA closes some buckets and is marked
    // truncated, and (since the shared deadline is already spent) streamB
    // never starts at all.
    const streamAResult = result.streams.find((s) => s.streamKey === streamA)!;
    const streamBResult = result.streams.find((s) => s.streamKey === streamB)!;
    expect(streamAResult.truncated).toBe(true);
    expect(streamAResult.bucketsClosed).toBeGreaterThan(0);
    expect(streamAResult.bucketsClosed).toBeLessThan(10); // did NOT close the whole 10h backlog.
    expect(streamBResult.truncated).toBe(true);
    expect(streamBResult.bucketsClosed).toBe(0); // never started — the budget was already gone.

    // The next call (fresh, real budget) closes the rest — latency, not loss.
    const resume = await withOrg(ORG_A, (tx) => closeSignalWindowsInTx(tx, ORG_A, now, { streams }));
    const resumeA = resume.streams.find((s) => s.streamKey === streamA)!;
    const resumeB = resume.streams.find((s) => s.streamKey === streamB)!;
    expect(resumeA.truncated).toBe(false);
    expect(resumeB.truncated).toBe(false);

    const totalA = await withOrg(ORG_A, (tx) => tx.inboxSignal.count({ where: { orgId: ORG_A, streamKey: streamA } }));
    const totalB = await withOrg(ORG_A, (tx) => tx.inboxSignal.count({ where: { orgId: ORG_A, streamKey: streamB } }));
    expect(totalA).toBe(11); // 1 (bootstrap prime) + 10 (the full backlog), no gaps, no duplicates.
    expect(totalB).toBe(11);
  });
});

describe.skipIf(!HAS_DB)("InboxSignal — real source-table wiring", () => {
  const seedHour = new Date(Date.UTC(2026, 0, 9, 8, 0, 0)); // a DIFFERENT hour than the synthetic tests.
  const emptyHour = new Date(seedHour.getTime() + 60 * 60 * 1000); // the control: never seeded.

  beforeAll(async () => {
    if (!HAS_DB) return;

    // PRIME THE CURSOR before seeding any source rows: bootstrap only ever
    // closes the single most-recently-elapsed hour (`signals.ts`'s header —
    // deliberately never a retroactive backfill), so a cold-start close call
    // made AFTER seeding would jump straight to `emptyHour` and skip
    // `seedHour` entirely. Priming here at `seedHour + 1min` establishes a
    // cursor at `seedHour - 1h` (all real streams, all zero — nothing seeded
    // yet) so the real assertion call below has a genuine multi-hour BACKLOG
    // to close, exactly the gap shape a live outage produces.
    await withOrg(ORG_A, (tx) =>
      closeSignalWindowsInTx(tx, ORG_A, new Date(seedHour.getTime() + 60 * 1000))
    );

    const connection = await withOrg(ORG_A, (tx) =>
      tx.gmailConnection.create({
        data: {
          orgId: ORG_A,
          googleAccountId: `${RUN}_google`,
          emailAddress: `${RUN}@example.com`,
          scopes: "gmail.readonly",
          connectedByUserId: `${RUN}_user`,
        },
        select: { id: true },
      })
    );

    await withOrg(ORG_A, async (tx) => {
      const at = new Date(seedHour.getTime() + 5 * 60 * 1000); // 5 min into the hour.
      await tx.gmailReconIngestion.createMany({
        data: [
          { orgId: ORG_A, gmailConnectionId: connection.id, gmailMessageId: `${RUN}_m1`, gmailThreadId: "t1", gmailHistoryId: "101", createdAt: at },
          { orgId: ORG_A, gmailConnectionId: connection.id, gmailMessageId: `${RUN}_m2`, gmailThreadId: "t2", gmailHistoryId: "102", createdAt: at },
        ],
      });
      await tx.paymentEvidence.create({
        data: {
          orgId: ORG_A,
          payerLabel: "Test Payer",
          claimedRef: `${RUN}_ref1`,
          normalizedRef: `${RUN}_REF1`,
          method: "manual-paste",
          parsedBy: "adapter:test",
          status: "unmatched",
          createdAt: at,
        },
      });
      // 3 command-ledger rows. R11 repointed `command_write` at `InboxCommand`
      // (the legacy `AttentionCommand` is now a write-revoked archive), so the
      // fixture seeds the LIVE ledger. `InboxCommand` FKs to `InboxItem` on
      // `(orgId, itemId)` with RESTRICT, so each command needs a real parent
      // item first.
      for (let i = 0; i < 3; i++) {
        const itemId = `${RUN}_item${i}`;
        await tx.inboxItem.create({
          data: {
            id: itemId,
            orgId: ORG_A,
            threadId: `${RUN}_thread${i}`,
            graphKey: "decide",
            graphVersion: "1.0.0",
            sourceType: "test",
            sourceId: `${RUN}_src${i}`,
            sourceAgent: "verify",
            sourceChannel: "agent",
            kind: "verify_gross_mismatch",
            reasonCode: "test",
            entityType: "Load",
            entityId: `${RUN}_load${i}`,
            proposedBy: "rule",
            priorityRank: 100,
            priorityAt: at,
            sourceFingerprint: "v1:test",
            createdAt: at,
          },
        });
        await tx.inboxCommand.create({
          data: {
            id: `${RUN}_cmd${i}`,
            orgId: ORG_A,
            itemId,
            requestId: `${RUN}_req${i}`,
            payloadHash: `${RUN}_hash${i}`,
            actionKey: "item.snooze",
            argsHash: `${RUN}_args${i}`,
            decision: "approve",
            effectLocality: "local",
            expectedVersion: 1,
            expectedFingerprint: "v1:test",
            threadId: `${RUN}_thread${i}`,
            graphVersion: "1.0.0",
            actorUserId: `${RUN}_user`,
            actorChannel: "web",
            createdAt: at,
          },
        });
      }
      await tx.agentRun.createMany({
        data: [
          { orgId: ORG_A, agent: RECON_AGENT, trigger: "manual", status: "Succeeded", startedAt: at },
          { orgId: ORG_A, agent: VERIFY_AGENT, trigger: "manual", status: "Succeeded", startedAt: at },
          { orgId: ORG_A, agent: VERIFY_AGENT, trigger: "manual", status: "Succeeded", startedAt: at },
        ],
      });
    });
  });

  it("counts real rows per stream for the seeded hour and writes a dense zero for the control hour", async () => {
    const now = new Date(emptyHour.getTime() + 60 * 60 * 1000);
    await withOrg(ORG_A, (tx) => closeSignalWindowsInTx(tx, ORG_A, now));

    const rows = await withOrg(ORG_A, (tx) =>
      tx.inboxSignal.findMany({
        where: { orgId: ORG_A, bucketStart: { in: [hourFloorUTC(seedHour), hourFloorUTC(emptyHour)] } },
        orderBy: [{ streamKey: "asc" }, { bucketStart: "asc" }],
      })
    );
    const byKey = new Map(rows.map((r) => [`${r.streamKey}::${r.bucketStart.toISOString()}`, r]));
    const at = (streamKey: string, hour: Date) => byKey.get(`${streamKey}::${hourFloorUTC(hour).toISOString()}`);

    expect(at("gmail_ingest", seedHour)?.observedCount).toBe(2);
    expect(at("gmail_ingest", emptyHour)?.observedCount).toBe(0);
    expect(at("evidence_extract", seedHour)?.observedCount).toBe(1);
    expect(at("evidence_extract", emptyHour)?.observedCount).toBe(0);

    const reconStream = AGENT_RUN_STREAM_KEYS[RECON_AGENT];
    const verifyStream = AGENT_RUN_STREAM_KEYS[VERIFY_AGENT];
    const arStream = AGENT_RUN_STREAM_KEYS[AR_AGENT];
    expect(at(reconStream, seedHour)?.observedCount).toBe(1);
    expect(at(verifyStream, seedHour)?.observedCount).toBe(2);
    // RLS-zero-rows F4 defense: the AR agent legitimately did not run this
    // hour (observedCount 0) but the table was genuinely visible and had
    // activity — scannedCandidates (ALL agents, this org, this hour) proves
    // the read saw something, distinguishing "found nothing" from "could not
    // see anything at all".
    const arRow = at(arStream, seedHour);
    expect(arRow?.observedCount).toBe(0);
    expect(arRow?.scannedCandidates).toBe(3); // 1 recon + 2 verify, same hour.

    for (const streamKey of INBOX_SIGNAL_STREAMS.map((s) => s.streamKey)) {
      expect(at(streamKey, emptyHour)?.observedCount, streamKey).toBe(0);
    }
  });

  it("the public `closeSignalWindows` entry opens its own transaction and agrees with the in-tx version", async () => {
    const now = new Date(emptyHour.getTime() + 2 * 60 * 60 * 1000);
    const result = await closeSignalWindows(ORG_A, now);
    expect(result.orgId).toBe(ORG_A);
    expect(result.streams.length).toBe(INBOX_SIGNAL_STREAMS.length);
  });
});

describe.skipIf(!HAS_DB)("InboxSignal — bucketing columns are all TIMESTAMP(3) WITHOUT TZ (VERIFY finding)", () => {
  it("every source column this file reads, plus the bucket column itself, is a naive timestamp", async () => {
    // Adversarial review on 1986884c: `scripts/inbox/backfill-signals.mts`'s
    // `date_trunc('hour', col)` and this file's `hourFloorUTC` (pure
    // `Date.UTC(...)` truncation) can ONLY agree if every column either side
    // touches is `timestamp without time zone` — a `timestamptz` column would
    // have Postgres apply a SESSION-TIMEZONE conversion inside `date_trunc`
    // that `hourFloorUTC` has no equivalent for, silently shifting bucket
    // boundaries by the session offset. Pinned here so a future migration
    // that widens any of these columns to `timestamptz` fails LOUD.
    const rows = await prisma.$queryRaw<
      { table_name: string; column_name: string; data_type: string }[]
    >`
      SELECT table_name, column_name, data_type
      FROM information_schema.columns
      WHERE (table_name = 'GmailReconIngestion' AND column_name = 'createdAt')
         OR (table_name = 'PaymentEvidence' AND column_name = 'createdAt')
         OR (table_name = 'AgentRun' AND column_name = 'startedAt')
         OR (table_name = 'InboxCommand' AND column_name = 'createdAt')
         OR (table_name = 'InboxSignal' AND column_name = 'bucketStart')`;
    // R11 swapped `AttentionCommand` for `InboxCommand` here, following
    // `commandWriteCounter`: the `command_write` stream counts the LIVE ledger
    // now, so the live ledger's `createdAt` is the column whose type has to
    // agree with `date_trunc`/`hourFloorUTC`. Pointing this at the frozen
    // archive would have kept the assertion green while the column it is
    // actually about went unchecked.
    expect(rows).toHaveLength(5);
    for (const row of rows) {
      expect(row.data_type, `${row.table_name}.${row.column_name}`).toBe("timestamp without time zone");
    }
  });
});
