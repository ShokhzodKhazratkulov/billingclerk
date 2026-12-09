/**
 * THE DAILY DIGEST'S INBOX LINE — what survived `telegram/agent-callbacks.ts`
 * when the legacy AR decide path was deleted (R11).
 *
 * ────────────────────────────────────────────────────────────────────────────
 * WHAT WAS REMOVED, AND WHY IT COULD NOT BE REPOINTED
 * ────────────────────────────────────────────────────────────────────────────
 * The digest used to push up to five tappable proposal cards with Approve /
 * Dismiss buttons, whose `agentact:approve:<id>` callbacks called
 * `decideAgentAction`. That engine is gone: every decision now runs through
 * `executeInboxAction`, which — by contract §5.1 — re-reads the caller's LIVE
 * membership row inside the effect transaction and re-runs the action's
 * `precondition()` before any money moves.
 *
 * A Telegram callback carries a chat id, not a session. Wiring those buttons to
 * the executor would have meant inventing a credential mapping from "this chat
 * is the owner's" to "this user may approve a $4,200 booking", on the release
 * that already changes the most. DEFECT_LOG C-6's rule is the one that decides
 * it: RLS is a wall between tenants, not a check on who you claim to be — and
 * the honesty of the claim would have been the chat id.
 *
 * So the BUTTONS are gone and the SIGNAL is kept: the digest still says how many
 * decisions are waiting and what they are worth, because "N decisions, $X" is
 * real information the owner acts on, and dropping it silently would be the
 * quiet-failure this whole program exists to end. The action moved one tap
 * further away — to `/decisions` (renamed from `/inbox` by a 2026-09-10 owner
 * ruling that gives `/inbox` to driver messages) — rather than being removed.
 *
 * SERVER-ONLY: reaches `withOrg`.
 */
import "server-only";

import type { Prisma } from "@prisma/client";
import { formatUSD } from "@/lib/money";

/** What the digest says about the inbox, measured — never assumed. */
export interface InboxDigestSummary {
  /** Open, undecided cards across every agent. */
  readonly open: number;
  /** Summed exposure of the PRICED ones, integer cents. */
  readonly pricedCents: number;
  /** Cards we could not price. Reported separately and never folded into the
   *  total as `0` — an unpriced card is a finding, not a harmless one (C-5). */
  readonly unpriced: number;
}

/**
 * Count and price the org's open inbox, inside the caller's transaction.
 *
 * `state` is `String @default("Open")` and never NULL, so the `not` predicate
 * cannot silently drop rows (C-1). Suppressed and Resolved cards are excluded
 * deliberately: a snoozed card is not waiting on the owner this morning, and a
 * resolved one is done.
 */
export async function readInboxDigestSummary(
  tx: Prisma.TransactionClient,
  orgId: string
): Promise<InboxDigestSummary> {
  const rows = await tx.inboxItem.findMany({
    where: { orgId, state: { in: ["Open", "Processing", "Escalated", "Blocked"] } },
    select: { exposureCents: true },
  });
  let pricedCents = 0;
  let unpriced = 0;
  for (const row of rows) {
    if (row.exposureCents === null) {
      unpriced += 1;
      continue;
    }
    // Integer cents only. A non-integer here is data corruption, not a rounding
    // opportunity — surface it as unpriced rather than adding garbage to a total
    // the owner reads as money (C-5: throw on garbage, never `|| 0`).
    if (!Number.isInteger(row.exposureCents)) {
      unpriced += 1;
      continue;
    }
    pricedCents += row.exposureCents;
  }
  return { open: rows.length, pricedCents, unpriced };
}

/**
 * The "your inbox" section of the daily digest, or `""` when there is nothing
 * open (the cron skips appending an empty section).
 *
 * The unpriced count is stated in its own clause rather than hidden: "N items we
 * could not price" is a truthful envelope, and the alternative — quietly
 * counting them as $0 — is exactly what made 71 of 87 legacy cards look harmless
 * (contract §4).
 */
export function inboxDigestSummaryLine(summary: InboxDigestSummary): string {
  if (summary.open === 0) return "";
  const unpricedNote =
    summary.unpriced === 0
      ? ""
      : ` (${summary.unpriced} of them we could not price)`;
  return (
    `\n\n🤖 <b>Decisions: ${summary.open} waiting — ${formatUSD(summary.pricedCents)}</b>${unpricedNote}` +
    `\nDecide them at /decisions.`
  );
}
