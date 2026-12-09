import { describe, it, expect, beforeAll, afterAll } from "vitest";
import {
  HAS_DB,
  NOW,
  ORG_ID,
  REMOTE_ACTION_ID,
  act,
  closeFixture,
  commandsForItem,
  fakeResolve,
  itemRow,
  makeRemoteHandler,
  openFixture,
  seedItem,
  signalCount,
  stealSendLease,
  terminalizeCommand,
} from "./executor.db.fixture";
import { reconcileInboxCommands } from "./reconcile";

/**
 * THE REMOTE LANE'S CRASH MATRIX — against REAL POSTGRES.
 *
 * The remote lane exists for one reason: **an irreversible call cannot be put
 * inside a database transaction.** Every assertion below is about what survives
 * a death in one of the windows that creates:
 *
 *   TX A ──(1)── TX A2 ──(2)── send ──(3)── verify ──(4)── TX B
 *
 *  (1) provably never dispatched  → `Rejected`/`never_dispatched`, item RELEASED
 *  (2) the stamp lost its CAS     → **DISPATCH STOPPED** (one click, two effects)
 *  (3)/(4) may have happened      → `Unknown`, item `Blocked`, NEVER retried
 *
 * NO REMOTE HANDLER SHIPS IN R6. The fake one writes `InboxSignal` rows as its
 * "send history" so the `FinalizeLostRace` rollback is observable — an event
 * without a corresponding status flip is fabricated send history.
 */

const remote = makeRemoteHandler();
const options = { resolve: fakeResolve([remote]) };
const LATER = new Date(NOW.getTime() + 60 * 60_000);

function reset() {
  remote.controls.verified = "sent";
  remote.controls.throwOnExecute = false;
  remote.controls.throwOnRecord = false;
  remote.controls.stealCommandDuringRecord = false;
  remote.controls.executeCalls = 0;
  remote.controls.recordCalls = 0;
  remote.controls.leaseAtSend = null;
}

beforeAll(async () => {
  if (!HAS_DB) return;
  await openFixture();
});
afterAll(async () => {
  if (!HAS_DB) return;
  await closeFixture();
});

