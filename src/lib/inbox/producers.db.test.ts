import { describe, it, expect, beforeAll, afterAll } from "vitest";
import prisma from "../db";
import { withOrg } from "../with-org";
import { inboxDedupeKey } from "./contract";
import { inboxPriorityRank } from "./priority-rank";
import { upsertInboxItem, resolveStaleInboxItems, type InboxCardInput } from "./producers";

/**
 * THE PRODUCER, AGAINST REAL POSTGRES (R11).
 *
 * ────────────────────────────────────────────────────────────────────────────
 * WHY EVERY CLAIM HERE NEEDS A DATABASE
 * ────────────────────────────────────────────────────────────────────────────
 * `upsertInboxItem` is the ONLY write path onto the spine, and its three
 * load-bearing properties are all properties of an INDEX, not of TypeScript:
 *
 *  1. THE PARTIAL UNIQUE FIRES. A concurrent producer must land on
 *     `InboxItem_open_dedupe_unique` and be told "already carded" — never
 *     create a second card, never abort the surrounding transaction. The
 *     savepoint is what makes the second half true, and a savepoint that is not
 *     exercised against Postgres is a comment.
 *  2. `version` MOVES ONLY WITH `sourceFingerprint` (contract §1.3). This is the
 *     decision CAS token: a background re-price or re-rank that bumped it would
 *     409 every open decision on the owner's screen. Asserted by re-running the
 *     producer with the SAME fingerprint and a DIFFERENT payload.
 *  3. A RESOLVED ROW RELEASES THE SLOT, and the re-card carries `reopenedCount`.
 *     The whole snooze-holds-its-slot / resolve-releases-it asymmetry
 *     (contract §1.2) is enforced by the index predicate `state <> 'Resolved'`,
 *     and this is the producer half of it.
 *
 * DEFECT_LOG C-20 verbatim: a raw-database primitive that ships with ZERO real
 * database executions is the shape this repo has been bitten by.
 */

const HAS_DB = !!process.env.DATABASE_URL;
const d = HAS_DB ? describe : describe.skip;

