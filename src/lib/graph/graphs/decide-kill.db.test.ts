import "server-only";

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { withOrg } from "../../with-org";

/**
 * ============================================================================
 * THE R10 GATE — kill a decide thread mid-interrupt and prove the money is
 * untouched by its absence.
 * ============================================================================
 *
 * The claim under test is `decide.ts`'s effect-first resume law, stated as a
 * falsifiable property: **an item whose graph thread is suspended, and whose
 * graph cannot be resumed at all, is STILL fully decidable — the money commits,
 * the receipt commits, the observation settles the item — and the dead thread is
 * then superseded by the drain.**
 *
 * WHY THE MODULE IS MOCKED RATHER THAN THE DATABASE BROKEN. "The graph is
 * absent" has to mean something precise and reachable. The seam that decides it
 * is one call — `executor-local.ts`'s post-settle `resumeDecideThread` — so the
 * honest way to make the graph absent is to make exactly that call fail, the way
 * an unreachable checkpoint store, a version-skewed deploy or a killed process
 * would. The mock DELEGATES to the real implementation in the second test, so
 * the same file also proves the wiring works when it is not sabotaged; a mock
 * that only ever throws would leave "does the resume ever run?" unmeasured.
 */

const control = vi.hoisted(() => ({
  mode: "throw" as "throw" | "delegate",
  calls: 0,
  lastCommandId: null as string | null,
  lastOutcome: null as string | null,
  /** `Financials.paidAmountCents` READ AT THE MOMENT THE GRAPH IS TOLD. This is
   *  the direct measurement of "money commits BEFORE the graph learns". */
  paidAtResumeTime: undefined as number | null | undefined,
  resumed: null as boolean | null,
  financialsId: null as string | null,
  orgId: null as string | null,
}));

vi.mock("@/lib/graph/graphs/decide", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./decide")>();
  return {
    ...actual,
    resumeDecideThread: async (input: Parameters<typeof actual.resumeDecideThread>[0]) => {
      control.calls += 1;
      control.lastCommandId = input.commandId;
      control.lastOutcome = input.outcome;
      if (control.orgId && control.financialsId) {
        const { withOrg: scoped } = await import("@/lib/with-org");
        const row = await scoped(control.orgId, (tx) =>
          tx.financials.findFirst({
            where: { orgId: control.orgId!, id: control.financialsId! },
            select: { paidAmountCents: true },
          })
        );
        control.paidAtResumeTime = row?.paidAmountCents ?? null;
      }
      if (control.mode === "throw") {
        throw new Error("graph absent: the checkpoint store is unreachable");
      }
      const result = await actual.resumeDecideThread(input);
      control.resumed = result.resumed;
      return result;
    },
  };
});

const { startDecideThread } = await import("@/lib/graph/graphs/decide");
const { drainOrphanedGraphThreads } = await import("@/lib/graph/graphs/drain");
const { decideThreadId } = await import("@/lib/graph/graphs/graph-ids");
const {
  HAS_DB,
  NOW,
  ORG_ID,
  act,
  closeFixture,
  commandsForItem,
  fakeResolve,
  financialsRow,
  itemRow,
  makeMoneyHandler,
  openFixture,
  seedItem,
  MONEY_ACTION_ID,
} = await import("@/lib/inbox/executor.db.fixture");

const money = makeMoneyHandler();
const options = { resolve: fakeResolve([{ definition: money.definition, handler: money.handler }]) };

function threadRows(threadId: string) {
  return withOrg(ORG_ID, async (tx) => ({
    checkpoints: await tx.inboxCheckpoint.count({ where: { orgId: ORG_ID, threadId } }),
    writes: await tx.inboxCheckpointWrite.count({ where: { orgId: ORG_ID, threadId } }),
  }));
}

/** Point the item at a REAL catalog action so `propose` has something to ask
 *  about. It does not touch `sourceFingerprint`, so the executor's CAS is
 *  unaffected — the proposal and the executed action are independent by design
 *  (the graph proposes; only the executor disposes). */
function proposeAction(itemId: string, actionKey: string) {
  return withOrg(ORG_ID, (tx) =>
    tx.inboxItem.updateMany({
      where: { orgId: ORG_ID, id: itemId },
      data: { proposedActionKey: actionKey },
    })
  );
}

beforeAll(async () => {
  if (!HAS_DB) return;
  await openFixture();
  control.orgId = ORG_ID;
});