describe.skipIf(!HAS_DB)("inbox remote lane — the sandwich", () => {
  it("claims, stamps, sends, verifies and settles — with the send history in the settle transaction", async () => {
    reset();
    const seeded = await seedItem();
    const stream = `send-${seeded.itemId}`;
    const result = await act(
      {
        itemId: seeded.itemId,
        actionId: REMOTE_ACTION_ID,
        requestId: `r-happy-${seeded.itemId}`,
        args: { streamKey: stream },
      },
      options
    );

    expect(result).toMatchObject({ outcome: "succeeded", status: "Succeeded", resultCode: "ok" });
    expect(remote.controls.executeCalls).toBe(1);
    expect(await signalCount(stream)).toBe(1);

    const command = (await commandsForItem(seeded.itemId))[0];
    expect(command).toMatchObject({ status: "Succeeded", effectLocality: "remote" });
    // The stamp is the fact the reconciler classifies on. It MUST be set here.
    expect(command.dispatchedAt).toEqual(NOW);
    expect(command.providerAttemptRef).toMatch(/^attempt-/);

    const item = await itemRow(seeded.itemId);
    expect(item.state).toBe("Resolved");
    expect(item.executionState).toBe("Verified");
    // The lease is released when the row leaves the sending state.
    expect(item.sendLeaseExpiresAt).toBeNull();
  });

  it("a verified FAILURE is Failed + Blocked, never Resolved", async () => {
    reset();
    remote.controls.verified = "failed";
    const seeded = await seedItem();
    const result = await act(
      {
        itemId: seeded.itemId,
        actionId: REMOTE_ACTION_ID,
        requestId: `r-failed-${seeded.itemId}`,
        args: { streamKey: `send-${seeded.itemId}` },
      },
      options
    );

    expect(result).toMatchObject({ outcome: "failed", status: "Failed", resultCode: "effect_failed" });
    const item = await itemRow(seeded.itemId);
    expect(item.state).toBe("Blocked");
    expect(item.resolvedAt).toBeNull();
    expect(item.sendLeaseExpiresAt).toBeNull();
  });

  it("a THROWN send is Unknown — never Failed, never Succeeded, never retried", async () => {
    reset();
    remote.controls.throwOnExecute = true;
    const seeded = await seedItem();
    const result = await act(
      {
        itemId: seeded.itemId,
        actionId: REMOTE_ACTION_ID,
        requestId: `r-threw-${seeded.itemId}`,
        args: { streamKey: `send-${seeded.itemId}` },
      },
      options
    );

    expect(result).toMatchObject({ outcome: "unknown", status: "Unknown", resultCode: "outcome_unknown" });
    const command = (await commandsForItem(seeded.itemId))[0];
    expect(command.status).toBe("Unknown");
    expect(command.dispatchedAt).toEqual(NOW);
    const item = await itemRow(seeded.itemId);
    expect(item.state).toBe("Blocked");
    expect(item.executionState).toBe("Unverified");

    // A later sweep does NOT touch an Unknown row: its only exit is Reconciled,
    // on authoritative evidence, and nothing here has any.
    const summary = await reconcileInboxCommands(ORG_ID, LATER, { stuckMs: 0, resolve: fakeResolve([remote]) });
    expect(summary.movedToUnknown).toBe(0);
    expect(remote.controls.executeCalls).toBe(1);
  });

  it("an UNKNOWN provider verdict is Unknown, not a success", async () => {
    reset();
    remote.controls.verified = "unknown";
    const seeded = await seedItem();
    const result = await act(
      {
        itemId: seeded.itemId,
        actionId: REMOTE_ACTION_ID,
        requestId: `r-unk-${seeded.itemId}`,
        args: { streamKey: `send-${seeded.itemId}` },
      },
      options
    );
    expect(result.outcome).toBe("unknown");
    expect((await itemRow(seeded.itemId)).state).toBe("Blocked");
  });
});