const RUN = `prod11_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
const ORG = `${RUN}_org`;
const NOW = new Date("2026-08-19T12:00:00.000Z");

function card(over: Partial<InboxCardInput> = {}): InboxCardInput {
  return {
    sourceAgent: "recon",
    dedupeKey: inboxDedupeKey.recon(`${RUN}_ev`),
    sourceType: "payment-evidence",
    sourceId: `${RUN}_ev`,
    kind: "recon_unmatched",
    reason: "no load carries this reference",
    entityType: "PaymentEvidence",
    entityId: `${RUN}_ev`,
    sourceFingerprint: "v1:fp-a",
    ...over,
  };
}

d("upsertInboxItem — against real Postgres", () => {
  beforeAll(async () => {
    await prisma.organization.create({ data: { id: ORG, name: `producers ${RUN}` } });
  });

  afterAll(async () => {
    await prisma.$executeRawUnsafe(`DELETE FROM "InboxItem" WHERE "orgId" = $1`, ORG);
    await prisma.$executeRawUnsafe(`DELETE FROM "AuditLog" WHERE "orgId" = $1`, ORG);
    await prisma.organization.deleteMany({ where: { id: ORG } });
  });

  it("creates once, then reports `unchanged` WITHOUT touching version", async () => {
    const first = await withOrg(ORG, (tx) => upsertInboxItem(tx, ORG, NOW, card()));
    expect(first.outcome).toBe("created");
    expect(first.itemId).not.toBeNull();

    const second = await withOrg(ORG, (tx) => upsertInboxItem(tx, ORG, NOW, card()));
    expect(second.outcome).toBe("unchanged");
    expect(second.itemId).toBe(first.itemId);

    const row = await withOrg(ORG, (tx) =>
      tx.inboxItem.findFirst({ where: { orgId: ORG, id: first.itemId! }, select: { version: true } })
    );
    expect(row?.version).toBe(1);

    // ONE row, not two. The read is by dedupeKey rather than by id, so it would
    // also catch a second card minted under a colliding key.
    const count = await withOrg(ORG, (tx) =>
      tx.inboxItem.count({
        where: { orgId: ORG, sourceAgent: "recon", dedupeKey: inboxDedupeKey.recon(`${RUN}_ev`) },
      })
    );
    expect(count).toBe(1);
  });

  it("re-ranks an unchanged card under current policy without re-aging or bumping CAS", async () => {
    const before = await withOrg(ORG, (tx) =>
      tx.inboxItem.findFirstOrThrow({
        where: { orgId: ORG, dedupeKey: inboxDedupeKey.recon(`${RUN}_ev`) },
        select: { version: true, priorityAt: true },
      })
    );
    const result = await withOrg(ORG, (tx) =>
      upsertInboxItem(tx, ORG, NOW, card({ priorityTier: "Review" }))
    );
    expect(result.outcome).toBe("unchanged");

    const after = await withOrg(ORG, (tx) =>
      tx.inboxItem.findFirstOrThrow({
        where: { orgId: ORG, id: result.itemId! },
        select: { version: true, priorityAt: true, priorityTier: true, priorityRank: true },
      })
    );
    expect(after.version).toBe(before.version);
    expect(after.priorityAt).toEqual(before.priorityAt);
    expect(after.priorityTier).toBe("Review");
    expect(after.priorityRank).toBe(inboxPriorityRank("Review"));
  });

  it("REFRESHES in place on a content change and leaves `version` alone", async () => {
    // Contract §1.3, and it is the reason `proposalHash` is a separate column
    // from `sourceFingerprint`: the card's CONTENT moved (new prose), the FACTS
    // did not. A version bump here would invalidate the operator's open decision
    // for a cosmetic edit.
    const refreshed = await withOrg(ORG, (tx) =>
      upsertInboxItem(tx, ORG, NOW, card({ reason: "a re-worded explanation" }))
    );
    expect(refreshed.outcome).toBe("refreshed");

    const row = await withOrg(ORG, (tx) =>
      tx.inboxItem.findFirst({
        where: { orgId: ORG, id: refreshed.itemId! },
        select: { version: true, reasonCode: true, sourceFingerprint: true },
      })
    );
    expect(row?.version).toBe(1);
    expect(row?.reasonCode).toBe("a re-worded explanation");
    expect(row?.sourceFingerprint).toBe("v1:fp-a");
  });

  it("BUMPS `version` when — and only when — sourceFingerprint changes", async () => {
    const updated = await withOrg(ORG, (tx) =>
      upsertInboxItem(tx, ORG, NOW, card({ sourceFingerprint: "v1:fp-b" }))
    );
    expect(updated.outcome).toBe("updated");

    const row = await withOrg(ORG, (tx) =>
      tx.inboxItem.findFirst({
        where: { orgId: ORG, id: updated.itemId! },
        select: { version: true, sourceFingerprint: true },
      })
    );
    expect(row?.version).toBe(2);
    expect(row?.sourceFingerprint).toBe("v1:fp-b");
  });

  it("FALSIFICATION: the dedupe guard BITES — a raw insert of a second open card is REFUSED", async () => {
    // The producer's `already-carded` branch is only meaningful if the database
    // would actually have rejected the row. Bypass `upsertInboxItem` entirely
    // and prove the index, not the code path around it.
    const key = inboxDedupeKey.recon(`${RUN}_ev`);
    await expect(
      withOrg(ORG, (tx) =>
        tx.inboxItem.create({
          data: {
            orgId: ORG,
            threadId: `${RUN}_thread_dup`,
            graphKey: "decide",
            graphVersion: "1.0.0",
            sourceType: "payment-evidence",
            // A DIFFERENT source slot, so this can only fail on the dedupe index.
            sourceId: `${RUN}_ev_other`,
            sourceAgent: "recon",
            sourceChannel: "agent",
            kind: "recon_unmatched",
            reasonCode: "duplicate attempt",
            entityType: "PaymentEvidence",
            entityId: `${RUN}_ev`,
            proposedBy: "rule",
            priorityRank: 2000,
            priorityAt: NOW,
            sourceFingerprint: "v1:fp-dup",
            dedupeKey: key,
          },
        })
      )
    ).rejects.toMatchObject({ code: "P2002" });
  });

  it("survives a P2002 on the SOURCE index as `already-carded`, transaction still usable", async () => {
    // THE SECOND INDEX, and the only one the producer's pre-read cannot see
    // coming. `upsertInboxItem` looks up an existing open row by
    // `(sourceAgent, dedupeKey)`; a DIFFERENT dedupeKey pointing at the SAME
    // `(sourceType, sourceId)` therefore takes the CREATE path and lands on
    // `InboxItem_open_source_unique` at the last moment. That is exactly the
    // shape a concurrent producer produces, and it is what the savepoint is for.
    //
    // Without the savepoint the violation aborts the whole Postgres transaction
    // (25P02) and every later statement in the batch fails — which for the recon
    // sweep means a routine concurrent write kills the entire pass. The
    // `stillWorks` read below is what proves it did not.
    const result = await withOrg(ORG, async (tx) => {
      const collided = await upsertInboxItem(
        tx,
        ORG,
        NOW,
        card({
          // A different card CLASS…
          dedupeKey: inboxDedupeKey.recon(`${RUN}_ev_other_class`),
          // …about the SAME source row, which is the slot that is already taken.
          sourceId: `${RUN}_ev`,
          sourceFingerprint: "v1:fp-c",
        })
      );
      // The transaction is STILL ALIVE — this statement would throw 25P02 if the
      // savepoint had not caught the violation.
      const stillWorks = await tx.inboxItem.count({ where: { orgId: ORG } });
      return { collided, stillWorks };
    });
    expect(result.collided.outcome).toBe("already-carded");
    expect(result.collided.itemId).toBeNull();
    expect(result.stillWorks).toBe(1);
  });

  it("re-cards after a resolve, and REMEMBERS that it came back", async () => {
    const key = inboxDedupeKey.recon(`${RUN}_ev`);
    const closed = await withOrg(ORG, (tx) =>
      resolveStaleInboxItems(tx, ORG, NOW, {
        sourceAgent: "recon",
        scopeSourceIds: [`${RUN}_ev`],
        liveFingerprints: new Map(), // nothing live ⇒ the card is stale
        outcomeCode: "stale",
      })
    );
    expect(closed).toHaveLength(1);

    const reborn = await withOrg(ORG, (tx) =>
      upsertInboxItem(tx, ORG, NOW, card({ sourceFingerprint: "v1:fp-again" }))
    );
    expect(reborn.outcome).toBe("created");

    const row = await withOrg(ORG, (tx) =>
      tx.inboxItem.findFirst({
        where: { orgId: ORG, id: reborn.itemId! },
        select: { reopenedCount: true, dedupeKey: true },
      })
    );
    // A finding that resolved and returned is a REOPEN of one episode identity,
    // not an unrelated new fact (contract §7: a contradiction is recorded rather
    // than argued about).
    expect(row?.reopenedCount).toBe(1);
    expect(row?.dedupeKey).toBe(key);
  });

  it("FALSIFICATION: an EMPTY scope closes NOTHING, however stale the card looks", async () => {
    // Absence of evidence may not close anything (D3). A partial sweep that read
    // no rows must not be able to mass-close the queue, and the scope argument is
    // the mechanism — so it is asserted, not assumed.
    const closed = await withOrg(ORG, (tx) =>
      resolveStaleInboxItems(tx, ORG, NOW, {
        sourceAgent: "recon",
        scopeSourceIds: [],
        liveFingerprints: new Map(),
        outcomeCode: "stale",
      })
    );
    expect(closed).toEqual([]);

    const stillOpen = await withOrg(ORG, (tx) =>
      tx.inboxItem.count({
        where: { orgId: ORG, sourceAgent: "recon", state: { not: "Resolved" } },
      })
    );
    expect(stillOpen).toBe(1);
  });
});
