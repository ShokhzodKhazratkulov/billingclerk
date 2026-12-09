import { describe, it, expect, afterEach, vi } from "vitest";
import { withOrg } from "../with-org";
import { advanceNextRunAt, claimSchedule, findDueSchedules } from "./schedules";
import { runInboxTick } from "./tick";
import { clearInboxTickHooksForTest, registerInboxTickHook } from "./tick-hooks";
import {
  HAS_DB,
  agentRunsFor,
  frozenClock,
  newOrg,
  readSchedule,
  runners,
  seedSchedule,
  withLocalPingServer,
} from "./tick.db.fixture";

/**
 * THE TICK'S LEASE, RECEIPT AND BUDGET, AGAINST REAL POSTGRES.
 *
 * WHY THIS FILE IS DB-BACKED AND NOT MOCKED. Every claim this PR makes is a
 * claim about database semantics that a mock would grant for free:
 *
 *  • the LEASE is `updateMany`'s `count === 1` under a concurrent writer —
 *    a mock cannot lose a race, so a mocked test proves nothing about the one
 *    failure mode (two ticks running the same engine for the same tenant) the
 *    lease exists for;
 *  • the claim predicate's NULL branch (`leaseUntil IS NULL OR < now`) is
 *    DEFECT_LOG C-1 in its purest form — SQL's three-valued logic is exactly
 *    what an in-memory filter does NOT reproduce, and getting it wrong means
 *    never-run schedules (i.e. all of them, on day one) are silently skipped;
 *  • `consecutiveFailures: { increment: 1 }` is a database-side read-modify-write;
 *  • DEFECT_LOG C-20 is the standing rule: a raw-database primitive that ships
 *    with zero real-database executions is how this repo has been bitten before.
 *
 * ENGINES ARE ALWAYS FAKES HERE. The tick's contract is scheduling, not
 * reconciliation: the recon and verification engines have their own suites.
 * The fakes let a run be made to throw, to block past its box, or to record
 * that it was called at all — none of which a real engine can be asked to do.
 *
 * The fairness cursor, the deadline and the single-mailbox tenancy gate live in
 * the sibling `tick-fairness.db.test.ts` (600-LOC ceiling); shared plumbing is
 * in `tick.db.fixture.ts`.
 */

afterEach(() => {
  clearInboxTickHooksForTest();
});

describe.skipIf(!HAS_DB)("GraphSchedule lease — the claim is the concurrency control", () => {
  it("two concurrent claims: EXACTLY one wins (count===1), the other sees a lost race", async () => {
    const org = await newOrg("c");
    const now = new Date();
    const { id } = await seedSchedule(org, "recon-sweep", {
      nextRunAt: new Date(now.getTime() - 1_000),
    });
    const leaseUntil = new Date(now.getTime() + 60_000);

    // Two independent transactions racing for the same row. Under READ
    // COMMITTED the loser blocks on the row lock, then re-evaluates this WHERE
    // against the winner's COMMITTED row — sees a live lease — and updates 0.
    const [first, second] = await Promise.all([
      withOrg(org, (tx) =>
        claimSchedule(tx, { orgId: org, scheduleId: id, now, leaseUntil, leaseOwner: "tick-1" })
      ),
      withOrg(org, (tx) =>
        claimSchedule(tx, { orgId: org, scheduleId: id, now, leaseUntil, leaseOwner: "tick-2" })
      ),
    ]);

    expect([first, second].filter(Boolean)).toHaveLength(1);
    const after = await readSchedule(org, id);
    expect(after.leaseOwner).toBe(first ? "tick-1" : "tick-2");
  });

  it("a NULL leaseUntil is claimable (C-1: `lt` alone would drop every never-run row)", async () => {
    const org = await newOrg("d");
    const now = new Date();
    const { id } = await seedSchedule(org, "verify-sweep", {
      nextRunAt: new Date(now.getTime() - 1_000),
      leaseUntil: null,
    });
    const won = await withOrg(org, (tx) =>
      claimSchedule(tx, {
        orgId: org,
        scheduleId: id,
        now,
        leaseUntil: new Date(now.getTime() + 60_000),
        leaseOwner: "null-lease",
      })
    );
    expect(won).toBe(true);

    // Proof that the NULL branch is doing real work: the same predicate WITHOUT
    // it — which is what a `{ leaseUntil: { lt: now } }`-only filter compiles to
    // — matches nothing on a never-leased row.
    const { id: fresh } = await seedSchedule(org, "recon-sweep-secondary", {
      nextRunAt: new Date(now.getTime() - 1_000),
      leaseUntil: null,
    });
    const naive = await withOrg(org, (tx) =>
      tx.graphSchedule.count({ where: { id: fresh, leaseUntil: { lt: now } } })
    );
    expect(naive).toBe(0);
  });

  it("a live lease blocks the claim; an EXPIRED one does not", async () => {
    const org = await newOrg("e");
    const now = new Date();
    const live = await seedSchedule(org, "recon-sweep", {
      nextRunAt: new Date(now.getTime() - 1_000),
      leaseUntil: new Date(now.getTime() + 60_000),
    });
    const expired = await seedSchedule(org, "verify-sweep", {
      nextRunAt: new Date(now.getTime() - 1_000),
      leaseUntil: new Date(now.getTime() - 1),
    });
    const claim = (id: string) =>
      withOrg(org, (tx) =>
        claimSchedule(tx, {
          orgId: org,
          scheduleId: id,
          now,
          leaseUntil: new Date(now.getTime() + 60_000),
          leaseOwner: "second-tick",
        })
      );
    expect(await claim(live.id)).toBe(false);
    expect(await claim(expired.id)).toBe(true);
  });
});

