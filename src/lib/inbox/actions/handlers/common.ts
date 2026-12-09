/**
 * The pieces every handler family shares: the exposure read, the base
 * precondition re-derive, and the guarded suppression write.
 *
 * Extracted rather than copied — the money boundary and the "did my statement
 * actually affect a row" branch are exactly the two rules this repository has
 * re-broken by duplicating them (DEFECT_LOG C-5, and the discarded affected-row
 * count behind the measured one-click-two-effects bug).
 */
import "server-only";

import type { Prisma } from "@prisma/client";
import {
  loadInboxItem,
  type InboxItemRow,
} from "../../command-rows";
import {
  assertExposureCents,
  type InboxExposure,
  type InboxExposureBasis,
  type InboxPreconditionResult,
} from "../handler-contract";

const EXPOSURE_BASES: readonly InboxExposureBasis[] = [
  "invoice",
  "evidence",
  "sum",
  "estimate",
  "none",
];

/**
 * The exposure carried on the item itself.
 *
 * `exposureCents` is NULLABLE and NULL means "no exposure is derivable" — a
 * finding to surface, NEVER 0 (owner ruling D6 / DEFECT_LOG C-5). The value is
 * pushed through `assertExposureCents`, which THROWS on a non-integer rather
 * than coercing, so a corrupt row fails loudly instead of ranking as harmless.
 *
 * An unrecognised stored basis reads as `"none"` — a permissive default on a
 * SORT-BAND label is safe; a permissive default on the cents is not, which is
 * why only one of the two has one.
 */
export function itemExposure(item: InboxItemRow): InboxExposure {
  const cents = assertExposureCents(item.exposureCents, `InboxItem(${item.id}).exposureCents`);
  const basis = (EXPOSURE_BASES as readonly string[]).includes(item.exposureBasis)
    ? (item.exposureBasis as InboxExposureBasis)
    : "none";
  return { cents, basis };
}

/**
 * The re-derive every handler runs first: does the row still exist, and is it
 * still the row the operator decided against?
 *
 * The CAS has already proven `(version, sourceFingerprint)` in the claim
 * statement, so this re-read is NOT that check repeated — it is the row's
 * continued EXISTENCE plus the fingerprint compared against the row as it stands
 * inside this transaction, which is what catches a writer that changed the row
 * between the claim's `UPDATE` and this statement in the same READ COMMITTED
 * transaction. A handler with a domain subject (a Financials row, a payment
 * evidence row) re-derives THAT on top of this.
 */
export async function baseItemPrecondition(
  tx: Prisma.TransactionClient,
  orgId: string,
  item: InboxItemRow
): Promise<InboxPreconditionResult> {
  const fresh = await loadInboxItem(tx, orgId, item.id);
  if (!fresh) {
    return { outcome: "gone", reason: "the inbox item no longer exists" };
  }
  if (fresh.sourceFingerprint !== item.sourceFingerprint || fresh.version !== item.version) {
    return {
      outcome: "stale",
      reason: "the item's source fingerprint changed while the action was being applied",
    };
  }
  return { outcome: "fresh", reason: "the item is unchanged since it was claimed" };
}

/**
 * The suppression write, guarded on the item still being the `Processing` row
 * this command claimed.
 *
 * WHAT IT DELIBERATELY NEVER TOUCHES:
 *  - `firstSeenAt` — contract §1.2: it SURVIVES suppression, so an item that
 *    returns from a snooze keeps accruing age and nothing can be quietly
 *    re-aged to look fresh;
 *  - `version` / `sourceFingerprint` — contract §1.3: `version` increments ONLY
 *    when the fingerprint changes, and a decision that bumped it would 409 every
 *    other open decision on the owner's screen;
 *  - `state` — the EXECUTOR is the only writer of `state` (contract §6), and it
 *    writes it from `observe()`, not from here.
 *
 * Returns the affected-row count. A count other than 1 is a lost race and the
 * caller THROWS, which on the local lane rolls the whole transaction back: no
 * effect, no command row, no audit.
 */
export async function writeSuppression(
  tx: Prisma.TransactionClient,
  args: {
    orgId: string;
    itemId: string;
    suppressedUntil: Date | null;
    suppressReason: string | null;
  }
): Promise<number> {
  const result = await tx.inboxItem.updateMany({
    where: { orgId: args.orgId, id: args.itemId, state: "Processing" },
    data: { suppressedUntil: args.suppressedUntil, suppressReason: args.suppressReason },
  });
  return result.count;
}

/** A lost race inside an effect is never swallowed: on the local lane the throw
 *  rolls back the claim, the receipt and the audit together. */
export function assertEffectAffectedOneRow(
  affected: number,
  context: { actionId: string; itemId: string }
): void {
  if (affected === 1) return;
  throw new Error(
    `${context.actionId}: the effect affected ${affected} rows for item ${context.itemId} ` +
      `(expected exactly 1) — refusing to report an effect this transaction did not make`
  );
}