describe.skipIf(!HAS_DB)("inbox remote lane — the measured guards", () => {
  it("STOPS THE DISPATCH when the stamp affects no row (one click, two effects)", async () => {
    reset();
    const seeded = await seedItem();
    const stream = `send-${seeded.itemId}`;

    // Enter the TX A → TX A2 window and terminalize the command from another
    // connection, exactly as a reconciler sweep legitimately would.
    const result = await act(
      {
        itemId: seeded.itemId,
        actionId: REMOTE_ACTION_ID,
        requestId: `r-stamp-${seeded.itemId}`,
        args: { streamKey: stream },
      },
      {
        ...options,
        hooks: {
          afterClaimCommit: async () => {
            const command = (await commandsForItem(seeded.itemId))[0];
            await terminalizeCommand(command.id);
          },
        },
      }
    );

    // NOTHING was sent. The caller is told the truth and may re-issue under a
    // NEW key; it is never told "done".
    expect(remote.controls.executeCalls).toBe(0);
    expect(await signalCount(stream)).toBe(0);
    expect(result).toMatchObject({
      outcome: "rejected",
      resultCode: "never_dispatched",
      retryable: true,
      replayed: true,
    });
    const command = (await commandsForItem(seeded.itemId))[0];
    expect(command.status).toBe("Rejected");
    expect(command.dispatchedAt).toBeNull();
  });

  it("RENEWS the lease off the WALL CLOCK, so a slow sender's lease keeps moving", async () => {
    reset();
    const seeded = await seedItem();
    const before = Date.now();
    await act(
      {
        itemId: seeded.itemId,
        actionId: REMOTE_ACTION_ID,
        requestId: `r-lease-${seeded.itemId}`,
        args: { streamKey: `send-${seeded.itemId}` },
      },
      options
    );

    const lease = remote.controls.leaseAtSend;
    expect(lease).not.toBeNull();
    // NOT the frozen request clock. Renewing from the injected `now` rewrites the
    // lease to the value it already held — a no-op that returns count 1 and looks
    // correct, and with LEASE(5m) < STUCK(10m) it means a legitimate slow sender's
    // lease is ALWAYS expired by the time the sweep may look, so its verified send
    // gets recorded `Unknown` and its history rolled back.
    expect(lease?.getTime()).not.toBe(NOW.getTime() + 5 * 60_000);
    // It is derived from the wall clock at the moment of the renewal.
    const expected = before + 5 * 60_000;
    expect(Math.abs((lease as Date).getTime() - expected)).toBeLessThan(60_000);
  });

  it("does NOT dispatch — and does NOT clear the lease — when the renewal CAS is lost", async () => {
    reset();
    const seeded = await seedItem();
    const stream = `send-${seeded.itemId}`;
    const stolen = new Date(NOW.getTime() + 9 * 60_000);

    const result = await act(
      {
        itemId: seeded.itemId,
        actionId: REMOTE_ACTION_ID,
        requestId: `r-leaselost-${seeded.itemId}`,
        args: { streamKey: stream },
      },
      {
        ...options,
        // Another sender takes the row between the claim and the renewal.
        hooks: { afterClaimCommit: () => stealSendLease(seeded.itemId, stolen).then(() => undefined) },
      }
    );

    // NOTHING was sent: the renewal is above the send.
    expect(remote.controls.executeCalls).toBe(0);
    expect(await signalCount(stream)).toBe(0);
    expect(result).toMatchObject({ outcome: "unknown", resultCode: "outcome_unknown" });
    expect((await commandsForItem(seeded.itemId))[0].status).toBe("Unknown");
    // AND the other sender's lease is untouched — clearing a lease this process
    // just proved it does not hold is the anti-fabrication rule inverted.
    expect((await itemRow(seeded.itemId)).sendLeaseExpiresAt).toEqual(stolen);
  });

  it("rolls the send history BACK when the settle CAS is lost (FinalizeLostRace)", async () => {
    reset();
    remote.controls.stealCommandDuringRecord = true;
    const seeded = await seedItem();
    const stream = `send-${seeded.itemId}`;

    const result = await act(
      {
        itemId: seeded.itemId,
        actionId: REMOTE_ACTION_ID,
        requestId: `r-lostcas-${seeded.itemId}`,
        args: { streamKey: stream },
      },
      options
    );

    expect(remote.controls.recordCalls).toBe(1);
    // The event row was written and then DIED with the transaction whose status
    // flip it belonged to. An event without a flip is fabricated history.
    expect(await signalCount(stream)).toBe(0);
    // The answer comes from the winner's row, not from an assertion over it.
    expect(result.outcome).toBe("rejected");
    expect((await commandsForItem(seeded.itemId))[0].status).toBe("Rejected");
  });

  it("two CONCURRENT resumes of the same key produce ONE dispatch", async () => {
    reset();
    const seeded = await seedItem();
    const stream = `send-${seeded.itemId}`;
    const call = () =>
      act(
        {
          itemId: seeded.itemId,
          actionId: REMOTE_ACTION_ID,
          requestId: `r-race-${seeded.itemId}`,
          args: { streamKey: stream },
        },
        options
      );

    await Promise.all([call(), call()]);

    expect(remote.controls.executeCalls).toBe(1);
    expect(await signalCount(stream)).toBe(1);
    expect(await commandsForItem(seeded.itemId)).toHaveLength(1);
  });
});

