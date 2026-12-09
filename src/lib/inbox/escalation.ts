/**
 * THE STALE-ESCALATION SWEEP — the stage that makes `Escalated` a real state.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * WHY THIS EXISTS (adversarial panel, R11)
 * ────────────────────────────────────────────────────────────────────────────
 * `docs/INBOX_CONTRACT.md` §1 promises, in the state table itself:
 *
 *   | `Escalated` | past the escalation window; promotes a tier, never expires |
 *
 * and `schema.prisma` says of the column pair: "staleFlaggedAt — 7-day visual
 * flag; escalatedAt — 30-day escalation, PROMOTES a tier, NEVER a silent
 * expiry." Before this module, NOTHING in the tree ever wrote either column or
 * the `Escalated` state. The read path listed it, the executor's `fromStates`
 * accepted it, the reconciler reasoned about it — and no card could ever reach
 * it. A promised state that nothing produces is a contract the code does not
 * keep, and it matters MORE after R11, because R11 deleted the AR agent's 7-day
 * age expiry on the explicit grounds that "age PROMOTES a tier" here instead.
 * Deleting the expiry without shipping the promotion would have left old cards
 * doing neither.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * WHAT IT DOES, AND THE TWO RULES IT MAY NOT BREAK
 * ────────────────────────────────────────────────────────────────────────────
 *   · at `STALE_FLAG_DAYS` (7): stamp `staleFlaggedAt`. A VISUAL flag only — no
 *     state change, no re-rank. Idempotent: a positive `staleFlaggedAt: null`
 *     predicate means a re-run cannot re-stamp and cannot re-age a card.
 *   · at `ESCALATION_DAYS` (30): `Open` → `Escalated`, `escalatedAt` stamped,
 *     and the card PROMOTED ONE TIER — with its `priorityRank` re-minted through
 *     `inboxPriorityRank`, because the read path sorts by the INTEGER and a tier
 *     string moved without its rank changes nothing at all (`read.ts`).
 *
 * **AGE IS MEASURED FROM `firstSeenAt`, NEVER `createdAt`.** `firstSeenAt`
 * survives a snooze by design (contract §1.2: "an item that returns from a
 * snooze keeps accruing age, so nothing can be quietly re-aged to look fresh").
 * Measuring from `createdAt` would be identical today and would silently diverge
 * the moment anything re-creates a row.
 *
 * **IT NEVER TOUCHES `version` OR `sourceFingerprint`** (contract §1.3). This is
 * a background re-rank; bumping the CAS token would 409 every decision the owner
 * has open, which is precisely what §1.3 forbids.
 *
 * **IT ONLY PROMOTES `Open`.** A `Processing` card is held by a live command, a
 * `Suppressed` card is deliberately hidden until its snooze expires, and a
 * `Blocked` card is waiting on a precondition the system cannot clear — ageing
 * any of those into `Escalated` would either fight the executor for the row or
 * un-hide something a human deliberately hid.
 *
 * SERVER-ONLY: `withOrg`.
 */
import "server-only";

import type { Prisma } from "@prisma/client";
import { withOrg } from "@/lib/with-org";
import { captureError } from "@/lib/observe";
import { logActionCritical } from "@/lib/audit-critical";
import { systemActor } from "@/lib/audit";
import { PRIORITY_TIERS, type InboxPriorityTier } from "./contract";
import { inboxPriorityRank } from "./priority-rank";
import { registerInboxTickHook } from "./tick-hooks";

/** Days before a card carries the visual "this has been sitting here" flag. */
export const INBOX_STALE_FLAG_DAYS = 7;
/** Days before a card is promoted a tier and marked `Escalated`. */
export const INBOX_ESCALATION_DAYS = 30;

/** Rows per pass. Bounded for the same reason every other sweep here is: an
 *  unbounded read inside a tick is a different risk from a bounded one, and the
 *  sweep is idempotent so the remainder is taken next tick. */
export const INBOX_ESCALATION_BATCH = 500;
export const INBOX_ESCALATION_TICK_BATCH = 200;

export interface InboxEscalationSummary {
  /** Candidates read this pass. */
  scanned: number;
  /** Cards newly stamped `staleFlaggedAt`. */
  flagged: number;
  /** Cards promoted to `Escalated`. */
  escalated: number;
  /** Guarded writes that matched 0 rows — a real decision took the card. */
  lostRace: number;
  rowErrors: number;
}

/**
 * ONE TIER UP, and never past the top. `PRIORITY_TIERS` is ordered
 * highest-first, so promotion is a step toward index 0.
 *
 * `Pipeline` is deliberately unreachable by promotion: it means INTAKE IS BROKEN
 * (contract §8), and an old recon card ageing into the tier that says "the
 * dollar figures below this are lies" would be a false alarm about the pipeline.
 * A card already at `Now` stays at `Now`.
 */
export function promoteTier(tier: InboxPriorityTier): InboxPriorityTier {
  const index = PRIORITY_TIERS.indexOf(tier);
  if (index <= 0) return tier; // unknown, or already Pipeline
  const next = PRIORITY_TIERS[index - 1];
  return next === "Pipeline" ? tier : next;
}

function daysBefore(now: Date, days: number): Date {
  return new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
}

interface EscalationCandidate {
  id: string;
  kind: string;
  priorityTier: string;
  firstSeenAt: Date;
  staleFlaggedAt: Date | null;
  escalatedAt: Date | null;
}

/**
 * Cards old enough for EITHER stage and not already past it. Positive predicates
 * throughout (C-1): `state: "Open"` rather than a negation, and `null` checks on
 * the two stamp columns rather than `{ not: }` on a nullable column.
 */
