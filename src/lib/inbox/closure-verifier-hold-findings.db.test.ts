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
import { runInboxClosureVerify, INBOX_CLOSURE_VERIFY_STREAM_KEY } from "./closure-verifier";
import { readClosureVerifierMode, INBOX_CLOSURE_VERIFY_MODE_KEY } from "./closure-verifier-mode";

/**
 * THE HOLD-REVIEW REMEDIATION TESTS, against a real Postgres — split out of
 * `./closure-verifier.db.test.ts` at the 600-LOC ceiling
 * (`docs/ENGINEERING_STANDARDS.md` "Limits"). The core auto-resolve/reopen/
 * report-mode/idempotency tests live in the parent file; this file covers the
 * eight findings from the HOLD review of that PR's first cut, one describe
 * block per finding (or the ones that needed DB proof — #5/#6/#8 are
 * structural and covered by inspection + the parent file's own regression
 * suite continuing to pass end-to-end).
 *
 * Same fixture shape as the parent file, deliberately duplicated rather than
 * shared: a `describe.skipIf` file importing helpers from ANOTHER test file
 * would couple two independently reviewable test suites' lifecycles, which
 * is exactly the coupling `./spine-schema.db.fixture.ts` exists to avoid for
 * production code — the same principle applies to fixtures.
 */

