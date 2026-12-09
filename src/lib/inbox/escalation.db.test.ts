import { describe, it, expect, beforeAll, afterAll } from "vitest";
import prisma from "../db";
import { withOrg } from "../with-org";
import { PRIORITY_TIERS } from "./contract";
import { inboxPriorityRank, tierForRank } from "./priority-rank";
import {
  runInboxEscalationSweep,
  promoteTier,
  INBOX_STALE_FLAG_DAYS,
  INBOX_ESCALATION_DAYS,
} from "./escalation";

/**
 * THE STALE-ESCALATION SWEEP, AGAINST REAL POSTGRES.
 *
 * The properties worth proving are all about guarded writes and the columns they
 * do NOT touch, and neither survives a hand-written fake:
 *
 *  · the 7-day flag is a FLAG — no state, no rank, no version;
 *  · the 30-day promotion moves state AND tier AND rank together, because the
 *    read path sorts by the integer and a tier moved without its rank is a
 *    promotion nobody can see;
 *  · `version` / `sourceFingerprint` never move (contract §1.3) — a background
 *    re-rank that bumped the CAS token would 409 every open decision;
 *  · a card the sweep is not entitled to (`Suppressed`, `Processing`) is left
 *    alone, and the sweep is idempotent on a second pass.
 */

const HAS_DB = !!process.env.DATABASE_URL;
const d = HAS_DB ? describe : describe.skip;

