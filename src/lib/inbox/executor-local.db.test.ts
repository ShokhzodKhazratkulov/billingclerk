import { describe, it, expect, beforeAll, afterAll } from "vitest";
import {
  HAS_DB,
  MONEY_ACTION_ID,
  NOW,
  ORG_ID,
  act,
  auditActions,
  auditRows,
  closeFixture,
  commandsForItem,
  fakeResolve,
  financialsRow,
  itemRow,
  makeMoneyHandler,
  openFixture,
  refusalReason,
  seedItem,
  setCommandResultJson,
  setMembership,
} from "./executor.db.fixture";
import { reconcileInboxCommands } from "./reconcile";

/**
 * THE LOCAL LANE'S CRASH MATRIX — against REAL POSTGRES, through the REAL
 * executor, with a fake MONEY handler that writes a REAL `Financials` row.
 *
 * WHAT THIS FILE IS FOR. The local lane's whole claim is: **the effect, its
 * receipt and its critical audit commit or roll back together, so "did the money
 * move?" is never ambiguous.** That claim is about PostgreSQL transaction
 * semantics, unique-index blocking and CAS predicates — none of which a mock can
 * honestly model. This repository has already been bitten by mock-shaped
 * concurrency tests passing against broken code
 * (`ar-agent/fake-tx.fixture.ts`'s own header), and by raw primitives whose
 * first real execution was in production (DEFECT_LOG C-20). So every assertion
 * below is a MEASUREMENT.
 *
 * R6 SHIPS NO MONEY ACTION. The fake handler exists precisely so the money lane
 * is proven BEFORE R7 puts a dollar on it.
 */

const money = makeMoneyHandler();
const options = { resolve: fakeResolve([money]) };

function reset() {
  money.controls.throwAfterWrite = false;
  money.controls.forceUnobserved = false;
  money.controls.throwOnObserve = false;
  money.controls.executeCalls = 0;
  money.controls.observeCalls = 0;
}

beforeAll(async () => {
  if (!HAS_DB) return;
  await openFixture();
});
afterAll(async () => {
  if (!HAS_DB) return;
  await closeFixture();
});

describe.skipIf(!HAS_DB)("inbox local lane — happy path", () => {
  it("commits the money, the receipt and the audit together, and resolves ONLY from the observation", async () => {
    reset();
    const seeded = await seedItem();
    const result = await act(
      {
        itemId: seeded.itemId,
        actionId: MONEY_ACTION_ID,
        requestId: `k-happy-${seeded.itemId}`,
        args: { financialsId: seeded.financialsId, amountCents: 125_00 },
      },
      options
    );

    expect(result).toMatchObject({
      outcome: "succeeded",
      status: "Succeeded",
      resultCode: "ok",
      outcomeVerified: true,
      effectRef: seeded.financialsId,
      itemState: "Resolved",
      replayed: false,
    });

    const fin = await financialsRow(seeded.financialsId);
    expect(fin.paidAmountCents).toBe(125_00);

    const commands = await commandsForItem(seeded.itemId);
    expect(commands).toHaveLength(1);
    expect(commands[0]).toMatchObject({
      status: "Succeeded",
      resultCode: "ok",
      effectLocality: "local",
      effectRef: seeded.financialsId,
      // The LOCAL lane never stamps a dispatch: there is no window to describe.
      dispatchedAt: null,
    });

    const item = await itemRow(seeded.itemId);
    expect(item.state).toBe("Resolved");
    expect(item.executionState).toBe("Verified");
    expect(item.resolvedAt).toEqual(NOW);
    expect(item.outcomeVerifiedAt).toEqual(NOW);
    expect(item.observedAt).toEqual(NOW);
    expect(item.observedState).toMatchObject({ paidAmountCents: 125_00 });
    // The CAS token is NEVER bumped by a decision (contract §1.3).
    expect(item.version).toBe(1);

    expect(await auditActions(seeded.itemId)).toEqual([
      "inbox.action_effected",
      "inbox.action_settled",
    ]);
  });

  it("records the exposure as NULL, never 0, when none is derivable (C-5)", async () => {
    reset();
    const seeded = await seedItem({ exposureCents: null });
    await act(
      {
        itemId: seeded.itemId,
        actionId: MONEY_ACTION_ID,
        requestId: `k-nullexp-${seeded.itemId}`,
        args: { financialsId: seeded.financialsId, amountCents: 100_00 },
      },
      options
    );
    const rows = await auditRows(seeded.itemId);
    const effected = rows.find((r) => r.action === "inbox.action_effected");
    // `AuditLog.changes` is a String column holding secret-masked JSON.
    const parsed = JSON.parse(effected?.changes ?? "{}") as { after?: Record<string, unknown> };
    const after = parsed.after ?? {};
    expect(after).toHaveProperty("exposureCents");
    expect(after.exposureCents).toBeNull();
    expect(after.exposureCents).not.toBe(0);
  });
});

