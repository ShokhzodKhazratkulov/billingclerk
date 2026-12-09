import { describe, it, expect, beforeAll, afterAll } from "vitest";
import {
  HAS_DB,
  NOW,
  act,
  auditActions,
  closeFixture,
  commandsForItem,
  itemRow,
  openFixture,
  refusalReason,
  seedItem,
} from "../../executor.db.fixture";
import { PIPELINE_ACK_WINDOW_HOURS } from "../catalog";

/**
 * THE FOUR SHIPPED ACTIONS, end to end through the REAL catalog, the REAL
 * handler registry and the REAL executor, against REAL Postgres.
 *
 * WHAT IT PROVES that the crash matrix does not: the shipped handlers' own
 * semantics — **dismissal is a snooze with a reason and an expiry, never a
 * delete**; `firstSeenAt` survives suppression, so nothing can be quietly
 * re-aged to look fresh; the pipeline acknowledgement window is the SERVER's,
 * not the caller's.
 *
 * NOT RE-TESTED HERE, deliberately: that a `Suppressed` row still HOLDS its
 * dedupe slot. That is a property of the partial unique index and it is already
 * measured against real Postgres in `src/lib/inbox/spine-schema.db.test.ts`
 * (R2), for EVERY non-terminal state, derived from the contract. Re-asserting it
 * here would duplicate the proof without strengthening it.
 */

const HOUR_MS = 60 * 60_000;

beforeAll(async () => {
  if (!HAS_DB) return;
  await openFixture();
});
afterAll(async () => {
  if (!HAS_DB) return;
  await closeFixture();
});

describe.skipIf(!HAS_DB)("item.snooze / item.dismiss / item.undismiss", () => {
  it("snoozes with a reason and an expiry, keeps the row, and preserves firstSeenAt", async () => {
    const seeded = await seedItem();
    const before = await itemRow(seeded.itemId);

    const result = await act(
      {
        itemId: seeded.itemId,
        actionId: "item.snooze",
        requestId: `s-${seeded.itemId}`,
        args: { reason: "waiting on the broker remittance", hours: 6 },
      },
      {}
    );

    expect(result).toMatchObject({
      outcome: "succeeded",
      resultCode: "ok",
      outcomeVerified: true,
      itemState: "Suppressed",
    });

    const item = await itemRow(seeded.itemId);
    expect(item.state).toBe("Suppressed");
    expect(item.executionState).toBe("Verified");
    expect(item.suppressedUntil).toEqual(new Date(NOW.getTime() + 6 * HOUR_MS));
    expect(item.suppressReason).toBe("snoozed: waiting on the broker remittance");
    // NOT terminal, NOT deleted, and the age clock is untouched.
    expect(item.resolvedAt).toBeNull();
    expect(item.firstSeenAt).toEqual(before.firstSeenAt);
    expect(item.version).toBe(before.version);
    expect(await auditActions(seeded.itemId)).toEqual([
      "inbox.action_effected",
      "inbox.action_settled",
    ]);
  });

  it("dismisses with the SAME semantics as a snooze — a reason, an expiry, and the row still there", async () => {
    const seeded = await seedItem();
    await act(
      {
        itemId: seeded.itemId,
        actionId: "item.dismiss",
        requestId: `d-${seeded.itemId}`,
        args: { reason: "duplicate of the other card", days: 30 },
      },
      {}
    );

    const item = await itemRow(seeded.itemId);
    expect(item.state).toBe("Suppressed");
    expect(item.suppressedUntil).toEqual(new Date(NOW.getTime() + 30 * 24 * HOUR_MS));
    expect(item.suppressReason).toBe("dismissed: duplicate of the other card");
    expect(item.resolvedAt).toBeNull();
  });

  it("brings a suppressed item back, and REFUSES to 'bring back' one that is not suppressed", async () => {
    const seeded = await seedItem();
    await act(
      {
        itemId: seeded.itemId,
        actionId: "item.snooze",
        requestId: `s2-${seeded.itemId}`,
        args: { reason: "waiting on the broker", hours: 6 },
      },
      {}
    );
    const snoozed = await itemRow(seeded.itemId);

    const back = await act(
      {
        itemId: seeded.itemId,
        actionId: "item.undismiss",
        requestId: `u-${seeded.itemId}`,
        expectedVersion: snoozed.version,
        args: {},
      },
      {}
    );
    expect(back).toMatchObject({ outcome: "succeeded", itemState: "Open" });
    const reopened = await itemRow(seeded.itemId);
    expect(reopened.state).toBe("Open");
    expect(reopened.suppressedUntil).toBeNull();
    expect(reopened.suppressReason).toBeNull();
    expect(reopened.firstSeenAt).toEqual(snoozed.firstSeenAt);

    // Undismissing an item that is already back is refused by the STATE gate
    // (fromStates = ['Suppressed'], enforced inside the CAS), before any
    // precondition runs.
    const again = await act(
      {
        itemId: seeded.itemId,
        actionId: "item.undismiss",
        requestId: `u2-${seeded.itemId}`,
        args: {},
      },
      {}
    );
    expect(again).toMatchObject({ outcome: "rejected", resultCode: "already_decided" });
  });

  it("REFUSES a drifted Suppressed row whose window some other writer cleared", async () => {
    // `Suppressed` with no `suppressedUntil` is exactly the drift the LIVE
    // precondition exists for: the state gate passes, and the re-derive is what
    // stops a no-op write from reporting a change.
    const seeded = await seedItem({ state: "Suppressed" });
    const result = await act(
      {
        itemId: seeded.itemId,
        actionId: "item.undismiss",
        requestId: `u3-${seeded.itemId}`,
        args: {},
      },
      {}
    );
    expect(result).toMatchObject({ outcome: "rejected", resultCode: "stale_content" });
    expect(refusalReason(result)).toMatch(/not suppressed/);
    // Expired in the SAME transaction: visible work with a stated reason, never
    // left `Processing` and never left looking decidable on facts that no
    // longer hold.
    const item = await itemRow(seeded.itemId);
    expect(item.state).toBe("Blocked");
    expect(item.blockedReason).toMatch(/not suppressed/);
  });

  it("refuses to snooze an already-suppressed item (fromStates, enforced in the CAS)", async () => {
    const seeded = await seedItem({ state: "Suppressed" });
    const result = await act(
      {
        itemId: seeded.itemId,
        actionId: "item.snooze",
        requestId: `s3-${seeded.itemId}`,
        args: { reason: "trying to extend a hide", hours: 24 },
      },
      {}
    );
    expect(result).toMatchObject({ outcome: "rejected", resultCode: "already_decided" });
    expect((await itemRow(seeded.itemId)).suppressedUntil).toBeNull();
  });

  it("refuses a reasonless snooze BEFORE any command exists", async () => {
    const seeded = await seedItem();
    const result = await act(
      {
        itemId: seeded.itemId,
        actionId: "item.snooze",
        requestId: `s4-${seeded.itemId}`,
        args: { hours: 6 },
      },
      {}
    );
    expect(result).toMatchObject({
      outcome: "rejected",
      resultCode: "invalid_args",
      commandId: null,
    });
    // No command row: a malformed request must not burn the caller's key.
    expect(await commandsForItem(seeded.itemId)).toHaveLength(0);
    expect((await itemRow(seeded.itemId)).state).toBe("Open");
  });

  it("refuses an unknown action without touching anything", async () => {
    const seeded = await seedItem();
    const result = await act(
      { itemId: seeded.itemId, actionId: "item.delete", requestId: `x-${seeded.itemId}`, args: {} },
      {}
    );
    expect(result).toMatchObject({ outcome: "rejected", resultCode: "action_unknown" });
    expect(await commandsForItem(seeded.itemId)).toHaveLength(0);
  });
});