describe.skipIf(!HAS_DB)("inbox remote lane — the reconciler", () => {
  it("crash between TX A and TX A2: provably never dispatched → Rejected, item RELEASED", async () => {
    reset();
    const seeded = await seedItem();
    const stream = `send-${seeded.itemId}`;

    // A process death in the window: TX A has committed, TX A2 never ran.
    await expect(
      act(
        {
          itemId: seeded.itemId,
          actionId: REMOTE_ACTION_ID,
          requestId: `r-crashA-${seeded.itemId}`,
          args: { streamKey: stream },
        },
        {
          ...options,
          hooks: {
            afterClaimCommit: async () => {
              throw new Error("process died before the dispatch stamp");
            },
          },
        }
      )
    ).rejects.toThrow(/process died before the dispatch stamp/);

    const stuck = (await commandsForItem(seeded.itemId))[0];
    expect(stuck).toMatchObject({ status: "Processing", dispatchedAt: null });
    const claimed = await itemRow(seeded.itemId);
    expect(claimed.state).toBe("Processing");
    // The lease is LIVE, so the sweep must write nothing at all yet.
    expect(claimed.sendLeaseExpiresAt).not.toBeNull();
    // Command.updatedAt is database wall time, while NOW is the action's
    // logical clock. Step just past the stored row so the stale-row query sees
    // it, but remain inside the independently asserted live send lease.
    const earlyAt = new Date(stuck.updatedAt.getTime() + 1);
    expect(claimed.sendLeaseExpiresAt!.getTime()).toBeGreaterThan(earlyAt.getTime());
    const early = await reconcileInboxCommands(ORG_ID, earlyAt, {
      stuckMs: 0,
      resolve: fakeResolve([remote]),
    });
    expect(early.leaseHeld).toBeGreaterThanOrEqual(1);
    expect(early.terminatedNeverDispatched).toBe(0);
    expect((await commandsForItem(seeded.itemId))[0].status).toBe("Processing");

    // Once the lease has expired, the missing stamp PROVES nothing was sent.
    const summary = await reconcileInboxCommands(ORG_ID, LATER, {
      stuckMs: 0,
      resolve: fakeResolve([remote]),
    });
    expect(summary.terminatedNeverDispatched).toBe(1);
    expect(remote.controls.executeCalls).toBe(0);
    expect(await signalCount(stream)).toBe(0);

    const settled = (await commandsForItem(seeded.itemId))[0];
    expect(settled).toMatchObject({ status: "Rejected", resultCode: "never_dispatched" });
    const released = await itemRow(seeded.itemId);
    expect(released.state).toBe("Open");
    expect(released.executionState).toBe("NotStarted");
    expect(released.sendLeaseExpiresAt).toBeNull();
  });

  it("crash between the send and TX B: Unknown, and NEVER retried", async () => {
    reset();
    remote.controls.throwOnRecord = true;
    const seeded = await seedItem();
    const stream = `send-${seeded.itemId}`;

    await expect(
      act(
        {
          itemId: seeded.itemId,
          actionId: REMOTE_ACTION_ID,
          requestId: `r-crashB-${seeded.itemId}`,
          args: { streamKey: stream },
        },
        options
      )
    ).rejects.toThrow(/process died after the send/);

    // The send HAPPENED; TX B did not commit, so its history row is gone too.
    expect(remote.controls.executeCalls).toBe(1);
    expect(await signalCount(stream)).toBe(0);
    const stuck = (await commandsForItem(seeded.itemId))[0];
    expect(stuck).toMatchObject({ status: "Processing" });
    expect(stuck.dispatchedAt).toEqual(NOW);

    const summary = await reconcileInboxCommands(ORG_ID, LATER, {
      stuckMs: 0,
      resolve: fakeResolve([remote]),
    });
    expect(summary.movedToUnknown).toBe(1);
    // NEVER retried: the reconciler has no code path that calls execute().
    expect(remote.controls.executeCalls).toBe(1);

    const reconciled = (await commandsForItem(seeded.itemId))[0];
    expect(reconciled).toMatchObject({ status: "Unknown", resultCode: "outcome_unknown" });
    const item = await itemRow(seeded.itemId);
    expect(item.state).toBe("Blocked");
    expect(item.executionState).toBe("Unverified");
    expect(item.resolvedAt).toBeNull();

    // A SECOND sweep changes nothing — Unknown is not re-interpreted.
    const again = await reconcileInboxCommands(ORG_ID, LATER, {
      stuckMs: 0,
      resolve: fakeResolve([remote]),
    });
    expect(again.movedToUnknown).toBe(0);
    expect((await commandsForItem(seeded.itemId))[0].status).toBe("Unknown");
    expect(remote.controls.executeCalls).toBe(1);
  });
});