describe.skipIf(!HAS_DB)("inbox local lane — the crash matrix", () => {
  it("a throw AFTER the money write rolls back EVERYTHING: no command, no money, item untouched", async () => {
    reset();
    money.controls.throwAfterWrite = true;
    const seeded = await seedItem();

    await expect(
      act(
        {
          itemId: seeded.itemId,
          actionId: MONEY_ACTION_ID,
          requestId: `k-throw-${seeded.itemId}`,
          args: { financialsId: seeded.financialsId, amountCents: 125_00 },
        },
        options
      )
    ).rejects.toThrow(/process died after the money write/);

    // The write happened INSIDE the transaction and died with it.
    expect((await financialsRow(seeded.financialsId)).paidAmountCents).toBeNull();
    expect(await commandsForItem(seeded.itemId)).toHaveLength(0);
    const item = await itemRow(seeded.itemId);
    expect(item.state).toBe("Open");
    expect(item.executionState).toBe("NotStarted");
    expect(await auditActions(seeded.itemId)).toEqual([]);
  });

  it("two CONCURRENT executes with the same key produce ONE effect; the loser replays", async () => {
    reset();
    const seeded = await seedItem();
    const call = () =>
      act(
        {
          itemId: seeded.itemId,
          actionId: MONEY_ACTION_ID,
          requestId: `k-race-${seeded.itemId}`,
          args: { financialsId: seeded.financialsId, amountCents: 125_00 },
        },
        options
      );

    const [a, b] = await Promise.all([call(), call()]);

    expect(money.controls.executeCalls).toBe(1);
    expect(await commandsForItem(seeded.itemId)).toHaveLength(1);
    expect((await financialsRow(seeded.financialsId)).paidAmountCents).toBe(125_00);
    // One did the work; the other replayed or found it in flight. NEITHER
    // reports a second effect.
    const outcomes = [a.outcome, b.outcome].sort();
    expect(outcomes).toContain("succeeded");
    expect([a.replayed, b.replayed].filter(Boolean).length).toBeLessThanOrEqual(1);
  });

  it("the SAME key with a DIFFERENT payload is a CONFLICT, not a second effect", async () => {
    reset();
    const seeded = await seedItem();
    const key = `k-conflict-${seeded.itemId}`;
    await act(
      {
        itemId: seeded.itemId,
        actionId: MONEY_ACTION_ID,
        requestId: key,
        args: { financialsId: seeded.financialsId, amountCents: 125_00 },
      },
      options
    );
    const second = await act(
      {
        itemId: seeded.itemId,
        actionId: MONEY_ACTION_ID,
        requestId: key,
        args: { financialsId: seeded.financialsId, amountCents: 999_00 },
      },
      options
    );

    expect(second).toMatchObject({
      outcome: "conflict",
      resultCode: "idempotency_key_conflict",
      replayed: false,
    });
    expect(money.controls.executeCalls).toBe(1);
    expect((await financialsRow(seeded.financialsId)).paidAmountCents).toBe(125_00);
  });

  it("the same key REPLAYS the stored receipt for the same payload — no second effect", async () => {
    reset();
    const seeded = await seedItem();
    const key = `k-replay-${seeded.itemId}`;
    const args = { financialsId: seeded.financialsId, amountCents: 125_00 };
    const first = await act({ itemId: seeded.itemId, actionId: MONEY_ACTION_ID, requestId: key, args }, options);
    const second = await act({ itemId: seeded.itemId, actionId: MONEY_ACTION_ID, requestId: key, args }, options);

    expect(first.replayed).toBe(false);
    expect(second).toMatchObject({ outcome: "succeeded", resultCode: "ok", replayed: true });
    expect(money.controls.executeCalls).toBe(1);
  });

  it("a key minted for one item CANNOT be replayed against another (the measured cross-item bug)", async () => {
    reset();
    const one = await seedItem();
    const two = await seedItem();
    const key = `k-crossitem-${one.itemId}`;
    await act(
      {
        itemId: one.itemId,
        actionId: MONEY_ACTION_ID,
        requestId: key,
        args: { financialsId: one.financialsId, amountCents: 125_00 },
      },
      options
    );
    const crossed = await act(
      {
        itemId: two.itemId,
        actionId: MONEY_ACTION_ID,
        requestId: key,
        args: { financialsId: two.financialsId, amountCents: 125_00 },
      },
      options
    );

    expect(crossed).toMatchObject({ outcome: "conflict", resultCode: "idempotency_key_conflict" });
    expect((await financialsRow(two.financialsId)).paidAmountCents).toBeNull();
    expect(await commandsForItem(two.itemId)).toHaveLength(0);
    expect((await itemRow(two.itemId)).state).toBe("Open");
  });

  it("a lost version CAS is stale_content with NO effect", async () => {
    reset();
    const seeded = await seedItem({ version: 3 });
    const result = await act(
      {
        itemId: seeded.itemId,
        actionId: MONEY_ACTION_ID,
        requestId: `k-cas-${seeded.itemId}`,
        expectedVersion: 1,
        args: { financialsId: seeded.financialsId, amountCents: 125_00 },
      },
      options
    );

    expect(result).toMatchObject({ outcome: "rejected", resultCode: "stale_content" });
    expect(money.controls.executeCalls).toBe(0);
    expect((await financialsRow(seeded.financialsId)).paidAmountCents).toBeNull();
    const commands = await commandsForItem(seeded.itemId);
    expect(commands).toHaveLength(1);
    expect(commands[0]).toMatchObject({ status: "Rejected", resultCode: "stale_content" });
    // The SOURCE is never mutated on a lost CAS: only the command is terminal.
    expect((await itemRow(seeded.itemId)).state).toBe("Open");
  });

  it("a stale LIVE precondition refuses and EXPIRES the item in the same transaction", async () => {
    reset();
    const seeded = await seedItem({ paidAmountCents: 125_00 });
    const result = await act(
      {
        itemId: seeded.itemId,
        actionId: MONEY_ACTION_ID,
        requestId: `k-pre-${seeded.itemId}`,
        args: { financialsId: seeded.financialsId, amountCents: 125_00 },
      },
      options
    );

    expect(result).toMatchObject({ outcome: "rejected", resultCode: "stale_content" });
    expect(money.controls.executeCalls).toBe(0);
    const item = await itemRow(seeded.itemId);
    expect(item.state).toBe("Blocked");
    expect(item.blockedReason).toMatch(/already paid/);
    expect((await commandsForItem(seeded.itemId))[0]).toMatchObject({ status: "Rejected" });
  });

  it("an UNCONFIRMED observation leaves the item OPEN and flagged — the effect still committed", async () => {
    reset();
    money.controls.forceUnobserved = true;
    const seeded = await seedItem();
    const result = await act(
      {
        itemId: seeded.itemId,
        actionId: MONEY_ACTION_ID,
        requestId: `k-unobs-${seeded.itemId}`,
        args: { financialsId: seeded.financialsId, amountCents: 125_00 },
      },
      options
    );

    expect(result).toMatchObject({
      outcome: "succeeded",
      resultCode: "ok_unverified",
      outcomeVerified: false,
      itemState: "Open",
    });
    // The money IS booked — the effect is not in doubt, only the read-back.
    expect((await financialsRow(seeded.financialsId)).paidAmountCents).toBe(125_00);
    const item = await itemRow(seeded.itemId);
    expect(item.state).toBe("Open");
    expect(item.executionState).toBe("Unverified");
    expect(item.resolvedAt).toBeNull();
    expect(item.driftReason).not.toBeNull();
  });

  it("a role revoked before the effect denies, with no effect and a stored receipt", async () => {
    reset();
    const seeded = await seedItem();
    await setMembership("dispatcher", "active");
    try {
      const result = await act(
        {
          itemId: seeded.itemId,
          actionId: MONEY_ACTION_ID,
          requestId: `k-role-${seeded.itemId}`,
          args: { financialsId: seeded.financialsId, amountCents: 125_00 },
        },
        options
      );
      expect(result).toMatchObject({ outcome: "rejected", resultCode: "role_denied" });
      expect(refusalReason(result)).toMatch(/role changed to "dispatcher"/);
    } finally {
      await setMembership("owner", "active");
    }
    expect(money.controls.executeCalls).toBe(0);
    expect((await financialsRow(seeded.financialsId)).paidAmountCents).toBeNull();
    expect((await itemRow(seeded.itemId)).state).toBe("Open");
  });

  it("a suspended member is denied even at the right role", async () => {
    reset();
    const seeded = await seedItem();
    await setMembership("owner", "suspended");
    try {
      const result = await act(
        {
          itemId: seeded.itemId,
          actionId: MONEY_ACTION_ID,
          requestId: `k-susp-${seeded.itemId}`,
          args: { financialsId: seeded.financialsId, amountCents: 125_00 },
        },
        options
      );
      expect(result).toMatchObject({ outcome: "rejected", resultCode: "role_denied" });
      expect(refusalReason(result)).toMatch(/suspended/);
    } finally {
      await setMembership("owner", "active");
    }
    expect(money.controls.executeCalls).toBe(0);
  });

  it("an unknown item is refused without writing anything", async () => {
    reset();
    const result = await act(
      {
        itemId: `ghost${Date.now()}`,
        actionId: MONEY_ACTION_ID,
        requestId: `k-ghost-${Date.now()}`,
        args: { financialsId: "nope", amountCents: 1 },
      },
      options
    );
    expect(result).toMatchObject({ outcome: "rejected", resultCode: "item_not_found", commandId: null });
    expect(money.controls.executeCalls).toBe(0);
  });
});

