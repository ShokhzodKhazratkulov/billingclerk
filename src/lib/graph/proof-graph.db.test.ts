import "server-only";

import { describe, it, expect, beforeAll } from "vitest";
import { Command } from "@langchain/langgraph";
import prisma from "../db";
import { withOrg } from "../with-org";
import { invokeGraphDurably } from "./invoke";
import { compileProofGraph, proofSideEffects, proofThreadId } from "./proof-graph";

/**
 * THE FIVE LOAD-BEARING ASSUMPTIONS, MEASURED — plus I-0.
 *
 * The revised plan carries these forward as UNVERIFIED: *"every LangGraph API
 * claim (interrupt/Command/`BaseCheckpointSaver` method set/`configurable`
 * passthrough) is untested … R9 exists to prove them, and nothing before R9
 * depends on them."* Each `it` below is one of those claims, run against real
 * Postgres through `PrismaCheckpointSaver`.
 *
 * EVERY INVOCATION GOES THROUGH `invokeGraphDurably`, which pins
 * `durability: "sync"`. The library default is `"async"`, under which the loop
 * advances past a superstep whose checkpoint write is still in flight; a proof
 * that state survives a process death cannot be built on "it was probably
 * written by now". Running the proofs through the same helper production will
 * use also means the helper itself is exercised against a real graph, not only
 * against the spy in `invoke.test.ts`.
 *
 * The counters are process-local (see `proof-graph.ts`), so a fresh instance
 * starting at zero is itself part of the I-0 proof: whatever the resumed run
 * knows, it read out of the database.
 */

const HAS_DB = !!process.env.DATABASE_URL;
const RUN = `graphproof${Date.now()}${Math.floor(Math.random() * 1e6)}`;
const ORG = `${RUN}a`;
const V1 = "1.0.0";

beforeAll(async () => {
  if (!HAS_DB) return;
  await prisma.organization.create({ data: { id: ORG, name: `Graph R9 proof ${ORG}` } });
});

/** No `durability` here on purpose — `invokeGraphDurably` is what supplies it. */
function runConfig(threadId: string, runId: string) {
  return { configurable: { orgId: ORG, thread_id: threadId, proofRunId: runId } };
}

