import "server-only";

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";

// This suite measures graph/checkpoint behavior, not deployment capability
// alarms. Make that orthogonal input deterministic so a developer's local
// OpenRouter configuration cannot change the asserted graph counters.
vi.mock("@/lib/ai/openrouter", () => ({
  isOpenRouterDocumentConfigured: () => true,
}));
import { withOrg } from "../../with-org";
import { runEngineGraph, engineGraphCounters } from "./engine-graph";
import { runSweepGraph, sweepGraphThreadId } from "./sweep";
import { runWatchGraph } from "./watch";
import { drainOrphanedGraphThreads } from "./drain";
import { startDecideThread } from "./decide";
import { reapGraphCheckpoints } from "./retention";
import {
  SWEEP_GRAPH,
  decideThreadId,
  sweepThreadId,
  watchThreadId,
} from "./graph-ids";
import {
  HAS_DB,
  ORG_A,
  ORG_B,
  RUN,
  agentRunRow,
  auditActionsFor,
  closeFixture,
  entryLatch,
  resolveItem,
  seedAgentRun,
  seedItem,
  seedOrgs,
  seedRawCheckpoint,
  threadRowCounts,
} from "./graphs.db.fixture";

/**
 * R10 — the four production graphs, measured against real Postgres.
 *
 * The kill-mid-interrupt gate lives in its own file (`decide-kill.db.test.ts`)
 * because it needs the executor's module mocked; everything else is here.
 *
 * EVERY INVOCATION GOES THROUGH `invokeGraphDurably` by construction — the four
 * entry points under test are the only ways production reaches a graph, and each
 * one calls it. Nothing here invokes a compiled graph directly.
 */

const NOW = new Date("2026-08-19T12:00:00.000Z");

beforeAll(async () => {
  if (!HAS_DB) return;
  await seedOrgs();
});

afterAll(async () => {
  if (!HAS_DB) return;
  await closeFixture();
});

