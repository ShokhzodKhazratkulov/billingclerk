import { describe, it, expect } from "vitest";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { inboxCommandPollRef } from "./action-result";
import {
  InboxActionInputError,
  computeInboxArgsHash,
  computeInboxPayloadHash,
  inboxItemLockKey,
} from "./executor-claim";
import { replayInboxResult } from "./action-replay";
import type {
  InboxCommandRow,
} from "./command-rows";

/**
 * THE IDEMPOTENCY IDENTITY — the two INDEPENDENT layers that stop a key minted
 * for one item from replaying against another.
 *
 * The measured bug (`needs-attention/execute-command.ts:149-203`): the payload
 * hash did not include the item id, so a key minted for item 1 and replayed
 * against item 2 hashed IDENTICALLY, matched, and returned item 1's
 * verified-success receipt with HTTP 200 while item 2 was never touched.
 *
 * WHY BOTH LAYERS GET THEIR OWN TEST. Falsification measured during this build:
 * deleting `itemId` from the hash did NOT redden the end-to-end cross-item test,
 * because `replayInboxResult`'s row comparison caught it on its own. That is the
 * defense working — and it is also exactly how a layer rots unnoticed. Each
 * layer is therefore asserted directly, so removing EITHER one reddens a test.
 */

describe("computeInboxPayloadHash — layer 1", () => {
  const base = {
    itemId: "item1",
    actionId: "item.snooze",
    actionVersion: 1,
    args: { reason: "waiting", hours: 6 },
    expectedVersion: 1,
    expectedFingerprint: "v1:abc",
  };

  it("CHANGES when the item changes (the measured cross-item replay)", () => {
    expect(computeInboxPayloadHash(base)).not.toBe(
      computeInboxPayloadHash({ ...base, itemId: "item2" })
    );
  });

  it("changes when the action, its version, the args, or the CAS token change", () => {
    const h = computeInboxPayloadHash(base);
    expect(computeInboxPayloadHash({ ...base, actionId: "item.dismiss" })).not.toBe(h);
    expect(computeInboxPayloadHash({ ...base, actionVersion: 2 })).not.toBe(h);
    expect(computeInboxPayloadHash({ ...base, args: { reason: "waiting", hours: 7 } })).not.toBe(h);
    expect(computeInboxPayloadHash({ ...base, expectedVersion: 2 })).not.toBe(h);
    expect(computeInboxPayloadHash({ ...base, expectedFingerprint: "v1:def" })).not.toBe(h);
  });

  it("is STABLE across key order — the same intent must replay, not conflict", () => {
    expect(
      computeInboxPayloadHash({ ...base, args: { hours: 6, reason: "waiting" } })
    ).toBe(computeInboxPayloadHash(base));
  });

  it("REFUSES to hash an uncanonicalizable payload rather than falling back to a weaker one", () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => computeInboxPayloadHash({ ...base, args: cyclic })).toThrow(InboxActionInputError);
    expect(() => computeInboxArgsHash(new Date())).toThrow(InboxActionInputError);
  });

  it("keys the advisory lock per (org, item)", () => {
    expect(inboxItemLockKey("orgA", "item1")).toBe("inbox:item:orgA:item1");
    expect(inboxItemLockKey("orgA", "item1")).not.toBe(inboxItemLockKey("orgB", "item1"));
  });
});

describe("replayInboxResult — layer 2", () => {
  const row: InboxCommandRow = {
    id: "cmd1",
    orgId: "org1",
    itemId: "item1",
    requestId: "key-1",
    payloadHash: "hash-1",
    actionKey: "item.snooze",
    argsHash: "args-1",
    effectLocality: "local",
    claimedFromState: "Open",
    status: "Succeeded",
    resultCode: "ok",
    resultJson: JSON.stringify({ actionKey: "item.snooze", itemId: "item1", outcomeVerified: true }),
    effectRef: "item1",
    providerAttemptRef: null,
    dispatchedAt: null,
    completedAt: new Date(),
    reconciledAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  it("CONFLICTS on a different item even when the hash matches", () => {
    expect(
      replayInboxResult(row, { payloadHash: "hash-1", itemId: "item2" }, "Open")
    ).toMatchObject({ outcome: "conflict", resultCode: "idempotency_key_conflict" });
  });

  it("CONFLICTS on a different hash even when the item matches", () => {
    expect(
      replayInboxResult(row, { payloadHash: "hash-9", itemId: "item1" }, "Open")
    ).toMatchObject({ outcome: "conflict" });
  });

  it("replays a stored success for the same key and intent", () => {
    expect(replayInboxResult(row, { payloadHash: "hash-1", itemId: "item1" }, "Resolved")).toMatchObject({
      outcome: "succeeded",
      resultCode: "ok",
      outcomeVerified: true,
      replayed: true,
      itemState: "Resolved",
    });
  });

  it("replays a stored ok_unverified AS unverified — never upgraded to a verified success", () => {
    const unverified = { ...row, resultCode: "ok_unverified", resultJson: JSON.stringify({ outcomeVerified: false }) };
    expect(
      replayInboxResult(unverified, { payloadHash: "hash-1", itemId: "item1" }, "Open")
    ).toMatchObject({ resultCode: "ok_unverified", outcomeVerified: false });
  });

  it("marks a replayed never_dispatched rejection as retryable, and nothing else", () => {
    const rejected = { ...row, status: "Rejected", resultCode: "never_dispatched" };
    expect(replayInboxResult(rejected, { payloadHash: "hash-1", itemId: "item1" }, "Open")).toMatchObject({
      outcome: "rejected",
      resultCode: "never_dispatched",
      retryable: true,
    });
    const stale = { ...row, status: "Rejected", resultCode: "stale_content" };
    expect(
      replayInboxResult(stale, { payloadHash: "hash-1", itemId: "item1" }, "Open")
    ).not.toHaveProperty("retryable");
  });

  it("hands out a poll reference that RESOLVES to a route that exists", () => {
    // A `202 processing` receipt is the one honest "ask again" answer, and a
    // pollRef that 404s turns it into an apparent client bug in exactly the
    // window where the caller most needs a status. Checked against the file
    // system, because a constant agreeing with itself proves nothing.
    const ref = inboxCommandPollRef("cmd1");
    expect(ref).toBe("/api/inbox/commands/cmd1");
    const routeFile = resolve(
      process.cwd(),
      `src/app${ref.replace("/cmd1", "/[id]")}/route.ts`
    );
    expect(existsSync(routeFile), `${routeFile} does not exist`).toBe(true);
  });

  it("answers 'still in flight' for any status outside the closed vocabulary — never an invented terminal", () => {
    const weird = { ...row, status: "Bananas" };
    expect(replayInboxResult(weird, { payloadHash: "hash-1", itemId: "item1" }, "Processing")).toMatchObject({
      outcome: "processing",
      status: "Processing",
    });
  });
});
