/**
 * THE LEGACY-DECISIONS ARCHIVE READER (R13, docs/INBOX_CONTRACT.md §9 D8/D9).
 *
 * "We deleted the old inbox" is only honest if "we lost the audit trail" is
 * false. R11 froze the pre-flip queue as three renamed, write-REVOKED tables
 * (`AgentActionArchive`, `NeedsAttentionItemArchive`, `AttentionCommandArchive`)
 * rather than backfilling it into `InboxItem` — see those models' schema
 * comments for why a backfill would have meant rewriting the idempotency keys
 * of past money decisions. This module is the "one read-only lookup" the plan's
 * §1.2 paragraph says pays down that archive's honesty debt.
 *
 * SERVER-ONLY (C-8): reaches `withOrg` → `db` → `pg`. The wire shape it returns
 * lives in `./legacy-decision-types.ts`, which has zero server imports, so the
 * client card component can share the vocabulary without dragging `pg` into the
 * browser bundle.
 *
 * ZERO WRITES. There is no `.create`/`.update`/`.delete`/`.upsert`/`$executeRaw`
 * anywhere below this comment — enforced by `archive-reader.test.ts`, which
 * greps this file's own source for those tokens. A reader that could write
 * would be a second door into tables the R11 migration deliberately revoked
 * app-role write access to.
 *
 * TWO ARCHIVE FAMILIES, MERGED BY (orgId, entityType, entityId):
 *
 *  1. `AgentActionArchive` — self-contained. Each row already carries its own
 *     `actionType`/`status`/`decidedBy`/`decidedAt`, because the AR-collections
 *     agent recorded the decision directly on the proposal row.
 *
 *  2. `NeedsAttentionItemArchive` + `AttentionCommandArchive` — the projection
 *     pair. The item held the card; EVERY decision made against it is a row in
 *     `AttentionCommandArchive` (a card could be decided more than once across
 *     its lifetime — e.g. a lost-race retry), so this reader emits one entry
 *     PER COMMAND, not per item. An item with zero commands (never decided
 *     before the freeze) contributes nothing here: D12 already re-derives an
 *     open card fresh from live domain state, so "never decided" is not a
 *     decision to report.
 *
 * `AttentionCommandArchive` has no `actionType` column of its own — its parent
 * item's `actionType` is copied onto every one of its commands below, which is
 * what the card WAS awaiting a decision on.
 *
 * Sorted `decidedAt ?? createdAt` DESCENDING (newest first) across BOTH
 * families, then bounded to `LEGACY_DECISIONS_MAX` (D9's "roughly 80 LOC ...
 * bounded" — see `legacy-decision-types.ts`).
 */
import "server-only";

import { withOrg } from "@/lib/with-org";
import {
  LEGACY_DECISIONS_MAX,
  type LegacyDecision,
} from "./legacy-decision-types";

/** Truncate an already-redacted archive blob to a display-safe preview. Never
 *  re-parses or re-redacts it — the archive stored it redacted at write time. */
function highlight(value: string | null, max = 240): string | null {
  if (value === null || value.length === 0) return null;
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

export interface GetLegacyDecisionsInput {
  entityType: string;
  entityId: string;
}

export async function getLegacyDecisionsForEntity(
  orgId: string,
  { entityType, entityId }: GetLegacyDecisionsInput
): Promise<LegacyDecision[]> {
  const { agentActionRows, itemRows } = await withOrg(orgId, async (tx) => {
    const agentActionRows = await tx.agentActionArchive.findMany({
      // `decidedAt: { not: null }` DELIBERATELY drops NULLs (DEFECT_LOG C-1's
      // usual trap, used on purpose here): a still-"Proposed" row was never
      // decided, so it is not decision history — it is exactly the shape D12
      // says the new intake re-derives fresh, and showing it here would be a
      // stale duplicate of a live card rather than an audit trail entry.
      // prisma-not-ok: decidedAt is nullable; excluding NULLs is intentional.
      where: { orgId, entityType, entityId, decidedAt: { not: null } },
      orderBy: { createdAt: "desc" },
      take: LEGACY_DECISIONS_MAX,
    });
    const itemRows = await tx.needsAttentionItemArchive.findMany({
      where: { orgId, entityType, entityId },
      orderBy: { createdAt: "desc" },
      take: LEGACY_DECISIONS_MAX,
      include: {
        commands: { orderBy: { createdAt: "desc" }, take: LEGACY_DECISIONS_MAX },
      },
    });
    return { agentActionRows, itemRows };
  });

  const fromAgentActions: LegacyDecision[] = agentActionRows.map((row) => ({
    id: row.id,
    source: "agent-action",
    actionType: row.actionType,
    status: row.status,
    decidedBy: row.decidedBy,
    decidedAt: row.decidedAt?.toISOString() ?? null,
    // AgentActionArchive predates the outcome-code vocabulary; it never carried
    // one, so this is an honest null, not a dropped field.
    outcome: null,
    payloadHighlight: highlight(row.payload),
    createdAt: row.createdAt.toISOString(),
  }));

  const fromCommands: LegacyDecision[] = itemRows.flatMap((item) =>
    item.commands.map((command) => ({
      id: command.id,
      source: "attention-command" as const,
      actionType: item.actionType,
      status: command.status,
      decidedBy: command.actorUserId,
      // Its own schema comment calls the row "the idempotency receipt of ONE
      // human decision" — the decision landed the instant the command was
      // created (the human's click), not when its (possibly async) effect
      // later completed, so `createdAt` is the decision instant, not `null`.
      decidedAt: command.createdAt.toISOString(),
      outcome: command.resultCode,
      payloadHighlight: highlight(command.resultJson),
      createdAt: command.createdAt.toISOString(),
    }))
  );

  return [...fromAgentActions, ...fromCommands]
    .sort((a, b) => {
      const aAt = a.decidedAt ?? a.createdAt;
      const bAt = b.decidedAt ?? b.createdAt;
      return aAt < bAt ? 1 : aAt > bAt ? -1 : 0;
    })
    .slice(0, LEGACY_DECISIONS_MAX);
}