const RUN = `inboxr8hf_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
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

beforeEach(() => {
  verdicts = new Map();
  clearClosureObserversForTest();
  registerClosureObserver({ kind: OBSERVED_KIND, observe: async (_tx, _orgId, item) => fixtureObservation(item.id) });
});

afterEach(() => {
  clearClosureObserversForTest();
});

async function auditRowsFor(orgId: string, action: string, entityId: string) {
  return withOrg(orgId, (tx) => tx.auditLog.findMany({ where: { orgId, action, entityId } }));
}

// ---------------------------------------------------------------------------
// HOLD review finding #1 (HIGH) — reopen blocked by a live sibling's slot
// ---------------------------------------------------------------------------

describe.skipIf(!HAS_DB)("reopenContradictedItem — slot collision (HOLD review finding #1)", () => {
  const ORG_SLOT = `${RUN}slot`;

  beforeAll(async () => {
    if (!HAS_DB) return;
    await createOrg(ORG_SLOT, `Inbox R8 slot collision ${ORG_SLOT}`);
  });
  afterAll(async () => {
    if (!HAS_DB) return;
    await dropOrg(ORG_SLOT);
  });

  it("blocks the reopen when a live OPEN sibling holds the same source slot — the contradiction still survives on the row, and the sibling is untouched", async () => {
    const openId = `${RUN}_slot_open`;
    const resolvedId = `${RUN}_slot_resolved`;
    const sharedSource = `${RUN}_shared_src_1`;
    const resolvedAt = new Date(NOW.getTime() - 2 * 24 * 60 * 60_000);

    await createItem(
      ORG_SLOT,
      itemFields(ORG_SLOT, openId, {
        kind: OBSERVED_KIND,
        state: "Open",
        sourceType: "fixture-source",
        sourceId: sharedSource,
      })
    );
    await createItem(
      ORG_SLOT,
      itemFields(ORG_SLOT, resolvedId, {
        kind: OBSERVED_KIND,
        state: "Resolved",
        resolvedAt,
        outcomeCode: "human_decision",
        outcomeVerifiedAt: resolvedAt,
        sourceType: "fixture-source",
        sourceId: sharedSource,
      })
    );
    verdicts.set(resolvedId, "contradicted");

    const summary = await runInboxClosureVerify(ORG_SLOT, NOW, { mode: "enforce" });
    expect(summary.wouldReopen).toBe(1);
    expect(summary.reopened).toBe(0);
    expect(summary.reopenBlockedBySlot).toBe(1);
    // Never folded into the anonymous error count.
    expect(summary.rowErrors).toBe(0);

    const resolvedRow = await withOrg(ORG_SLOT, (tx) =>
      tx.inboxItem.findUniqueOrThrow({ where: { id: resolvedId } })
    );
    expect(resolvedRow.state).toBe("Resolved"); // never actually reopened.
    expect(resolvedRow.observedContradictionAt).not.toBeNull();
    expect(resolvedRow.driftReason).toContain("BLOCKED");
    // reopenedCount does NOT increment on a blocked reopen — it never reopened.
    expect(resolvedRow.reopenedCount).toBe(0);

    const openRow = await withOrg(ORG_SLOT, (tx) => tx.inboxItem.findUniqueOrThrow({ where: { id: openId } }));
    expect(openRow.state).toBe("Open");
    expect(openRow.observedContradictionAt).toBeNull(); // the sibling is completely untouched.

    const blockedAudits = await auditRowsFor(ORG_SLOT, "inbox.closure_verifier.reopen_blocked", resolvedId);
    expect(blockedAudits).toHaveLength(1);
    expect(await auditRowsFor(ORG_SLOT, "inbox.closure_verifier.reopen", resolvedId)).toHaveLength(0);
  });

  it("two Resolved siblings sharing a source, BOTH contradicted, in ONE sweep: the first (oldest-touched) wins the slot, the second is blocked", async () => {
    const firstId = `${RUN}_slot_first`;
    const secondId = `${RUN}_slot_second`;
    const sharedSource = `${RUN}_shared_src_2`;
    const resolvedAt = new Date(NOW.getTime() - 3 * 24 * 60 * 60_000);

    await createItem(
      ORG_SLOT,
      itemFields(ORG_SLOT, firstId, {
        kind: OBSERVED_KIND,
        state: "Resolved",
        resolvedAt,
        outcomeCode: "human_decision",
        outcomeVerifiedAt: resolvedAt,
        sourceType: "fixture-source-2",
        sourceId: sharedSource,
        updatedAt: new Date(NOW.getTime() - 60_000),
      })
    );
    await createItem(
      ORG_SLOT,
      itemFields(ORG_SLOT, secondId, {
        kind: OBSERVED_KIND,
        state: "Resolved",
        resolvedAt,
        outcomeCode: "human_decision",
        outcomeVerifiedAt: resolvedAt,
        sourceType: "fixture-source-2",
        sourceId: sharedSource,
        updatedAt: new Date(NOW.getTime() - 30_000),
      })
    );
    verdicts.set(firstId, "contradicted");
    verdicts.set(secondId, "contradicted");

    const summary = await runInboxClosureVerify(ORG_SLOT, NOW, { mode: "enforce" });
    expect(summary.wouldReopen).toBe(2);
    expect(summary.reopened).toBe(1);
    expect(summary.reopenBlockedBySlot).toBe(1);

    const firstRow = await withOrg(ORG_SLOT, (tx) => tx.inboxItem.findUniqueOrThrow({ where: { id: firstId } }));
    const secondRow = await withOrg(ORG_SLOT, (tx) => tx.inboxItem.findUniqueOrThrow({ where: { id: secondId } }));
    // Exactly one of the pair reopened; the other is blocked-but-marked. Both
    // processed inside the SAME `runInboxClosureVerify` call.
    const states = [firstRow.state, secondRow.state].sort();
    expect(states).toEqual(["Open", "Resolved"]);
    const blocked = firstRow.state === "Resolved" ? firstRow : secondRow;
    expect(blocked.observedContradictionAt).not.toBeNull();
    expect(blocked.driftReason).toContain("BLOCKED");
  });
});

// ---------------------------------------------------------------------------
// HOLD review finding #2 (MED) — report-mode truncation flag
// ---------------------------------------------------------------------------

describe.skipIf(!HAS_DB)("truncation flag (HOLD review finding #2)", () => {
  const ORG_TRUNC = `${RUN}trunc`;

  beforeAll(async () => {
    if (!HAS_DB) return;
    await createOrg(ORG_TRUNC, `Inbox R8 truncation ${ORG_TRUNC}`);
  });
  afterAll(async () => {
    if (!HAS_DB) return;
    await dropOrg(ORG_TRUNC);
  });

  it("flags TRUNCATED (summary + the durable InboxSignal row) when a phase's scan returns exactly batchSize rows", async () => {
    const batchSize = 2;
    for (let i = 0; i < batchSize; i++) {
      await createItem(ORG_TRUNC, itemFields(ORG_TRUNC, `${RUN}_trunc_open_${i}`, { kind: OBSERVED_KIND, state: "Open" }));
    }

    const summary = await runInboxClosureVerify(ORG_TRUNC, NOW, { mode: "report", batchSize });
    expect(summary.openScanned).toBe(batchSize);
    expect(summary.truncated).toBe(true);

    const bucket = await prisma.inboxSignal.findFirst({
      where: { orgId: ORG_TRUNC, streamKey: INBOX_CLOSURE_VERIFY_STREAM_KEY },
    });
    expect(bucket?.truncated).toBe(true);
  });

  it("does NOT flag truncated when a phase's scan returns FEWER than batchSize rows", async () => {
    // A generous batchSize relative to whatever this org has accumulated —
    // this org's own prior test left exactly 2 Open rows behind.
    const laterNow = new Date(NOW.getTime() + 60 * 60_000);
    const summary = await runInboxClosureVerify(ORG_TRUNC, laterNow, { mode: "report", batchSize: 50 });
    expect(summary.truncated).toBe(false);

    const bucket = await prisma.inboxSignal.findFirst({
      where: { orgId: ORG_TRUNC, streamKey: INBOX_CLOSURE_VERIFY_STREAM_KEY },
      orderBy: { bucketStart: "desc" },
    });
    expect(bucket?.truncated).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// HOLD review finding #3 (MED, "W2") — enforce-mode circuit breaker
// ---------------------------------------------------------------------------

describe.skipIf(!HAS_DB)("enforce-mode circuit breaker (HOLD review finding #3)", () => {
  const ORG_CIRCUIT = `${RUN}circuit`;

  beforeAll(async () => {
    if (!HAS_DB) return;
    await createOrg(ORG_CIRCUIT, `Inbox R8 circuit breaker ${ORG_CIRCUIT}`);
  });
  afterAll(async () => {
    if (!HAS_DB) return;
    await dropOrg(ORG_CIRCUIT);
  });

  it("OPENS when wouldAutoResolve exceeds max(5, 25% of openScanned) — mutates NOTHING, writes the report", async () => {
    const ids = Array.from({ length: 6 }, (_, i) => `${RUN}_circuit_open_${i}`);
    for (const id of ids) {
      await createItem(ORG_CIRCUIT, itemFields(ORG_CIRCUIT, id, { kind: OBSERVED_KIND, state: "Open" }));
      verdicts.set(id, "satisfied");
    }

    const summary = await runInboxClosureVerify(ORG_CIRCUIT, NOW, { mode: "enforce" });
    expect(summary.wouldAutoResolve).toBe(6);
    expect(summary.circuitThreshold).toBe(5); // max(5, floor(0.25*6)) = max(5,1) = 5
    expect(summary.circuitOpen).toBe(true);
    expect(summary.autoResolved).toBe(0);

    for (const id of ids) {
      const row = await withOrg(ORG_CIRCUIT, (tx) => tx.inboxItem.findUniqueOrThrow({ where: { id } }));
      expect(row.state).toBe("Open");
    }
    const audits = await withOrg(ORG_CIRCUIT, (tx) =>
      tx.auditLog.findMany({ where: { orgId: ORG_CIRCUIT, action: "inbox.closure_verifier.auto_resolve" } })
    );
    expect(audits).toHaveLength(0);
  });

  it("stays CLOSED — and mutates normally — when wouldAutoResolve is within the threshold", async () => {
    const satisfiedIds = [`${RUN}_circuit_ok_0`, `${RUN}_circuit_ok_1`];
    const idleIds = Array.from({ length: 8 }, (_, i) => `${RUN}_circuit_idle_${i}`);
    for (const id of satisfiedIds) {
      await createItem(ORG_CIRCUIT, itemFields(ORG_CIRCUIT, id, { kind: OBSERVED_KIND, state: "Open" }));
      verdicts.set(id, "satisfied");
    }
    for (const id of idleIds) {
      await createItem(ORG_CIRCUIT, itemFields(ORG_CIRCUIT, id, { kind: OBSERVED_KIND, state: "Open" }));
    }

    // The prior test's 6 items are still Open (never mutated — the circuit was
    // open) but this test's own `verdicts` map is fresh (file-level
    // `beforeEach`), so they read back as "unknown" and contribute 0 here.
    const summary = await runInboxClosureVerify(ORG_CIRCUIT, new Date(NOW.getTime() + 5 * 60_000), {
      mode: "enforce",
    });
    expect(summary.circuitOpen).toBe(false);
    expect(summary.autoResolved).toBe(2);

    for (const id of satisfiedIds) {
      const row = await withOrg(ORG_CIRCUIT, (tx) => tx.inboxItem.findUniqueOrThrow({ where: { id } }));
      expect(row.state).toBe("Resolved");
    }
  });
});

// ---------------------------------------------------------------------------
// HOLD review finding #4 (MED) — malformed-observation guard
// ---------------------------------------------------------------------------

describe.skipIf(!HAS_DB)("malformed observation guard (HOLD review finding #4)", () => {
  const ORG_LAZY = `${RUN}lazy`;
  // ONE KIND PER TEST, deliberately — a shared kind would let a LATER test's
  // observer registration sweep up an EARLIER test's still-Open leftover items
  // (this org accumulates across the `it`s in this block, same as every other
  // describe here), silently inflating that later test's own counts.
  const LAZY_KIND_EMPTY = "fixture_lazy_kind_empty_state";
  const LAZY_KIND_BLANK = "fixture_lazy_kind_blank_reason";
  const LAZY_KIND_WELLFORMED = "fixture_lazy_kind_well_formed";

  beforeAll(async () => {
    if (!HAS_DB) return;
    await createOrg(ORG_LAZY, `Inbox R8 lazy observer ${ORG_LAZY}`);
  });
  afterAll(async () => {
    if (!HAS_DB) return;
    await dropOrg(ORG_LAZY);
  });

  it("a `satisfied` verdict with an EMPTY observedState cannot close a card — a lazy observer is caught, not trusted", async () => {
    registerClosureObserver({
      kind: LAZY_KIND_EMPTY,
      observe: async () => ({
        verdict: "satisfied",
        outcomeCode: "lazy",
        outcomeRef: null,
        observedState: {}, // NO real evidence.
        reason: "lazy observer says so",
      }),
    });
    const id = `${RUN}_lazy_empty_state`;
    await createItem(ORG_LAZY, itemFields(ORG_LAZY, id, { kind: LAZY_KIND_EMPTY, state: "Open" }));

    const summary = await runInboxClosureVerify(ORG_LAZY, NOW, { mode: "enforce" });
    expect(summary.malformedObservation).toBeGreaterThanOrEqual(1);
    expect(summary.wouldAutoResolve).toBe(0);
    expect(summary.autoResolved).toBe(0);

    const item = await withOrg(ORG_LAZY, (tx) => tx.inboxItem.findUniqueOrThrow({ where: { id } }));
    expect(item.state).toBe("Open");
  });

  it("a `satisfied` verdict with a BLANK reason is ALSO caught", async () => {
    registerClosureObserver({
      kind: LAZY_KIND_BLANK,
      observe: async () => ({
        verdict: "satisfied",
        outcomeCode: "lazy",
        outcomeRef: null,
        observedState: { someField: "evidence" },
        reason: "   ", // blank.
      }),
    });
    const id = `${RUN}_lazy_blank_reason`;
    await createItem(ORG_LAZY, itemFields(ORG_LAZY, id, { kind: LAZY_KIND_BLANK, state: "Open" }));

    const summary = await runInboxClosureVerify(ORG_LAZY, NOW, { mode: "enforce" });
    expect(summary.malformedObservation).toBeGreaterThanOrEqual(1);

    const item = await withOrg(ORG_LAZY, (tx) => tx.inboxItem.findUniqueOrThrow({ where: { id } }));
    expect(item.state).toBe("Open");
  });

  it("a WELL-FORMED `satisfied` verdict from a DIFFERENT observer still closes normally — the guard is not overzealous", async () => {
    registerClosureObserver({
      kind: LAZY_KIND_WELLFORMED,
      observe: async () => ({
        verdict: "satisfied",
        outcomeCode: "well_formed",
        outcomeRef: "evidence-ref",
        observedState: { paid: true, amountCents: 1000 },
        reason: "the invoice shows paid with a matching amount",
      }),
    });
    const id = `${RUN}_lazy_well_formed`;
    await createItem(ORG_LAZY, itemFields(ORG_LAZY, id, { kind: LAZY_KIND_WELLFORMED, state: "Open" }));

    const summary = await runInboxClosureVerify(ORG_LAZY, NOW, { mode: "enforce" });
    // The two malformed leftovers from the prior tests are still Open, but the
    // file-level `beforeEach` clears the WHOLE observer registry before every
    // test, so THEIR kinds have no observer here — they read as
    // `unobservableKind`, not `malformedObservation` (that count only fires
    // for a kind that DOES have a registered observer). Only THIS test's own
    // item, under its own distinct kind, exercises the well-formed path.
    expect(summary.unobservableKind).toBeGreaterThanOrEqual(2);
    expect(summary.malformedObservation).toBe(0);
    expect(summary.autoResolved).toBe(1);

    const item = await withOrg(ORG_LAZY, (tx) => tx.inboxItem.findUniqueOrThrow({ where: { id } }));
    expect(item.state).toBe("Resolved");
  });
});

// ---------------------------------------------------------------------------
// HOLD review finding #7 (LOW) — mode parsing is trimmed/lower-cased
// ---------------------------------------------------------------------------

describe.skipIf(!HAS_DB)("readClosureVerifierMode — trim/lowercase (HOLD review finding #7)", () => {
  afterEach(async () => {
    if (!HAS_DB) return;
    await prisma.appConfig.deleteMany({ where: { key: INBOX_CLOSURE_VERIFY_MODE_KEY } });
  });

  it("reads a padded, mixed-case value as enforce", async () => {
    await prisma.appConfig.upsert({
      where: { key: INBOX_CLOSURE_VERIFY_MODE_KEY },
      update: { value: "  Enforce  ", isSecret: false },
      create: { key: INBOX_CLOSURE_VERIFY_MODE_KEY, value: "  Enforce  ", isSecret: false },
    });
    expect(await readClosureVerifierMode()).toBe("enforce");
  });

  it("falls back to report on anything that isn't recognisably enforce, including a typo", async () => {
    await prisma.appConfig.upsert({
      where: { key: INBOX_CLOSURE_VERIFY_MODE_KEY },
      update: { value: "Enforcd", isSecret: false },
      create: { key: INBOX_CLOSURE_VERIFY_MODE_KEY, value: "Enforcd", isSecret: false },
    });
    expect(await readClosureVerifierMode()).toBe("report");
  });
});