describe.skipIf(!HAS_DB)("pipeline.acknowledge_alarm", () => {
  it("acknowledges for the SERVER's fixed window — the caller cannot lengthen it", async () => {
    const seeded = await seedItem({ kind: "pipeline_alarm" });
    const result = await act(
      {
        itemId: seeded.itemId,
        actionId: "pipeline.acknowledge_alarm",
        requestId: `p-${seeded.itemId}`,
        args: { note: "poller restarted, watching the next bucket" },
      },
      {}
    );

    expect(result).toMatchObject({ outcome: "succeeded", itemState: "Suppressed" });
    const item = await itemRow(seeded.itemId);
    expect(item.suppressedUntil).toEqual(
      new Date(NOW.getTime() + PIPELINE_ACK_WINDOW_HOURS * HOUR_MS)
    );
    expect(item.suppressReason).toMatch(/^alarm acknowledged: /);
    // The drought is still happening: acknowledging is never resolving.
    expect(item.state).not.toBe("Resolved");
    expect(item.resolvedAt).toBeNull();
  });

  it("rejects an attempt to smuggle a longer window through the args", async () => {
    const seeded = await seedItem({ kind: "pipeline_alarm" });
    const result = await act(
      {
        itemId: seeded.itemId,
        actionId: "pipeline.acknowledge_alarm",
        requestId: `p2-${seeded.itemId}`,
        args: { note: "hiding this for a month", hours: 720 },
      },
      {}
    );
    expect(result).toMatchObject({ outcome: "rejected", resultCode: "invalid_args" });
    expect((await itemRow(seeded.itemId)).suppressedUntil).toBeNull();
  });
});