describe.skipIf(!HAS_DB)("sweep@v1 — checkpointed resume of a budget-exhausted run", () => {
  it("resumes the SAME thread and does NOT re-execute the completed node", async () => {
    const graphKey = "recon-sweep";
    const thread = sweepGraphThreadId(ORG_A, graphKey, NOW);
    const agentRunId = await seedAgentRun(ORG_A, graphKey, NOW);

    // ── PASS 1: the engine hangs; the tick's budget expires and it walks away.
    // This is `tick.ts` rule 3 verbatim: a promise cannot be cancelled, so the
    // tick STOPS WAITING and the engine keeps running. Nothing about this run
    // ever returns.
    const firstToken = `${RUN}-sweep-1`;
    const latch = entryLatch();
    let releaseEngine!: () => void;
    const hung = new Promise<Record<string, number>>((resolve) => {
      releaseEngine = () => resolve({ abandoned: 1 });
    });
    const abandoned = runSweepGraph({
      orgId: ORG_A,
      engineGraphKey: graphKey,
      now: NOW,
      timeboxMs: 30_000,
      agentRunId,
      runToken: firstToken,
      engine: () => {
        latch.enter();
        return hung;
      },
    });
    // Deterministic, not a sleep: the engine node has demonstrably STARTED,
    // which means the `bind` node before it demonstrably FINISHED.
    await latch.entered;

    const first = engineGraphCounters(firstToken);
    // FALSIFICATION OF THE WITNESS ITSELF. If these were 0 the resume assertions
    // below would be vacuous — a counter that never counts "proves" anything.
    expect(first.bind, "pass 1 executed bind").toBe(1);
    expect(first.run, "pass 1 entered the engine node").toBe(1);

    // The `bind` node's work is already durable, not merely remembered.
    const run1 = await agentRunRow(ORG_A, agentRunId);
    expect(run1.threadId, "the AgentRun row carries this thread").toBe(thread);
    const afterBind = await threadRowCounts(ORG_A, thread);
    expect(afterBind.checkpoints, "the superstep before the engine is checkpointed").toBeGreaterThan(0);

    // ── PASS 2: the next tick. A FRESH compiled graph, a FRESH saver and a run
    // token whose counters start at zero — everything this pass knows, it read
    // out of Postgres.
    // The next tick claims the schedule again and opens its OWN `AgentRun` row.
    const secondToken = `${RUN}-sweep-2`;
    const resumeRunId = await seedAgentRun(ORG_A, graphKey, NOW);
    expect(engineGraphCounters(secondToken)).toEqual({ bind: 0, run: 0 });
    const resumed = await runSweepGraph({
      orgId: ORG_A,
      engineGraphKey: graphKey,
      now: NOW,
      timeboxMs: 30_000,
      agentRunId: resumeRunId,
      runToken: secondToken,
      engine: async () => ({ matched: 7, created: 2 }),
    });

    expect(resumed.resumed, "pass 2 continued the thread rather than starting one").toBe(true);
    expect(resumed.threadId, "the SAME thread — the sweep day is the identity").toBe(thread);
    expect(resumed.ran).toBe(true);
    expect(resumed.summary).toEqual({ matched: 7, created: 2 });

    const second = engineGraphCounters(secondToken);
    // THE CLAIM: the completed node was NOT re-executed. Its output came out of
    // the checkpoint; only the unfinished node ran again.
    expect(second.bind, "bind did NOT re-run — it came from the checkpoint").toBe(0);
    expect(second.run, "the engine node re-ran from its top").toBe(1);

    // …AND THE RESUMING TICK'S OWN TELEMETRY ROW STILL NAMES THE THREAD (R10
    // review, LOW). `bind` is the node that stamps, and it demonstrably did NOT
    // run (counter above), so without the runner's own stamp on the resume path
    // this brand-new `AgentRun` row would keep `threadId: null` — the one run
    // that most needs joining to its thread would be the one that cannot be.
    expect((await agentRunRow(ORG_A, resumeRunId)).threadId).toBe(thread);

    releaseEngine();
    await abandoned.catch(() => {
      /* the abandoned run is allowed to finish or fail; nothing depends on it */
    });
  }, 60_000);

  it("a fresh thread runs BOTH nodes (the falsification of the resume above)", async () => {
    const token = `${RUN}-sweep-fresh`;
    const outcome = await runSweepGraph({
      orgId: ORG_A,
      engineGraphKey: "verify-sweep",
      now: NOW,
      timeboxMs: 30_000,
      agentRunId: null,
      runToken: token,
      engine: async () => ({ created: 1 }),
    });
    expect(outcome.resumed, "nothing to resume on a thread that did not exist").toBe(false);
    expect(engineGraphCounters(token)).toEqual({ bind: 1, run: 1 });
    // A null agentRunId binds nothing and is NOT an error: `startAgentRun`
    // returns null rather than throwing, and a run must never be lost because
    // telemetry could not be written.
    expect(outcome.ran).toBe(true);
  }, 30_000);
});

describe.skipIf(!HAS_DB)("the saver's cross-org tripwire, from a production entry point", () => {
  it("refuses an invoke whose thread belongs to another org, and accepts the matching pair", async () => {
    const foreignThread = sweepThreadId(ORG_B, "recon-sweep", NOW);
    let ranForForeign = false;
    await expect(
      runEngineGraph(
        {
          identity: SWEEP_GRAPH,
          run: async () => {
            ranForForeign = true;
            return { ok: 1 };
          },
        },
        {
          orgId: ORG_A,
          threadId: foreignThread,
          now: NOW,
          timeboxMs: 1_000,
          agentRunId: null,
        }
      )
    ).rejects.toThrow(/thread_id org prefix .* does not match the scoped org/);
    // It refused BEFORE any node body ran — the tripwire fires on the first
    // checkpoint read, not after the work.
    expect(ranForForeign, "no node body executed under the mismatched pair").toBe(false);

    // FALSIFICATION: the same call with a matching pair succeeds, so the
    // rejection above is the tripwire and not a broken harness.
    const ok = await runEngineGraph(
      { identity: SWEEP_GRAPH, run: async () => ({ ok: 1 }) },
      {
        orgId: ORG_B,
        threadId: foreignThread,
        now: NOW,
        timeboxMs: 1_000,
        agentRunId: null,
      }
    );
    expect(ok.ran).toBe(true);
  }, 30_000);
});