describe.skipIf(!HAS_DB)("due selection", () => {
  it("returns only enabled rows whose nextRunAt has arrived", async () => {
    const org = await newOrg("f");
    const now = new Date();
    const due = await seedSchedule(org, "recon-sweep", {
      nextRunAt: new Date(now.getTime() - 1_000),
    });
    await seedSchedule(org, "verify-sweep", { nextRunAt: new Date(now.getTime() + 600_000) });
    await seedSchedule(org, "retired-graph", {
      nextRunAt: new Date(now.getTime() - 1_000),
      enabled: true,
    });

    const rows = await withOrg(org, (tx) => findDueSchedules(tx, org, now));
    expect(rows.map((r) => r.id)).toEqual([due.id]);
  });
});

describe.skipIf(!HAS_DB)("runInboxTick — the AgentRun receipt and the schedule cursor", () => {
  it("a successful run: Succeeded row with graphKey stamped, lease released, cadence advanced", async () => {
    const org = await newOrg("g");
    const now = new Date();
    const { id } = await seedSchedule(org, "recon-sweep", {
      nextRunAt: new Date(now.getTime() - 1_000),
      cadenceMinutes: 1440,
    });

    const seen: string[] = [];
    const hookRan: string[] = [];
    registerInboxTickHook({
      name: "test-hook",
      run: async ({ orgId }) => {
        hookRan.push(orgId);
      },
    });

    const result = await runInboxTick(now, {
      onlyOrgId: org,
      leaseOwner: "tick-success",
      runners: runners(async (graphKey) => {
        seen.push(graphKey);
        return { status: "ran" };
      }),
    });

    expect(seen).toEqual(["recon-sweep"]);
    expect(hookRan).toEqual([org]);
    expect(result.ran).toBe(1);
    expect(result.claimed).toBe(1);
    expect(result.failed).toBe(0);

    const runs = await agentRunsFor(org);
    expect(runs).toHaveLength(1);
    expect(runs[0].agent).toBe("recon-sweep");
    expect(runs[0].graphKey).toBe("recon-sweep");
    expect(runs[0].status).toBe("Succeeded");
    expect(runs[0].budgetExhausted).toBe(false);
    // NULL, never 0 — no producer writes InboxItem at R5 (C-5).
    expect(runs[0].itemsTouched).toBeNull();

    const after = await readSchedule(org, id);
    expect(after.leaseUntil).toBeNull();
    expect(after.leaseOwner).toBeNull();
    expect(after.lastRunId).toBe(runs[0].id);
    expect(after.nextRunAt.getTime()).toBe(advanceNextRunAt(now, 1440).getTime());
  });

  it("a throwing engine: Failed row, consecutiveFailures increments, then a success RESETS it", async () => {
    const org = await newOrg("h");
    const t0 = new Date();
    const { id } = await seedSchedule(org, "verify-sweep", {
      nextRunAt: new Date(t0.getTime() - 1_000),
      cadenceMinutes: 10,
    });

    const boom = runners(async () => {
      throw Object.assign(new Error("engine down"), { code: "ENGINE_DOWN" });
    });

    await runInboxTick(t0, { onlyOrgId: org, leaseOwner: "tick-fail-1", runners: boom });
    expect((await readSchedule(org, id)).consecutiveFailures).toBe(1);

    // The failed run advanced nextRunAt by its cadence (no hot loop), so the
    // second pass has to happen after that instant.
    const t1 = new Date(advanceNextRunAt(t0, 10).getTime() + 1_000);
    await runInboxTick(t1, { onlyOrgId: org, leaseOwner: "tick-fail-2", runners: boom });
    expect((await readSchedule(org, id)).consecutiveFailures).toBe(2);

    const t2 = new Date(advanceNextRunAt(t1, 10).getTime() + 1_000);
    await runInboxTick(t2, {
      onlyOrgId: org,
      leaseOwner: "tick-ok",
      runners: runners(async () => ({ status: "ran" })),
    });
    const after = await readSchedule(org, id);
    expect(after.consecutiveFailures).toBe(0);
    expect(after.leaseUntil).toBeNull();

    const runs = await agentRunsFor(org);
    expect(runs.map((r) => r.status)).toEqual(["Failed", "Failed", "Succeeded"]);
    expect(runs[0].errorCode).toBe("ENGINE_DOWN");
    expect(runs[0].graphKey).toBe("verify-sweep");
  });

  it("a settle that matches NO row is reported as unsettled and does not abort the org's other graphs", async () => {
    const org = await newOrg("p");
    const now = new Date();
    await seedSchedule(org, "recon-sweep", {
      nextRunAt: new Date(now.getTime() - 1_000),
      cadenceMinutes: 60,
    });
    await seedSchedule(org, "verify-sweep", {
      nextRunAt: new Date(now.getTime() - 1_000),
      cadenceMinutes: 60,
    });

    const result = await runInboxTick(now, {
      onlyOrgId: org,
      leaseOwner: "tick-settle",
      runners: runners(async (graphKey) => {
        if (graphKey === "recon-sweep") {
          // Simulate the real race: this tick's lease expired while the engine
          // ran and ANOTHER tick took the row over. The settle is guarded on
          // `leaseOwner`, so it must now match nothing.
          await withOrg(org, (tx) =>
            tx.graphSchedule.updateMany({
              where: { orgId: org, graphKey: "recon-sweep" },
              data: { leaseOwner: "some-other-tick" },
            })
          );
        }
        return { status: "ran" };
      }),
    });

    // Both engines ran: the lost settle did NOT abort the org's fan-out — the
    // engine had already finished, so throwing away the remaining graphs would
    // cost real work to preserve nothing.
    expect(result.ran).toBe(2);
    // …and the loss is COUNTED, not swallowed: a run whose bookkeeping never
    // landed is exactly what makes a later duplicate run unexplainable.
    expect(result.unsettled).toBe(1);
    const recon = result.results[0].runs.find((r) => r.graphKey === "recon-sweep");
    const verify = result.results[0].runs.find((r) => r.graphKey === "verify-sweep");
    expect(recon?.settled).toBe(false);
    expect(verify?.settled).toBe(true);
  });

  it("the dead-man pings even when an engine FAILED — it measures liveness, not success", async () => {
    const org = await newOrg("n");
    const now = new Date();
    await seedSchedule(org, "recon-sweep", {
      nextRunAt: new Date(now.getTime() - 1_000),
      cadenceMinutes: 60,
    });

    // A REAL local HTTP server, so this asserts the process emitted a request
    // rather than asserting something about a stubbed `fetch`.
    const { result, hits } = await withLocalPingServer(() =>
      runInboxTick(now, {
        onlyOrgId: org,
        leaseOwner: "tick-deadman",
        runners: runners(async () => {
          throw new Error("engine down");
        }),
      })
    );

    expect(result.failed).toBe(1);
    // THE POINT: a tick with a failed engine still COMPLETED, so the driver is
    // alive and the dead-man must say so. Suppressing it here would make a
    // busy-but-healthy deployment fire the same alarm as one that has stopped
    // existing — and train the operator to ignore it. Success is the Sentry
    // check-in's question, and the route answers it with its `failed` flag.
    expect(result.deadManPinged).toBe(true);
    expect(hits).toEqual(["/tick-ping"]);
  });

  it("an engine that overruns its timebox: budgetExhausted row, nextRunAt=now, lease KEPT", async () => {
    const org = await newOrg("i");
    const now = new Date();
    const { id } = await seedSchedule(org, "verify-sweep", {
      nextRunAt: new Date(now.getTime() - 1_000),
      cadenceMinutes: 30,
    });

    // DETERMINISTIC BY CONSTRUCTION, NOT BY WALL CLOCK. The fake engine blocks
    // on a gate this test controls, so "the tick returned before the engine
    // finished" is an ORDERING fact recorded in `events` — it cannot flip
    // because a remote database made the run slower or faster than a sleep.
    const events: string[] = [];
    let releaseEngine!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseEngine = resolve;
    });
    const engineSettled = { done: false };

    const result = await runInboxTick(now, {
      onlyOrgId: org,
      leaseOwner: "tick-budget",
      clock: frozenClock,
      // 20ms of budget for one due schedule → a 20ms timebox; the floor is
      // lowered so the box can be smaller than the production minimum. The
      // engine cannot possibly finish inside it, because only this test can
      // let it finish at all.
      budgetMs: 20,
      minTimeboxMs: 1,
      leaseTtlMs: 60_000,
      runners: runners(async () => {
        await gate;
        events.push("engine-finished");
        engineSettled.done = true;
        return { status: "ran" };
      }),
    });
    events.push("tick-returned");

    expect(result.budgetExhausted).toBe(1);
    expect(result.ran).toBe(0);
    // The engine was NOT cancelled — it cannot be. The tick merely stopped
    // waiting for it, which is exactly why the lease must not be released.
    expect(events).toEqual(["tick-returned"]);
    expect(engineSettled.done).toBe(false);

    const runs = await agentRunsFor(org);
    expect(runs).toHaveLength(1);
    expect(runs[0].status).toBe("Partial");
    expect(runs[0].budgetExhausted).toBe(true);
    expect(runs[0].errorCode).toBe("budget_exhausted");
    expect(runs[0].graphKey).toBe("verify-sweep");

    const after = await readSchedule(org, id);
    expect(after.nextRunAt.getTime()).toBe(now.getTime());
    expect(after.leaseOwner).toBe("tick-budget");
    expect(after.leaseUntil).not.toBeNull();
    // Failure accounting is untouched: a slow run is not a broken one.
    expect(after.consecutiveFailures).toBe(0);

    // A second tick at the same instant cannot double-run it: the lease it
    // still holds is what stops the resume until that lease expires.
    const second = await runInboxTick(now, {
      onlyOrgId: org,
      leaseOwner: "tick-budget-2",
      clock: frozenClock,
      runners: runners(async () => ({ status: "ran" })),
    });
    expect(second.claimed).toBe(0);
    expect(second.lostRaces).toBe(1);

    // Let the dangling engine finish, and prove the ordering held: the tick
    // returned FIRST, the engine settled AFTER.
    releaseEngine();
    await vi.waitFor(() => expect(engineSettled.done).toBe(true));
    expect(events).toEqual(["tick-returned", "engine-finished"]);
  });

  it("a skipped run is recorded as Skipped with its reason, and still advances the cadence", async () => {
    const org = await newOrg("j");
    const now = new Date();
    const { id } = await seedSchedule(org, "recon-sweep", {
      nextRunAt: new Date(now.getTime() - 1_000),
      cadenceMinutes: 60,
    });

    const result = await runInboxTick(now, {
      onlyOrgId: org,
      leaseOwner: "tick-skip",
      runners: runners(async () => ({ status: "skipped", reason: "automation_disabled" })),
    });
    expect(result.skipped).toBe(1);

    const runs = await agentRunsFor(org);
    expect(runs[0].status).toBe("Skipped");
    expect(runs[0].errorCode).toBe("automation_disabled");
    const after = await readSchedule(org, id);
    expect(after.nextRunAt.getTime()).toBe(advanceNextRunAt(now, 60).getTime());
    expect(after.leaseUntil).toBeNull();
  });
});
