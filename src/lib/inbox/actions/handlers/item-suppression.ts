/**
 * THE SUPPRESSION FAMILY — `item.snooze`, `item.dismiss`, `item.undismiss`.
 *
 * **DISMISSAL IS A SNOOZE WITH A REASON AND AN EXPIRY. THERE IS NO DELETE**
 * (docs/INBOX_CONTRACT.md §1.2). The two verbs differ only in default horizon
 * and in what the operator is told they are doing; they write the same two
 * columns, they both keep the item's dedupe slot, and they both preserve
 * `firstSeenAt` so a returning item keeps accruing age.
 *
 * WHY THE SLOT IS KEPT, restated because it is the entire point: a snoozed item
 * that RELEASED its dedupe slot would let the next intake cycle re-derive the
 * identical card, and the snooze would do nothing. That is precisely the
 * behaviour that produced the 88-card queue nobody trusted. The partial uniques
 * encode it (`state <> 'Resolved'`), and these handlers never move an item to a
 * terminal state — `observe()` returns `Suppressed`, which is NOT terminal.
 *
 * ALL THREE ARE LOCAL: one transaction, effect + receipt + critical audit.
 */
import "server-only";

import type { Prisma } from "@prisma/client";
import {
  loadInboxItem,
  type InboxItemRow,
} from "../../command-rows";
import type {
  InboxEffectRecord,
  InboxLocalExecuteContext,
  InboxLocalHandler,
  InboxObservation,
  InboxPreconditionResult,
} from "../handler-contract";
import type { dismissArgsSchema, snoozeArgsSchema, undismissArgsSchema } from "../catalog";
import type { z } from "zod";
import {
  assertEffectAffectedOneRow,
  baseItemPrecondition,
  itemExposure,
  writeSuppression,
} from "./common";

type SnoozeArgs = z.infer<typeof snoozeArgsSchema>;
type DismissArgs = z.infer<typeof dismissArgsSchema>;
type UndismissArgs = z.infer<typeof undismissArgsSchema>;

const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;

/** Prefix stored in `suppressReason` so a reader can always tell WHICH verb hid
 *  the card, months later, from the column alone. */
function suppressReasonText(verb: "snoozed" | "dismissed", reason: string): string {
  return `${verb}: ${reason}`;
}

// ---------------------------------------------------------------------------
// Shared observation
// ---------------------------------------------------------------------------

/**
 * OBSERVE-BEFORE-RESOLVE for a suppression: re-read the row and report what the
 * committed columns actually say.
 *
 * The subject of a snooze IS the spine row, so this read is the honest domain
 * read for this action family — and it still runs in a LATER transaction than
 * the write (the executor guarantees that), so it observes a committed fact
 * rather than the handler's own optimism.
 *
 * THE COMPARISON INSTANT COMES FROM THE RECORD, NOT FROM A CLOCK. `record.summary
 * .suppressedUntil` is the exact ISO string this action's own effect computed
 * and committed, so the check is an equality — not a tolerance window, which
 * would also pass for a window some OTHER writer put there and would make the
 * read-back decorative. It is also why a reconciler in a different process,
 * hours later, can run this identical function and get the identical answer.
 *
 * `changed` is FALSE when the columns do not corroborate the intended change.
 * The executor then leaves the item in the state it was claimed from with
 * `executionState: "Unverified"` — visible, un-hidden, and flagged.
 */
async function observeSuppressed(
  tx: Prisma.TransactionClient,
  orgId: string,
  item: InboxItemRow,
  record: InboxEffectRecord,
  field: string
): Promise<InboxObservation> {
  const fresh = await loadInboxItem(tx, orgId, item.id);
  const until = fresh?.suppressedUntil ?? null;
  const expected = record.summary[field];
  const changed =
    until !== null && typeof expected === "string" && until.toISOString() === expected;
  return {
    changed,
    itemState: "Suppressed",
    outcomeCode: changed ? "suppressed" : "suppression_not_observed",
    outcomeRef: null,
    observedState: {
      suppressedUntil: until === null ? null : until.toISOString(),
      suppressReason: fresh?.suppressReason ?? null,
      // Proof the age clock was not reset (contract §1.2).
      firstSeenAt: fresh?.firstSeenAt.toISOString() ?? null,
    },
    reason: changed
      ? "the item's suppression window was read back from the committed row"
      : "the item's suppressedUntil does not match the window this action wrote",
  };
}

// ---------------------------------------------------------------------------
// item.snooze
// ---------------------------------------------------------------------------