describe.skipIf(!HAS_DB)("watch@v1 — close the windows, then evaluate", () => {
  it("closes signal windows and writes dense buckets", async () => {
    const before = await withOrg(ORG_A, (tx) => tx.inboxSignal.count({ where: { orgId: ORG_A } }));
    expect(before).toBe(0);

    const first = await runWatchGraph({ orgId: ORG_A, now: NOW });
    expect(first.bucketsClosed, "the bootstrap closes one bucket per stream").toBeGreaterThan(0);
    const afterFirst = await withOrg(ORG_A, (tx) =>
      tx.inboxSignal.count({ where: { orgId: ORG_A } })
    );
    expect(afterFirst).toBe(first.bucketsClosed);

    // A later pass on the SAME day thread closes the newly elapsed hours: the
    // per-day thread is re-invoked, not exhausted, by a second run.
    const later = new Date(NOW.getTime() + 3 * 60 * 60 * 1000);
    const second = await runWatchGraph({ orgId: ORG_A, now: later });
    expect(second.bucketsClosed, "the next pass closes the hours that elapsed").toBeGreaterThan(0);
    expect(second.threadId, "same watch day, same thread").toBe(first.threadId);

    // A brand-new org must never be paged for having no history
    // (INBOX_CONTRACT §8 — the sampleDays floor and the org-age floor).
    expect(first.fired).toBe(0);
    expect(second.fired).toBe(0);
  }, 60_000);
});

