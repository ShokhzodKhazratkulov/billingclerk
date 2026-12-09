import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";
import prisma from "../db";
import { withOrg } from "../with-org";
import { HAS_DB, createOrg, dropOrg } from "./pricing.db.fixture";
import { itemFields, createItem } from "./spine-schema.db.fixture";
import {
  registerClosureObserver,
  clearClosureObserversForTest,
  type ClosureObservation,
  type ClosureVerdict,
} from "./closure-observers";
import {
  runInboxClosureVerify,
  INBOX_CLOSURE_VERIFY_STREAM_KEY,
} from "./closure-verifier";

/**
 * THE CLOSURE VERIFIER, against a real Postgres.
 *
 * No real domain producer registers a `ClosureObserver` in this tree yet (R8
 * ships the mechanism; R9+ wires the first real observer onto it — see
 * `./closure-observers.ts`'s own header). These tests therefore register a
 * FAKE observer for a `kind` that exists only in this file, driven by a
 * controllable map keyed by item id — which is exactly the falsification tool
 * the D3 asymmetry needs: a verdict of `"unknown"` must never resolve or
 * reopen, and only a test that can force that verdict can prove it.
 */

const RUN = `inboxr8cv_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
const ORG = `${RUN}o`;
const NOW = new Date("2026-08-19T12:00:00.000Z");
const OBSERVED_KIND = "fixture_money_item";

let verdicts: Map<string, ClosureVerdict>;

function fixtureObservation(id: string): ClosureObservation {
  const verdict = verdicts.get(id) ?? "unknown";
  return {
    verdict,
    outcomeCode: `fixture_${verdict}`,
    outcomeRef: `ref:${id}`,
    observedState: { fixtureVerdict: verdict },
    reason: `fixture observer reported ${verdict} for ${id}`,
  };
}

beforeAll(async () => {
  if (!HAS_DB) return;
  await createOrg(ORG, `Inbox R8 closure verifier ${ORG}`);
});

afterAll(async () => {
  if (!HAS_DB) return;
  await dropOrg(ORG);
});

beforeEach(() => {
  verdicts = new Map();
  clearClosureObserversForTest();
  registerClosureObserver({ kind: OBSERVED_KIND, observe: async (_tx, _orgId, item) => fixtureObservation(item.id) });
});

afterEach(() => {
  clearClosureObserversForTest();
});

async function seedOpenItem(id: string, over: Record<string, unknown> = {}) {
  await createItem(ORG, itemFields(ORG, id, { kind: OBSERVED_KIND, state: "Open", ...over }));
}

async function seedResolvedItem(id: string, resolvedAt: Date, over: Record<string, unknown> = {}) {
  await createItem(
    ORG,
    itemFields(ORG, id, {
      kind: OBSERVED_KIND,
      state: "Resolved",
      resolvedAt,
      outcomeCode: "human_decision",
      outcomeVerifiedAt: resolvedAt,
      ...over,
    })
  );
}

async function readItem(id: string) {
  return withOrg(ORG, (tx) => tx.inboxItem.findUniqueOrThrow({ where: { id } }));
}

async function auditRows(action: string, entityId: string) {
  return auditRowsFor(ORG, action, entityId);
}

async function auditRowsFor(orgId: string, action: string, entityId: string) {
  return withOrg(orgId, (tx) => tx.auditLog.findMany({ where: { orgId, action, entityId } }));
}

describe.skipIf(!HAS_DB)("runInboxClosureVerify", () => {
  it("auto-resolves an OPEN item on a POSITIVE observation, with a critical audit", async () => {
    const id = `${RUN}_open_sat`;
    await seedOpenItem(id);
    verdicts.set(id, "satisfied");

    const summary = await runInboxClosureVerify(ORG, NOW, { mode: "enforce" });
    expect(summary.wouldAutoResolve).toBe(1);
    expect(summary.autoResolved).toBe(1);

    const item = await readItem(id);
    expect(item.state).toBe("Resolved");
    expect(item.outcomeCode).toBe("observed_satisfied");
    expect(item.resolvedAt).not.toBeNull();
    expect(item.executionState).toBe("Verified");

    const audits = await auditRows("inbox.closure_verifier.auto_resolve", id);
    expect(audits).toHaveLength(1);
  });

  it("ASYMMETRY: an OPEN item with NOTHING OBSERVABLE (`unknown`) does NOT resolve", async () => {
    const id = `${RUN}_open_unknown`;
    await seedOpenItem(id);
    verdicts.set(id, "unknown");

    const summary = await runInboxClosureVerify(ORG, NOW, { mode: "enforce" });
    expect(summary.wouldAutoResolve).toBe(0);
    expect(summary.autoResolved).toBe(0);

    const item = await readItem(id);
    expect(item.state).toBe("Open");
    expect(item.resolvedAt).toBeNull();
  });

  it("FALSIFICATION GUARD: a `contradicted` verdict on an OPEN item never resolves it either", async () => {
    const id = `${RUN}_open_contra`;
    await seedOpenItem(id);
    verdicts.set(id, "contradicted");

    await runInboxClosureVerify(ORG, NOW, { mode: "enforce" });
    const item = await readItem(id);
    expect(item.state).toBe("Open");
  });

  it("REOPENS a Resolved item UNCONDITIONALLY on contradiction, including one resolved by a HUMAN", async () => {
    const id = `${RUN}_resolved_human_contra`;
    const resolvedAt = new Date(NOW.getTime() - 5 * 24 * 60 * 60_000);
    await seedResolvedItem(id, resolvedAt, { outcomeCode: "human_decision" });
    verdicts.set(id, "contradicted");

    const summary = await runInboxClosureVerify(ORG, NOW, { mode: "enforce" });
    expect(summary.wouldReopen).toBe(1);
    expect(summary.reopened).toBe(1);

    const item = await readItem(id);
    expect(item.state).toBe("Open");
    expect(item.reopenedCount).toBe(1);
    expect(item.observedContradictionAt).not.toBeNull();
    // The ORIGINAL resolution is preserved, not overwritten — it is the
    // historical record of what is being contradicted.
    expect(item.outcomeCode).toBe("human_decision");
    expect(item.resolvedAt?.getTime()).toBe(resolvedAt.getTime());

    const audits = await auditRows("inbox.closure_verifier.reopen", id);
    expect(audits).toHaveLength(1);
  });

  it("does NOT reopen a Resolved item whose observation still CONFIRMS it, or is `unknown`", async () => {
    const confirmedId = `${RUN}_resolved_confirmed`;
    const unknownId = `${RUN}_resolved_unknown`;
    const resolvedAt = new Date(NOW.getTime() - 24 * 60 * 60_000);
    await seedResolvedItem(confirmedId, resolvedAt);
    await seedResolvedItem(unknownId, resolvedAt);
    verdicts.set(confirmedId, "satisfied");
    verdicts.set(unknownId, "unknown");

    const summary = await runInboxClosureVerify(ORG, NOW, { mode: "enforce" });
    expect(summary.wouldReopen).toBe(0);
    expect(summary.reopened).toBe(0);

    expect((await readItem(confirmedId)).state).toBe("Resolved");
    expect((await readItem(unknownId)).state).toBe("Resolved");
  });

  it("REPORT MODE writes ZERO item mutations but reports full counts + a durable InboxSignal bucket", async () => {
    const openId = `${RUN}_report_open`;
    const resolvedId = `${RUN}_report_resolved`;
    const resolvedAt = new Date(NOW.getTime() - 24 * 60 * 60_000);
    await seedOpenItem(openId);
    await seedResolvedItem(resolvedId, resolvedAt);
    verdicts.set(openId, "satisfied");
    verdicts.set(resolvedId, "contradicted");

    const summary = await runInboxClosureVerify(ORG, NOW, { mode: "report" });
    expect(summary.mode).toBe("report");
    expect(summary.wouldAutoResolve).toBe(1);
    expect(summary.autoResolved).toBe(0);
    expect(summary.wouldReopen).toBe(1);
    expect(summary.reopened).toBe(0);

    // ZERO item mutations — the load-bearing guarantee.
    expect((await readItem(openId)).state).toBe("Open");
    const resolvedRow = await readItem(resolvedId);
    expect(resolvedRow.state).toBe("Resolved");
    expect(resolvedRow.reopenedCount).toBe(0);
    expect(resolvedRow.observedContradictionAt).toBeNull();

    // No critical audit rows in report mode — nothing was actually decided.
    expect(await auditRows("inbox.closure_verifier.auto_resolve", openId)).toHaveLength(0);
    expect(await auditRows("inbox.closure_verifier.reopen", resolvedId)).toHaveLength(0);

    // The durable report row.
    const bucket = await prisma.inboxSignal.findFirst({
      where: { orgId: ORG, streamKey: INBOX_CLOSURE_VERIFY_STREAM_KEY },
    });
    expect(bucket).not.toBeNull();
    expect(bucket?.observedCount).toBe(2); // wouldAutoResolve + wouldReopen
    expect(bucket?.observedAmountCents).toBeNull();
  });

  it("counts a kind with NO REGISTERED OBSERVER — never guesses at it", async () => {
    const id = `${RUN}_no_observer`;
    await createItem(ORG, itemFields(ORG, id, { kind: "no_observer_registered_for_this_kind", state: "Open" }));

    const summary = await runInboxClosureVerify(ORG, NOW, { mode: "enforce" });
    expect(summary.unobservableKind).toBeGreaterThanOrEqual(1);

    const item = await readItem(id);
    expect(item.state).toBe("Open"); // untouched — never guessed at.
  });

  it("only considers items RESOLVED within the trailing window — an old resolution is out of scope", async () => {
    const id = `${RUN}_old_resolution`;
    const longAgo = new Date(NOW.getTime() - 45 * 24 * 60 * 60_000); // > 30 days
    await seedResolvedItem(id, longAgo);
    verdicts.set(id, "contradicted");

    await runInboxClosureVerify(ORG, NOW, { mode: "enforce", resolvedWindowDays: 30 });
    // Never even scanned: the item's state is untouched and there is no reopen
    // audit for it, regardless of what the rest of this shared org accumulated.
    expect((await readItem(id)).state).toBe("Resolved");
    expect(await auditRows("inbox.closure_verifier.reopen", id)).toHaveLength(0);
  });

  it("is IDEMPOTENT across a same-day re-run: no double-mutation, no double-audit", async () => {
    const id = `${RUN}_idempotent`;
    await seedOpenItem(id);
    verdicts.set(id, "satisfied");

    const first = await runInboxClosureVerify(ORG, NOW, { mode: "enforce" });
    expect(first.autoResolved).toBe(1);

    const laterSameDay = new Date(NOW.getTime() + 30 * 60_000);
    const second = await runInboxClosureVerify(ORG, laterSameDay, { mode: "enforce" });
    // The item is Resolved now, so it is no longer in the OPEN scan at all —
    // the second pass finds nothing to do for it.
    expect(second.autoResolved).toBe(0);
    expect(second.lostRace).toBe(0);

    const audits = await auditRows("inbox.closure_verifier.auto_resolve", id);
    expect(audits).toHaveLength(1); // still exactly one, not two.
  });
});

// The HOLD-review remediation tests (findings #1-#4, #7) live in
// `./closure-verifier-hold-findings.db.test.ts` — split out at the 600-LOC
// ceiling (`docs/ENGINEERING_STANDARDS.md` "Limits").