describe.skipIf(!HAS_DB)("proof graph — the assumptions R9 exists to prove", () => {
  it("(b)+(a)+(d) interrupt suspends, Command resumes, the node re-runs from its top", async () => {
    const runId = `${RUN}-abd`;
    const thread = proofThreadId(ORG, V1, "abd");
    const { graph } = compileProofGraph(V1);
    const effects = proofSideEffects(runId);

    // ── (b) first half: interrupt() SUSPENDS the run ────────────────────────
    const suspended = await invokeGraphDurably(graph, {}, runConfig(thread, runId));
    expect(effects.prepare, "prepare ran once").toBe(1);
    expect(effects.gateEnter, "gate body entered once").toBe(1);
    expect(effects.gateResumed, "gate never got past interrupt()").toBe(0);
    expect(effects.finish, "the run stopped before finish").toBe(0);
    // The interrupt surfaces on the returned state, carrying OUR payload.
    const raised = (suspended as Record<string, unknown>).__interrupt__ as
      | { value: { question: string } }[]
      | undefined;
    expect(raised?.[0]?.value).toEqual({ question: "proof-graph: approve?" });
    expect(suspended.approval, "no decision has been made yet").toBeNull();

    // ── (b) second half + (a) ───────────────────────────────────────────────
    const finished = await invokeGraphDurably(
      graph,
      new Command({ resume: "approved-by-owner" }),
      runConfig(thread, runId)
    );
    // (b): the resume VALUE is what interrupt() returned inside the node.
    expect(finished.approval).toBe("approved-by-owner");
    expect(finished.trail).toEqual(["prepare", "gate:approved-by-owner", "finish"]);
    // (a): THE ONE THAT MATTERS. `gate` ran a SECOND time from its top — every
    // statement before its interrupt() executed again — while `prepare`, whose
    // result came out of the checkpoint, did NOT re-run. Any production node
    // that moves money before asking for approval would move it twice.
    expect(effects.gateEnter, "gate re-entered from its top on resume").toBe(2);
    expect(effects.gateResumed, "gate continued past interrupt() exactly once").toBe(1);
    expect(effects.prepare, "prepare did NOT re-run").toBe(1);
    expect(effects.finish).toBe(1);
    // (d): a non-LangGraph `configurable` key reached a node body untouched.
    // (`proofRunId` proves the same thing by construction — every node throws
    // without it — but orgId is the one the production graphs will depend on.)
    expect(finished.orgIdSeenInNode).toBe(ORG);
  });

  it("(c) state is persisted through the saver between steps, on a real database", async () => {
    const runId = `${RUN}-c`;
    const thread = proofThreadId(ORG, V1, "c");
    const { graph, saver } = compileProofGraph(V1);

    const before = await withOrg(ORG, (tx) =>
      tx.inboxCheckpoint.count({ where: { orgId: ORG, threadId: thread } })
    );
    expect(before).toBe(0);

    await invokeGraphDurably(graph, {}, runConfig(thread, runId));

    const after = await withOrg(ORG, async (tx) => ({
      checkpoints: await tx.inboxCheckpoint.count({ where: { orgId: ORG, threadId: thread } }),
      writes: await tx.inboxCheckpointWrite.findMany({
        where: { orgId: ORG, threadId: thread },
        select: { channel: true },
      }),
      graphKeys: await tx.inboxCheckpoint.findMany({
        where: { orgId: ORG, threadId: thread },
        select: { graphKey: true, graphVersion: true },
        distinct: ["graphKey", "graphVersion"],
      }),
    }));
    expect(after.checkpoints).toBeGreaterThan(0);
    // The suspension itself is a durable row, not just an in-memory throw.
    expect(after.writes.map((w) => w.channel)).toContain("__interrupt__");
    // Every row carries the pin the saver was constructed with.
    expect(after.graphKeys).toEqual([{ graphKey: "proof", graphVersion: V1 }]);

    // And the saver reads its own writing back: the mid-run state is legible.
    const tuple = await saver.getTuple({ configurable: { orgId: ORG, thread_id: thread } });
    expect((tuple?.checkpoint.channel_values as { trail?: string[] })?.trail).toEqual(["prepare"]);
  });

  it("(e) a v2 thread key never finds v1 state", async () => {
    const thread1 = proofThreadId(ORG, V1, "versioned");
    const thread2 = proofThreadId(ORG, "2.0.0", "versioned");
    expect(thread2).not.toBe(thread1);

    const v1 = compileProofGraph(V1);
    await invokeGraphDurably(v1.graph, {}, runConfig(thread1, `${RUN}-e1`));
    const v1Rows = await withOrg(ORG, (tx) =>
      tx.inboxCheckpoint.count({ where: { orgId: ORG, threadId: thread1 } })
    );
    expect(v1Rows).toBeGreaterThan(0);

    // A v2 graph on the SAME scope key starts from nothing: no checkpoint, and
    // its first node runs again rather than resuming a v1 deliberation.
    const v2 = compileProofGraph("2.0.0");
    expect(
      await v2.saver.getTuple({ configurable: { orgId: ORG, thread_id: thread2 } })
    ).toBeUndefined();
    const runId2 = `${RUN}-e2`;
    await invokeGraphDurably(v2.graph, {}, runConfig(thread2, runId2));
    expect(proofSideEffects(runId2).prepare, "v2 re-ran prepare from scratch").toBe(1);
    // v1's rows are untouched and still under v1's thread id.
    expect(
      await withOrg(ORG, (tx) =>
        tx.inboxCheckpoint.count({ where: { orgId: ORG, threadId: thread1 } })
      )
    ).toBe(v1Rows);
  });

  it("I-0: a run killed mid-interrupt is resumed by a FRESH graph + saver, losing nothing", async () => {
    const thread = proofThreadId(ORG, V1, "i0");

    // ── Instance 1: run to the interrupt, then ABANDON it. ──────────────────
    const firstRunId = `${RUN}-i0-first`;
    {
      const { graph } = compileProofGraph(V1);
      await invokeGraphDurably(graph, {}, runConfig(thread, firstRunId));
      expect(proofSideEffects(firstRunId).gateEnter).toBe(1);
      expect(proofSideEffects(firstRunId).gateResumed).toBe(0);
    }
    // Nothing from instance 1 is referenced again: no graph object, no saver, no
    // in-memory state. All that survives is what reached Postgres.

    // ── Instance 2: a new compiled graph, a new saver, and a run id whose
    //    counters start at ZERO. Anything it knows, it read from the database. ─
    const secondRunId = `${RUN}-i0-second`;
    const secondEffects = proofSideEffects(secondRunId);
    expect(secondEffects, "the second instance starts with no memory of the first").toEqual({
      prepare: 0,
      gateEnter: 0,
      gateResumed: 0,
      finish: 0,
    });
    const { graph: resumedGraph } = compileProofGraph(V1);
    const finished = await invokeGraphDurably(
      resumedGraph,
      new Command({ resume: "approved-after-restart" }),
      runConfig(thread, secondRunId)
    );

    // NOTHING IS LOST: the pre-interrupt trail entry was reconstructed from the
    // checkpoint (this process never executed `prepare` for this run id), and
    // the resume value landed exactly where the first instance suspended.
    expect(finished.trail).toEqual(["prepare", "gate:approved-after-restart", "finish"]);
    expect(finished.approval).toBe("approved-after-restart");
    expect(secondEffects.prepare, "prepare came from the checkpoint, not from a re-run").toBe(0);
    expect(secondEffects.gateEnter, "the gate node re-ran from its top in the new instance").toBe(1);
    expect(secondEffects.gateResumed).toBe(1);
    expect(secondEffects.finish).toBe(1);

    // ⚠️ SCOPE OF THIS PROOF, STATED HONESTLY. This is a fresh graph + fresh
    // saver inside ONE OS process; it is not a killed and restarted process. It
    // proves that no in-process graph state is required to resume — which is the
    // property the checkpoint saver is responsible for — and it does NOT prove
    // anything about connection or module state surviving a real crash. It also
    // proves nothing about EXACTLY-ONCE: per docs/INBOX_CONTRACT.md §0 the
    // checkpointer has no idempotency key, and the `gate` re-entry above is the
    // measured evidence that it cannot have one.
  });
});