describe.skipIf(!HAS_DB)("inbox local lane — process death between the effect and its observation", () => {
  it("leaves a committed effect WITH a committed receipt, and the reconciler settles it WITHOUT re-executing", async () => {
    reset();
    money.controls.throwOnObserve = true;
    const seeded = await seedItem();
    const result = await act(
      {
        itemId: seeded.itemId,
        actionId: MONEY_ACTION_ID,
        requestId: `k-crash2-${seeded.itemId}`,
        args: { financialsId: seeded.financialsId, amountCents: 125_00 },
      },
      options
    );

    // The honest in-request answer: in flight (202), never a claimed success.
    expect(result).toMatchObject({ outcome: "processing", resultCode: "processing" });

    // The documented window: money committed, receipt committed, item claimed.
    expect((await financialsRow(seeded.financialsId)).paidAmountCents).toBe(125_00);
    const stuck = (await commandsForItem(seeded.itemId))[0];
    expect(stuck).toMatchObject({ status: "Processing", effectLocality: "local" });
    expect(stuck.resultJson).not.toBeNull();
    const claimed = await itemRow(seeded.itemId);
    expect(claimed.state).toBe("Processing");
    expect(claimed.executionState).toBe("Effected");

    // ...and the reconciler owns it. It re-OBSERVES; it never re-executes.
    money.controls.throwOnObserve = false;
    const summary = await reconcileInboxCommands(ORG_ID, new Date(NOW.getTime() + 60 * 60_000), {
      stuckMs: 0,
      resolve: fakeResolve([money]),
    });
    expect(summary.observedAndSettled).toBe(1);
    expect(money.controls.executeCalls).toBe(1);

    const settled = (await commandsForItem(seeded.itemId))[0];
    expect(settled).toMatchObject({ status: "Succeeded", resultCode: "ok" });
    expect(settled.reconciledAt).not.toBeNull();
    const item = await itemRow(seeded.itemId);
    expect(item.state).toBe("Resolved");
    expect(item.executionState).toBe("Verified");
    expect((await financialsRow(seeded.financialsId)).paidAmountCents).toBe(125_00);
  });

  it("restores an ESCALATED card to ESCALATED — never a silent de-escalation to Open", async () => {
    reset();
    money.controls.throwOnObserve = true;
    const seeded = await seedItem({ state: "Escalated" });
    await act(
      {
        itemId: seeded.itemId,
        actionId: MONEY_ACTION_ID,
        requestId: `k-esc-${seeded.itemId}`,
        args: { financialsId: seeded.financialsId, amountCents: 125_00 },
      },
      options
    );

    // The claim recorded where it came from, because the item row no longer can.
    const stuck = (await commandsForItem(seeded.itemId))[0];
    expect(stuck.claimedFromState).toBe("Escalated");
    expect((await itemRow(seeded.itemId)).state).toBe("Processing");

    // The observation cannot corroborate → the item must go BACK to Escalated.
    money.controls.throwOnObserve = false;
    money.controls.forceUnobserved = true;
    const summary = await reconcileInboxCommands(ORG_ID, new Date(NOW.getTime() + 60 * 60_000), {
      stuckMs: 0,
      resolve: fakeResolve([money]),
    });
    expect(summary.observedAndSettled).toBe(1);

    const item = await itemRow(seeded.itemId);
    expect(item.state).toBe("Escalated");
    expect(item.executionState).toBe("Unverified");
    expect(item.resolvedAt).toBeNull();
    expect((await commandsForItem(seeded.itemId))[0].resultCode).toBe("ok_unverified");
  });

  it("settles a TRUNCATED effect record as ok_unverified with a stated reason — never through a blind observe()", async () => {
    reset();
    money.controls.throwOnObserve = true;
    const seeded = await seedItem({ state: "Escalated" });
    await act(
      {
        itemId: seeded.itemId,
        actionId: MONEY_ACTION_ID,
        requestId: `k-trunc-${seeded.itemId}`,
        args: { financialsId: seeded.financialsId, amountCents: 125_00 },
      },
      options
    );

    // Reproduce a receipt the writer REFUSED (too large / not a flat scalar map):
    // the system fields survive, the handler's own keys do not.
    const stuck = (await commandsForItem(seeded.itemId))[0];
    await setCommandResultJson(
      stuck.id,
      JSON.stringify({
        actionKey: "fake.book_payment",
        itemId: seeded.itemId,
        resultCode: "processing",
        resultTruncated: true,
      })
    );

    money.controls.throwOnObserve = false;
    const observesBefore = money.controls.observeCalls;
    const summary = await reconcileInboxCommands(ORG_ID, new Date(NOW.getTime() + 60 * 60_000), {
      stuckMs: 0,
      resolve: fakeResolve([money]),
    });

    expect(summary.observedAndSettled).toBe(1);
    // observe() is NOT called: it would be reading a record its effect never
    // wrote, and could only ever answer "unchanged" — indistinguishable from a
    // real domain contradiction.
    expect(money.controls.observeCalls).toBe(observesBefore);

    const settled = (await commandsForItem(seeded.itemId))[0];
    expect(settled).toMatchObject({ status: "Succeeded", resultCode: "ok_unverified" });
    const item = await itemRow(seeded.itemId);
    expect(item.state).toBe("Escalated");
    expect(item.executionState).toBe("Unverified");
    expect(item.outcomeCode).toBe("effect_unobservable");
    expect(item.driftReason).toMatch(/refused at write time/);
    expect(item.resolvedAt).toBeNull();
    // The money still moved — that is not in doubt, only the read-back.
    expect((await financialsRow(seeded.financialsId)).paidAmountCents).toBe(125_00);
  });
});
