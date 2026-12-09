/**
 * THE TIER→RANK LAW. `InboxItem.priorityRank` is the integer the money-ranked
 * sort actually orders by, and this module is the ONLY place that says which
 * integers belong to which tier.
 *
 * ZERO SERVER IMPORTS (C-8) — the list surface renders tier chips from these
 * constants, and a producer (R5+) mints ranks from `inboxPriorityRank`.
 *
 * ------------------------------------------------------------------------
 * WHY THE READ PATH SORTS BY `priorityRank` AND NOT BY `priorityTier`
 * ------------------------------------------------------------------------
 * The composite index the whole surface depends on is
 *
 *   @@index([orgId, state, priorityRank, exposureBand, exposureCents(desc),
 *            priorityAt, id])
 *
 * `priorityTier` is NOT in it. Ordering by the tier STRING (or by a CASE
 * expression over it) would throw the index away and sort the tenant's whole
 * open set in memory on every page. So the tier ordering is MATERIALISED into
 * `priorityRank` by whoever writes the row, and the read path consumes the
 * integer. That makes this file the load-bearing half of "Pipeline outranks
 * every dollar figure": if these bands drift, the sort silently stops honouring
 * the contract, which is why `priority-rank.test.ts` pins the band order and
 * the non-overlap rather than trusting the comment.
 *
 * ------------------------------------------------------------------------
 * WHY BANDS OF 1000 AND NOT CONSECUTIVE INTEGERS
 * ------------------------------------------------------------------------
 * A producer needs room to rank WITHIN a tier (age, escalation, agent-declared
 * urgency) without being able to cross into the next tier by accident. 1000
 * slots per tier is wide enough for that and narrow enough that the whole
 * ladder stays readable in a `psql` dump. `inboxPriorityRank` CLAMPS the offset
 * into the band instead of letting a caller's arithmetic leak across a
 * boundary — a "Later" item that computed its way into the Pipeline band would
 * sit above every dollar on the owner's screen and nothing else would notice.
 */
import { PRIORITY_TIERS, type InboxPriorityTier } from "./contract";

/** Slots reserved per tier. Also the exclusive ceiling of an in-band offset. */
export const PRIORITY_BAND_WIDTH = 1000;

/**
 * The base rank of each tier, LOWEST NUMBER = HIGHEST PRIORITY (ascending sort).
 *
 * `Pipeline` is 0 — above every dollar tier — because a drought means the dollar
 * figures below it are lies (docs/INBOX_CONTRACT.md §8). Derived from
 * `PRIORITY_TIERS`' declared order rather than hand-written, so a tier added to
 * the contract cannot be silently omitted here (C-25/C-17: a hand-copied list is
 * a second source of truth that goes stale in exactly one direction — quietly).
 */
export const PRIORITY_TIER_BASE: Record<InboxPriorityTier, number> = Object.fromEntries(
  PRIORITY_TIERS.map((tier, index) => [tier, index * PRIORITY_BAND_WIDTH])
) as Record<InboxPriorityTier, number>;

/**
 * The rank to store for an item in `tier`, `offset` slots down inside its band.
 *
 * `offset` is clamped to `[0, PRIORITY_BAND_WIDTH)` and must be an integer — a
 * non-integer rank would compare fine and index fine and be impossible to reason
 * about later, so it throws instead.
 */
export function inboxPriorityRank(tier: InboxPriorityTier, offset = 0): number {
  if (!Number.isInteger(offset)) {
    throw new Error(`inboxPriorityRank: offset must be an integer, got ${offset}`);
  }
  const bounded = Math.min(Math.max(offset, 0), PRIORITY_BAND_WIDTH - 1);
  return PRIORITY_TIER_BASE[tier] + bounded;
}

/** Which tier a stored rank falls in, or `null` when it falls outside every
 *  declared band. `null` is a FINDING (a row whose rank and tier disagree), not
 *  something to round into the nearest tier. */
export function tierForRank(rank: number): InboxPriorityTier | null {
  if (!Number.isInteger(rank) || rank < 0) return null;
  const index = Math.floor(rank / PRIORITY_BAND_WIDTH);
  return index < PRIORITY_TIERS.length ? PRIORITY_TIERS[index] : null;
}
