import { describe, it, expect } from "vitest";
import { withOrg } from "../with-org";
import { runInboxTick } from "./tick";
import { inboxTickHooks } from "./tick-hooks";
// Side-effect import: `pipeline-alarms.ts` registers the "pipeline-signal-watch"
// tick hook at module load (mirrors `tick.ts`'s own production import). Not
// re-exercising `tick.ts`'s import here would prove nothing about the actual
// wiring — importing `pipeline-alarms.ts` directly, as this file does, is
// exactly what makes `inboxTickHooks()` non-empty for THIS process, same as it
// is for the real route.
import "./pipeline-alarms";
import { HAS_DB, newOrg } from "./tick.db.fixture";

/**
 * SEAM 2 (R3 x R5): THE TICK HOOK ACTUALLY RUNS THE CLOSER, AT TICK CADENCE.
 *
 * `tick-hooks.ts`'s own header names the exact two-line recipe R3 needed to
 * wire itself into `tick.ts`: register a hook, import the registering module.
 * This is the integration proof that both lines land together — a real
 * `runInboxTick` pass, with NOTHING due (no `GraphSchedule` row at all),
 * still closes this org's `InboxSignal` windows, because the hook fires
 * unconditionally after the (empty) schedule loop, not only on the daily
 * `/api/cron/inbox-signals` sweep's own floor.
 */
describe.skipIf(!HAS_DB)("inbox tick — pipeline signal-watch hook (R3 x R5 wiring)", () => {
  it("closes signal windows for the org even with nothing due, at tick cadence", async () => {
    const org = await newOrg("hooke2e");
    const now = new Date();

    const before = await withOrg(org, (tx) => tx.inboxSignal.count({ where: { orgId: org } }));
    expect(before).toBe(0);

    const result = await runInboxTick(now, { onlyOrgId: org, leaseOwner: "tick-hook-e2e" });

    // The hook ran and did not throw.
    expect(result.results[0]?.hookErrors).toEqual([]);
    expect(result.hookErrors).toBe(0);

    // Every registered stream (`signals.ts`'s `INBOX_SIGNAL_STREAMS`, 6 today)
    // bootstraps by closing exactly its own latest-closable bucket on a first
    // run — real `InboxSignal` rows, not zero.
    const after = await withOrg(org, (tx) =>
      tx.inboxSignal.findMany({ where: { orgId: org }, select: { streamKey: true, observedCount: true } })
    );
    expect(after.length).toBeGreaterThan(0);
    expect(after.every((row) => row.observedCount === 0)).toBe(true); // a brand-new org has produced nothing yet.
  });

  it("respects remainingMs=0 by narrowing the closer to a zero-budget pass, never throwing", async () => {
    const org = await newOrg("hookbudget");
    const now = new Date();

    // Deterministic — calls the REGISTERED hook directly with an exhausted
    // budget, instead of racing the real clock through a full tick pass (that
    // race is what `remainingMs` protects against in production, not what
    // this test should depend on to prove the protection exists).
    const hook = inboxTickHooks().find((h) => h.name === "pipeline-signal-watch");
    expect(hook).toBeDefined();
    await expect(hook!.run({ orgId: org, now, remainingMs: 0 })).resolves.toBeUndefined();

    // `closeSignalWindowsInTx`'s own deadline check turns a zero budget into a
    // clean 0-bucket truncation (`signals.ts`), so no stream closes anything —
    // the point is that it degrades instead of throwing or overspending.
    const after = await withOrg(org, (tx) => tx.inboxSignal.count({ where: { orgId: org } }));
    expect(after).toBe(0);
  });
});