const RUN = `esc_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
const ORG = `${RUN}_org`;
const NOW = new Date("2026-08-19T12:00:00.000Z");

function daysAgo(days: number): Date {
  return new Date(NOW.getTime() - days * 24 * 60 * 60 * 1000);
}

async function seed(id: string, over: Record<string, unknown> = {}): Promise<void> {
  await withOrg(ORG, (tx) =>
    tx.inboxItem.create({
      data: {
        id: `${RUN}_${id}`,
        orgId: ORG,
        threadId: `${RUN}_${id}_thread`,
        graphKey: "decide",
        graphVersion: "1.0.0",
        sourceType: "payment-evidence",
        sourceId: `${RUN}_${id}_src`,
        sourceAgent: "recon",
        sourceChannel: "agent",
        kind: "recon_unmatched",
        reasonCode: "seeded",
        entityType: "PaymentEvidence",
        entityId: `${RUN}_${id}_ent`,
        proposedBy: "rule",
        priorityTier: "Review",
        priorityRank: inboxPriorityRank("Review"),
        priorityAt: NOW,
        sourceFingerprint: "v1:seed",
        ...over,
      },
    })
  );
}

function read(id: string) {
  return withOrg(ORG, (tx) =>
    tx.inboxItem.findFirst({
      where: { orgId: ORG, id: `${RUN}_${id}` },
      select: {
        state: true,
        priorityTier: true,
        priorityRank: true,
        staleFlaggedAt: true,
        escalatedAt: true,
        version: true,
        sourceFingerprint: true,
      },
    })
  );
}

d("inbox escalation sweep — against real Postgres", () => {
  beforeAll(async () => {
    await prisma.organization.create({ data: { id: ORG, name: `escalation ${RUN}` } });
    // Fresh: younger than the flag window. Must be untouched.
    await seed("fresh", { firstSeenAt: daysAgo(1) });
    // Stale: past 7d, before 30d. Flag only.
    await seed("stale", { firstSeenAt: daysAgo(INBOX_STALE_FLAG_DAYS + 1) });
    // Old: past 30d. Flag AND promote.
    await seed("old", { firstSeenAt: daysAgo(INBOX_ESCALATION_DAYS + 1) });
    // Old but SUPPRESSED — a human hid it on purpose.
    await seed("snoozed", {
      firstSeenAt: daysAgo(INBOX_ESCALATION_DAYS + 5),
      state: "Suppressed",
      suppressedUntil: new Date(NOW.getTime() + 86_400_000),
      suppressReason: "not now",
    });
    // Old but PROCESSING — a live command holds it.
    await seed("claimed", {
      firstSeenAt: daysAgo(INBOX_ESCALATION_DAYS + 5),
      state: "Processing",
    });
  });

  afterAll(async () => {
    await prisma.$executeRawUnsafe(`DELETE FROM "InboxItem" WHERE "orgId" = $1`, ORG);
    await prisma.$executeRawUnsafe(`DELETE FROM "AuditLog" WHERE "orgId" = $1`, ORG);
    await prisma.organization.deleteMany({ where: { id: ORG } });
  });

  it("flags at 7 days, promotes at 30, and leaves a fresh card alone", async () => {
    const summary = await runInboxEscalationSweep(ORG, NOW);
    expect(summary.rowErrors).toBe(0);
    expect(summary.flagged).toBe(2); // stale + old
    expect(summary.escalated).toBe(1); // old only

    const fresh = await read("fresh");
    expect(fresh?.staleFlaggedAt).toBeNull();
    expect(fresh?.state).toBe("Open");

    const stale = await read("stale");
    expect(stale?.staleFlaggedAt).not.toBeNull();
    // A FLAG, not a promotion: state, tier and rank are all untouched.
    expect(stale?.state).toBe("Open");
    expect(stale?.priorityTier).toBe("Review");
    expect(stale?.priorityRank).toBe(inboxPriorityRank("Review"));
    expect(stale?.escalatedAt).toBeNull();
  });

  it("moves state, tier AND rank together on promotion", async () => {
    const old = await read("old");
    expect(old?.state).toBe("Escalated");
    expect(old?.escalatedAt).not.toBeNull();
    expect(old?.priorityTier).toBe("Today"); // Review → Today
    // THE RANK MOVED WITH IT. A tier that changed without its rank would change
    // the chip and not the ORDER — the read path sorts by this integer only.
    expect(old?.priorityRank).toBe(inboxPriorityRank("Today"));
    expect(tierForRank(old!.priorityRank)).toBe("Today");
  });

  it("NEVER touches version or sourceFingerprint (contract §1.3)", async () => {
    // A background re-rank that bumped the CAS token would 409 every decision
    // the owner has open. This is the assertion that keeps that true.
    for (const id of ["stale", "old"]) {
      const row = await read(id);
      expect(row?.version, `${id} version moved`).toBe(1);
      expect(row?.sourceFingerprint, `${id} fingerprint moved`).toBe("v1:seed");
    }
  });

  it("leaves a SUPPRESSED or PROCESSING card alone however old it is", async () => {
    const snoozed = await read("snoozed");
    expect(snoozed?.state).toBe("Suppressed");
    expect(snoozed?.escalatedAt).toBeNull();
    // Un-hiding a card a human deliberately hid would make the snooze a no-op —
    // the 68/88 failure this spine's suppression rules exist to prevent.
    expect(snoozed?.staleFlaggedAt).toBeNull();

    const claimed = await read("claimed");
    expect(claimed?.state).toBe("Processing");
    expect(claimed?.escalatedAt).toBeNull();
  });

  it("is IDEMPOTENT — a second pass promotes nothing and re-ages nothing", async () => {
    const before = await read("old");
    const summary = await runInboxEscalationSweep(ORG, NOW);
    expect(summary.flagged).toBe(0);
    expect(summary.escalated).toBe(0);
    const after = await read("old");
    // `escalatedAt` is stamped once. If a re-run could re-stamp it, a card's age
    // would reset every tick and it could never be found as old again.
    expect(after?.escalatedAt?.toISOString()).toBe(before?.escalatedAt?.toISOString());
    expect(after?.priorityRank).toBe(before?.priorityRank);
  });

  it("writes a fail-closed critical audit for every promotion", async () => {
    const audits = await prisma.auditLog.findMany({
      where: { orgId: ORG, action: "inbox.escalation.promote" },
      select: { entityId: true },
    });
    // The system moved a card the owner never touched; §7 holds that to the same
    // bar as auto-resolve — it must be reconstructible from the audit trail.
    expect(audits.map((a) => a.entityId)).toEqual([`${RUN}_old`]);
  });
});

describe("promoteTier — the ladder, and its two closed ends", () => {
  it("steps exactly one tier up", () => {
    expect(promoteTier("Later")).toBe("Review");
    expect(promoteTier("Review")).toBe("Today");
    expect(promoteTier("Today")).toBe("Now");
  });

  it("REFUSES to promote into Pipeline, however old the card", () => {
    // `Pipeline` means INTAKE IS BROKEN (contract §8). An old recon card ageing
    // into the tier that says "every dollar figure below this is a lie" would be
    // a fabricated infrastructure alarm.
    expect(promoteTier("Now")).toBe("Now");
    expect(promoteTier("Pipeline")).toBe("Pipeline");
  });

  it("covers every declared tier without falling off either end", () => {
    for (const tier of PRIORITY_TIERS) {
      const next = promoteTier(tier);
      expect(PRIORITY_TIERS).toContain(next);
      expect(PRIORITY_TIERS.indexOf(next)).toBeLessThanOrEqual(PRIORITY_TIERS.indexOf(tier));
    }
  });
});