async function findAgeingItems(
  tx: Prisma.TransactionClient,
  orgId: string,
  now: Date,
  batchSize: number
): Promise<EscalationCandidate[]> {
  return tx.inboxItem.findMany({
    where: {
      orgId,
      state: "Open",
      firstSeenAt: { lt: daysBefore(now, INBOX_STALE_FLAG_DAYS) },
      OR: [{ staleFlaggedAt: null }, { escalatedAt: null }],
    },
    orderBy: { firstSeenAt: "asc" }, // oldest first — the ones that matter most
    take: batchSize,
    select: {
      id: true,
      kind: true,
      priorityTier: true,
      firstSeenAt: true,
      staleFlaggedAt: true,
      escalatedAt: true,
    },
  });
}

/** The visual flag. NO state change, NO re-rank, NO audit: nothing about the
 *  card's meaning moved, so a critical audit row per flagged card would be
 *  noise in the ledger that the real escalations below have to be found in. */
async function flagStale(
  tx: Prisma.TransactionClient,
  orgId: string,
  itemId: string,
  now: Date
): Promise<boolean> {
  const res = await tx.inboxItem.updateMany({
    where: { orgId, id: itemId, state: "Open", staleFlaggedAt: null },
    data: { staleFlaggedAt: now },
  });
  return res.count === 1;
}

/**
 * THE PROMOTION, guarded and audited.
 *
 * `updateMany` pinned on `state: "Open"` AND `escalatedAt: null`, and the count
 * is BRANCHED ON, never discarded — the one-click-two-effects discipline every
 * guarded write in this package follows. A count of 0 means a real decision
 * claimed the card between the read and the write; it is reported as a lost race
 * and left alone, never clobbered.
 *
 * The audit is `logActionCritical` and therefore FAIL-CLOSED: a failed audit
 * aborts the transaction rather than leaving an unaudited state flip. That is
 * the same bar auto-resolve is held to (§7), and for the same reason — this is
 * the system moving a card the owner never touched.
 */
async function escalate(
  tx: Prisma.TransactionClient,
  orgId: string,
  item: EscalationCandidate,
  now: Date
): Promise<boolean> {
  const fromTier = item.priorityTier as InboxPriorityTier;
  const toTier = promoteTier(fromTier);
  const res = await tx.inboxItem.updateMany({
    where: { orgId, id: item.id, state: "Open", escalatedAt: null },
    data: {
      state: "Escalated",
      escalatedAt: now,
      priorityTier: toTier,
      // THE RANK MOVES WITH THE TIER. The read path orders by this integer and
      // never by the tier string (`read.ts`'s header), so a promoted tier whose
      // rank stayed put would change the chip and not the order — a promotion
      // the owner is told about but never sees.
      priorityRank: inboxPriorityRank(toTier),
      // `version` and `sourceFingerprint` are deliberately ABSENT (§1.3).
    },
  });
  if (res.count !== 1) return false;

  await logActionCritical(
    systemActor(orgId, "inbox-escalation"),
    {
      action: "inbox.escalation.promote",
      entityType: "InboxItem",
      entityId: item.id,
      changes: {
        before: { state: "Open", priorityTier: fromTier },
        after: {
          state: "Escalated",
          priorityTier: toTier,
          ageDays: Math.floor((now.getTime() - item.firstSeenAt.getTime()) / 86_400_000),
          kind: item.kind,
        },
      },
    },
    tx
  );
  return true;
}

/**
 * One org's pass. Each card is written in its OWN short transaction so a single
 * lost race or row error cannot cost the whole sweep — the `runInboxSnoozeExpirySweep`
 * shape, followed deliberately.
 */
export async function runInboxEscalationSweep(
  orgId: string,
  now: Date,
  options: { batchSize?: number } = {}
): Promise<InboxEscalationSummary> {
  const batchSize = options.batchSize ?? INBOX_ESCALATION_BATCH;
  const rows = await withOrg(orgId, (tx) => findAgeingItems(tx, orgId, now, batchSize));

  const escalationCutoff = daysBefore(now, INBOX_ESCALATION_DAYS);
  let flagged = 0;
  let escalated = 0;
  let lostRace = 0;
  let rowErrors = 0;

  for (const row of rows) {
    try {
      if (row.staleFlaggedAt === null) {
        const wrote = await withOrg(orgId, (tx) => flagStale(tx, orgId, row.id, now));
        if (wrote) flagged += 1;
      }
      if (row.escalatedAt === null && row.firstSeenAt < escalationCutoff) {
        const wrote = await withOrg(orgId, (tx) => escalate(tx, orgId, row, now));
        if (wrote) escalated += 1;
        else lostRace += 1;
      }
    } catch (e) {
      captureError(e, { scope: "inbox.escalation.row", extra: { orgId, itemId: row.id } });
      rowErrors += 1;
    }
  }

  return { scanned: rows.length, flagged, escalated, lostRace, rowErrors };
}

// ---------------------------------------------------------------------------
// R5 tick-hook wiring
// ---------------------------------------------------------------------------

/** Registered at module import — the same pattern as `./snooze-expiry.ts`'s
 *  `"snooze-expiry"` hook. `./tick-registrations.ts` needs a side-effect import
 *  of this module for the registration to run. */
registerInboxTickHook({
  name: "stale-escalation",
  run: async ({ orgId, now }) => {
    await runInboxEscalationSweep(orgId, now, { batchSize: INBOX_ESCALATION_TICK_BATCH });
  },
});