describe.skipIf(!HAS_DB)("the drain — supersede what can never be resumed, and NOTHING else", () => {
  it("supersedes a version-skewed thread and LEAVES a live one alone", async () => {
    const liveItemId = await seedItem(ORG_A, { proposedActionKey: "item.snooze" });
    const liveThread = decideThreadId(ORG_A, liveItemId);
    const started = await startDecideThread(ORG_A, liveItemId, NOW);
    expect(started.awaitingDecision, "the live thread is suspended on its interrupt").toBe(true);
    const liveBefore = await threadRowCounts(ORG_A, liveThread);
    expect(liveBefore.checkpoints).toBeGreaterThan(0);

    // A thread a PREVIOUS graph version wrote. The current saver cannot read it
    // (its version pin refuses the thread outright), so nothing else ever will.
    const skewedThread = `v0.9.0|org:${ORG_A}|g:decide|k:item:${liveItemId}`;
    await seedRawCheckpoint({
      orgId: ORG_A,
      threadId: skewedThread,
      graphKey: "decide",
      graphVersion: "0.9.0",
    });

    const result = await drainOrphanedGraphThreads(ORG_A, { budgetMs: 30_000 });
    const reasons = new Map(result.superseded.map((s) => [s.threadId, s.reason]));
    expect(reasons.get(skewedThread)).toBe("version_skew");
    expect(await threadRowCounts(ORG_A, skewedThread)).toEqual({ checkpoints: 0, writes: 0 });
    expect(await auditActionsFor(ORG_A, skewedThread)).toContain(
      "inbox.graph_thread.superseded"
    );

    // FALSIFICATION: the drain is not simply deleting everything it walks. The
    // live thread was EXAMINED and left intact.
    expect(result.examined).toBeGreaterThan(1);
    expect(reasons.has(liveThread), "a live decide thread is not superseded").toBe(false);
    expect(await threadRowCounts(ORG_A, liveThread)).toEqual(liveBefore);
  }, 60_000);

  it("supersedes a decide thread whose item has since settled", async () => {
    const itemId = await seedItem(ORG_A, { proposedActionKey: "item.snooze" });
    const thread = decideThreadId(ORG_A, itemId);
    await startDecideThread(ORG_A, itemId, NOW);
    expect((await threadRowCounts(ORG_A, thread)).checkpoints).toBeGreaterThan(0);

    await resolveItem(ORG_A, itemId, NOW);

    const result = await drainOrphanedGraphThreads(ORG_A, { budgetMs: 30_000 });
    const entry = result.superseded.find((s) => s.threadId === thread);
    expect(entry?.reason).toBe("item_settled");
    expect(entry?.checkpointsDeleted).toBeGreaterThan(0);
    expect(await threadRowCounts(ORG_A, thread)).toEqual({ checkpoints: 0, writes: 0 });
  }, 60_000);

  it("checkpoint retention reaps expired DAY threads and leaves a live decide thread", async () => {
    // The gap the R10 review found: two modules referred checkpoint deletion to
    // the retention cron and the cron had no such code, so the table grew
    // without limit — and a table full of dead day-threads saturates the drain's
    // own candidate ceiling until it can never reach a decide thread again.
    const liveItemId = await seedItem(ORG_B, { proposedActionKey: "item.snooze" });
    const liveThread = decideThreadId(ORG_B, liveItemId);
    await startDecideThread(ORG_B, liveItemId, NOW);
    const liveBefore = await threadRowCounts(ORG_B, liveThread);
    expect(liveBefore.checkpoints).toBeGreaterThan(0);

    // Yesterday's sweep/watch day-threads, written directly so their age
    // is a fact of the fixture rather than of the clock.
    const staleThreads = [
      sweepThreadId(ORG_B, "recon-sweep", NOW),
      watchThreadId(ORG_B, NOW),
    ];
    for (const threadId of staleThreads) {
      await seedRawCheckpoint({
        orgId: ORG_B,
        threadId,
        graphKey: threadId.split("|g:")[1].split("|")[0],
        graphVersion: "1.0.0",
      });
    }

    // `dayScopedRetentionDays: 0` makes every day-thread already expired without
    // fabricating 14-day-old rows; `decideRetentionDays` stays long, which is
    // the whole point of there being two windows.
    const reaped = await reapGraphCheckpoints(ORG_B, new Date(Date.now() + 1_000), {
      dayScopedRetentionDays: 0,
      decideRetentionDays: 90,
      budgetMs: 30_000,
    });

    const reapedIds = reaped.reaped.map((r) => r.threadId);
    for (const threadId of staleThreads) {
      expect(reapedIds, `expired day thread reaped: ${threadId}`).toContain(threadId);
      expect(await threadRowCounts(ORG_B, threadId)).toEqual({ checkpoints: 0, writes: 0 });
    }
    // FALSIFICATION: it is not simply deleting everything it walks. The decide
    // thread was examined under the LONGER window and left byte-identical.
    expect(reaped.threadsExamined).toBeGreaterThan(staleThreads.length);
    expect(reapedIds, "a live decide thread survives the day-scoped window").not.toContain(
      liveThread
    );
    expect(await threadRowCounts(ORG_B, liveThread)).toEqual(liveBefore);
  }, 60_000);

  it("checkpoint retention stops on its budget and reports it", async () => {
    const result = await reapGraphCheckpoints(ORG_B, NOW, { budgetMs: 0, clock: () => 1_000 });
    expect(result.threadsExamined).toBe(0);
    expect(result.threadsReaped).toBe(0);
    expect(result.truncated).toBe(true);
  }, 30_000);

  it("stops on its budget rather than stealing the tick's remaining tenants", async () => {
    // A clock that is already past the deadline on the first check: the walk
    // must examine NOTHING and report itself truncated, never run to completion
    // on a budget it has already spent.
    const result = await drainOrphanedGraphThreads(ORG_A, {
      budgetMs: 0,
      clock: () => 1_000,
    });
    expect(result.examined).toBe(0);
    expect(result.superseded).toEqual([]);
    expect(result.truncated).toBe(true);
  }, 30_000);
});
