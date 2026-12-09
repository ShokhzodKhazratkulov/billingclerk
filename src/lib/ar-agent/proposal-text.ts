/**
 * AR-agent — pure text/set helpers extracted from run.ts (R2 fix, §H).
 *
 * PURE and ZERO server imports: money.ts (integer-cents formatting) and the
 * templates type-only imports are the whole dependency surface. It was pulled out
 * of run.ts to pay for the LOC the ladder rewrite added there — the ratchet in
 * scripts/check-loc.mjs is a budget, and growth inside a pinned file has to be
 * bought with an extraction rather than a higher pin.
 *
 * Nothing here makes a decision. `buildBrokerReasoning` renders the Inbox's
 * aggregate sentence from numbers the caller already computed; `setsEqual`
 * answers a set-identity question the stale-content expiry asks. Keeping them out
 * of run.ts also means they can be unit-tested without the cron's transaction
 * machinery.
 */
import { formatUSD } from "@/lib/money";
import type { DunningLineItem, DunningLevel } from "@/lib/ar-agent/templates";

/** Whole-set equality for two string sets (same size + every member shared). */
export function setsEqual(a: Set<string>, b: Set<string>): boolean {
  if (a.size !== b.size) return false;
  for (const v of a) if (!b.has(v)) return false;
  return true;
}

/**
 * The broker-proposal reasoning sentence — an AGGREGATE with real numbers (Inbox
 * display), e.g. "3 invoices open, $6,870.00 total; oldest 55d past due; worst level:
 * final notice". Distinct from the per-invoice reasoning (proposeForInvoice), which
 * still rides on each covered invoice's ladder decision. MONEY (C-5): formats the
 * already-summed integer-cents total via money.ts, never re-derives it.
 */
export function buildBrokerReasoning(
  items: DunningLineItem[],
  maxLevel: DunningLevel,
  totalCents: number
): string {
  const n = items.length;
  const oldest = items.reduce((max, it) => Math.max(max, it.daysPastDue), items[0]?.daysPastDue ?? 0);
  const levelLabel =
    maxLevel === 1 ? "gentle reminder" :
    maxLevel === 2 ? "firm reminder" :
    maxLevel === 3 ? "final notice" :
    "flag for a human call (no email)";
  return (
    `${n} invoice${n === 1 ? "" : "s"} open, ${formatUSD(totalCents)} total; ` +
    `oldest ${oldest}d past due; worst level: ${levelLabel}.`
  );
}