export const snoozeHandler: InboxLocalHandler<SnoozeArgs> = {
  actionId: "item.snooze",
  effectClass: "local",
  summaryKeys: ["suppressedUntil", "hours"],
  exposure: itemExposure,
  preconditions: (tx, orgId, item) => baseItemPrecondition(tx, orgId, item),
  async execute(ctx: InboxLocalExecuteContext<SnoozeArgs>) {
    const until = new Date(ctx.now.getTime() + ctx.args.hours * HOUR_MS);
    const affected = await writeSuppression(ctx.tx, {
      orgId: ctx.orgId,
      itemId: ctx.item.id,
      suppressedUntil: until,
      suppressReason: suppressReasonText("snoozed", ctx.args.reason),
    });
    assertEffectAffectedOneRow(affected, { actionId: "item.snooze", itemId: ctx.item.id });
    return {
      effectRef: ctx.item.id,
      summary: { suppressedUntil: until.toISOString(), hours: ctx.args.hours },
    };
  },
  observe: (tx, orgId, item, record) =>
    observeSuppressed(tx, orgId, item, record, "suppressedUntil"),
};

// ---------------------------------------------------------------------------
// item.dismiss
// ---------------------------------------------------------------------------

export const dismissHandler: InboxLocalHandler<DismissArgs> = {
  actionId: "item.dismiss",
  effectClass: "local",
  summaryKeys: ["suppressedUntil", "days"],
  exposure: itemExposure,
  preconditions: (tx, orgId, item) => baseItemPrecondition(tx, orgId, item),
  async execute(ctx: InboxLocalExecuteContext<DismissArgs>) {
    const until = new Date(ctx.now.getTime() + ctx.args.days * DAY_MS);
    const affected = await writeSuppression(ctx.tx, {
      orgId: ctx.orgId,
      itemId: ctx.item.id,
      suppressedUntil: until,
      suppressReason: suppressReasonText("dismissed", ctx.args.reason),
    });
    assertEffectAffectedOneRow(affected, { actionId: "item.dismiss", itemId: ctx.item.id });
    return {
      effectRef: ctx.item.id,
      summary: { suppressedUntil: until.toISOString(), days: ctx.args.days },
    };
  },
  observe: (tx, orgId, item, record) =>
    observeSuppressed(tx, orgId, item, record, "suppressedUntil"),
};

// ---------------------------------------------------------------------------
// item.undismiss
// ---------------------------------------------------------------------------

export const undismissHandler: InboxLocalHandler<UndismissArgs> = {
  actionId: "item.undismiss",
  effectClass: "local",
  summaryKeys: ["suppressedUntil"],
  exposure: itemExposure,
  async preconditions(tx, orgId, item): Promise<InboxPreconditionResult> {
    const base = await baseItemPrecondition(tx, orgId, item);
    if (base.outcome !== "fresh") return base;
    const fresh = await loadInboxItem(tx, orgId, item.id);
    if (fresh === null) return { outcome: "gone", reason: "the inbox item no longer exists" };
    if (fresh.suppressedUntil === null) {
      // Nothing to bring back. Refusing here (rather than writing NULL over
      // NULL and reporting success) is what keeps `observe()`'s "changed" claim
      // meaningful: a no-op that reports a change is the comfortable lie.
      return { outcome: "stale", reason: "the item is not suppressed" };
    }
    return base;
  },
  async execute(ctx: InboxLocalExecuteContext<UndismissArgs>) {
    const affected = await writeSuppression(ctx.tx, {
      orgId: ctx.orgId,
      itemId: ctx.item.id,
      suppressedUntil: null,
      suppressReason: null,
    });
    assertEffectAffectedOneRow(affected, { actionId: "item.undismiss", itemId: ctx.item.id });
    return { effectRef: ctx.item.id, summary: { suppressedUntil: null } };
  },
  async observe(tx, orgId, item): Promise<InboxObservation> {
    const fresh = await loadInboxItem(tx, orgId, item.id);
    const changed = fresh !== null && fresh.suppressedUntil === null;
    return {
      changed,
      // Back to the queue — NOT `Resolved`. Undismissing decides nothing about
      // the underlying work; it only makes it visible again.
      itemState: "Open",
      outcomeCode: changed ? "unsuppressed" : "unsuppression_not_observed",
      outcomeRef: null,
      observedState: {
        suppressedUntil: fresh?.suppressedUntil?.toISOString() ?? null,
        firstSeenAt: fresh?.firstSeenAt.toISOString() ?? null,
      },
      reason: changed
        ? "the item's suppression window was read back as cleared"
        : "the item still carries a suppression window",
    };
  },
};