afterAll(async () => {
  if (!HAS_DB) return;
  await closeFixture();
});

describe.skipIf(!HAS_DB)("decide@v1 — killed mid-interrupt (THE R10 GATE)", () => {
  it("the item is still decidable, the money is correct, and the drain supersedes the thread", async () => {
    const seeded = await seedItem();
    await proposeAction(seeded.itemId, "item.snooze");
    control.financialsId = seeded.financialsId;
    control.mode = "throw";
    control.calls = 0;
    control.paidAtResumeTime = undefined;

    // ── 1. A thread suspended on its interrupt, durably. ────────────────────
    const thread = decideThreadId(ORG_ID, seeded.itemId);
    const started = await startDecideThread(ORG_ID, seeded.itemId, NOW);
    expect(started.threadId).toBe(thread);
    expect(started.awaitingDecision, "the run is suspended awaiting a decision").toBe(true);
    expect(started.request?.actionId).toBe("item.snooze");
    const suspended = await threadRows(thread);
    expect(suspended.checkpoints, "the suspension is a durable row").toBeGreaterThan(0);
    expect(suspended.writes, "including the __interrupt__ write").toBeGreaterThan(0);

    // ── 2. THE KILL. Nothing resumes it. The graph is now absent: the only
    //      call that could tell it anything is guaranteed to fail. ───────────

    // ── 3. The owner decides anyway, through the executor. ──────────────────
    const result = await act(
      {
        itemId: seeded.itemId,
        actionId: MONEY_ACTION_ID,
        requestId: `req-gate-${seeded.itemId}`,
        args: { financialsId: seeded.financialsId, amountCents: 125_00 },
      },
      options
    );

    // THE MONEY IS CORRECT AND THE DECISION IS COMPLETE, with the graph absent.
    expect(result.outcome, "the action succeeded despite the graph being gone").toBe("succeeded");
    expect(result.outcome === "succeeded" && result.outcomeVerified).toBe(true);
    const fin = await financialsRow(seeded.financialsId);
    expect(fin.paidAmountCents, "integer cents, exactly once").toBe(125_00);
    expect(fin.invoiceStatus).toBe("Paid");
    const item = await itemRow(seeded.itemId);
    expect(item.state).toBe("Resolved");
    expect(item.executionState).toBe("Verified");
    const commands = await commandsForItem(seeded.itemId);
    expect(commands).toHaveLength(1);
    expect(commands[0].status).toBe("Succeeded");
    expect(money.controls.executeCalls, "the effect ran exactly once").toBe(1);

    // The resume WAS attempted and DID fail — the failure is swallowed, not
    // hidden: if this were 0 the test would be proving nothing about absence.
    expect(control.calls, "the executor tried to tell the graph").toBe(1);
    // And when it tried, the money was ALREADY committed. This is the
    // effect-first resume law, measured rather than asserted.
    expect(control.paidAtResumeTime, "money committed BEFORE the graph was told").toBe(125_00);

    // ── 4. The dead thread is superseded, and re-derivation costs only that. ─
    expect((await threadRows(thread)).checkpoints, "still suspended, still dead").toBeGreaterThan(0);
    const drained = await drainOrphanedGraphThreads(ORG_ID, { budgetMs: 30_000 });
    const entry = drained.superseded.find((s) => s.threadId === thread);
    expect(entry?.reason).toBe("item_settled");
    expect(entry?.checkpointsDeleted).toBeGreaterThan(0);
    expect(await threadRows(thread)).toEqual({ checkpoints: 0, writes: 0 });

    // Destroying the checkpoints changed nothing about the money or the item —
    // I-0's whole claim, on a real row.
    const finAfter = await financialsRow(seeded.financialsId);
    expect(finAfter.paidAmountCents).toBe(125_00);
    expect((await itemRow(seeded.itemId)).state).toBe("Resolved");
  }, 60_000);

  it("with the graph PRESENT, the executor resumes it and it learns what already happened", async () => {
    const seeded = await seedItem();
    await proposeAction(seeded.itemId, "item.snooze");
    control.financialsId = seeded.financialsId;
    control.mode = "delegate";
    control.calls = 0;
    control.resumed = null;
    control.paidAtResumeTime = undefined;

    const thread = decideThreadId(ORG_ID, seeded.itemId);
    const started = await startDecideThread(ORG_ID, seeded.itemId, NOW);
    expect(started.awaitingDecision).toBe(true);

    const result = await act(
      {
        itemId: seeded.itemId,
        actionId: MONEY_ACTION_ID,
        requestId: `req-present-${seeded.itemId}`,
        args: { financialsId: seeded.financialsId, amountCents: 125_00 },
      },
      options
    );
    expect(result.outcome).toBe("succeeded");

    // THE ORDER, MEASURED: at the instant the graph was told, the money was
    // already in the row and the command already had an id.
    expect(control.calls).toBe(1);
    expect(control.paidAtResumeTime).toBe(125_00);
    expect(control.lastCommandId).toBe(result.commandId);
    expect(control.lastOutcome).toBe("succeeded");
    expect(control.resumed, "the suspended thread was actually resumed").toBe(true);

    // The thread ran past its interrupt, so it is no longer awaiting anything.
    const after = await startDecideThread(ORG_ID, seeded.itemId, NOW);
    expect(after.awaitingDecision).toBe(false);
    expect(after.noRequestReason, "a resolved item has nothing left to ask").toBe("item_terminal");
    expect((await threadRows(thread)).checkpoints).toBeGreaterThan(0);
  }, 60_000);

  it("a REJECTED settle also resumes the gate, so the next start re-derives (no livelock)", async () => {
    // THE LATENT LIVELOCK the R10 review caught. A phase-1 settle — a CAS
    // mismatch here — used to return before the graph was told. The thread would
    // stay suspended, and because a resume re-runs ONLY the pending task, it
    // would go on re-raising its CHECKPOINTED request: the stale
    // `expectedVersion` that caused the rejection, served forever.
    const seeded = await seedItem();
    await proposeAction(seeded.itemId, "item.snooze");
    control.financialsId = seeded.financialsId;
    control.mode = "delegate";
    control.calls = 0;
    control.resumed = null;

    const started = await startDecideThread(ORG_ID, seeded.itemId, NOW);
    expect(started.awaitingDecision).toBe(true);
    expect(started.request?.expectedVersion, "the request was derived at version 1").toBe(1);

    // A producer re-derives the item: new facts, new fingerprint, new version.
    await withOrg(ORG_ID, (tx) =>
      tx.inboxItem.updateMany({
        where: { orgId: ORG_ID, id: seeded.itemId },
        data: { version: 2, sourceFingerprint: `v1:${"b".repeat(64)}` },
      })
    );

    // The owner acts on what the suspended thread is still showing them.
    const rejected = await act(
      {
        itemId: seeded.itemId,
        actionId: MONEY_ACTION_ID,
        requestId: `req-stale-${seeded.itemId}`,
        args: { financialsId: seeded.financialsId, amountCents: 125_00 },
        expectedVersion: started.request?.expectedVersion ?? 1,
      },
      options
    );
    expect(rejected.outcome, "the CAS refuses the stale pair — no money moves").toBe("rejected");
    expect((await financialsRow(seeded.financialsId)).paidAmountCents).toBeNull();

    // THE FIX: the refusal IS an answer, and the graph heard it.
    expect(control.calls, "the graph was told about the refusal").toBe(1);
    expect(control.resumed, "the suspended gate was resumed by a rejection").toBe(true);

    // And because the thread completed, the NEXT start re-derives from live
    // rows — the fresh version, not the checkpointed one.
    const restarted = await startDecideThread(ORG_ID, seeded.itemId, NOW);
    expect(restarted.awaitingDecision).toBe(true);
    expect(restarted.request?.expectedVersion, "re-derived against the live row").toBe(2);
    expect(restarted.request?.expectedFingerprint).toBe(`v1:${"b".repeat(64)}`);
  }, 60_000);

  it("an item with NO thread resumes nothing, and says so instead of failing", async () => {
    const seeded = await seedItem();
    control.financialsId = seeded.financialsId;
    control.mode = "delegate";
    control.calls = 0;
    control.resumed = null;

    const result = await act(
      {
        itemId: seeded.itemId,
        actionId: MONEY_ACTION_ID,
        requestId: `req-nothread-${seeded.itemId}`,
        args: { financialsId: seeded.financialsId, amountCents: 125_00 },
      },
      options
    );
    expect(result.outcome).toBe("succeeded");
    expect(control.calls).toBe(1);
    // The NORMAL case — most items never open a thread — and it is reported as
    // a non-event rather than an error.
    expect(control.resumed).toBe(false);
    expect((await financialsRow(seeded.financialsId)).paidAmountCents).toBe(125_00);
  }, 60_000);
});
