/**
 * THE SNOOZE-EXPIRY SWEEP — R8, owner ruling from the R4 delegation ("expired
 * snoozes return via THIS sweeper").
 *
 * WHAT THIS IS NOT. It is not an auto-resolve, and it is not gated by
 * `inbox.closure_verifier_mode` (`./closure-verifier.ts`) — that gate exists
 * because closing or reopening a card is a JUDGMENT CALL about whether the
 * world changed, and a wrong judgment call is expensive to have made
 * silently. Restoring a `Suppressed` item to `Open` once `suppressedUntil` has
 * passed is not a judgment call at all: it is the state machine's own written
 * contract (`docs/INBOX_CONTRACT.md` §1.2 — "A snoozed item keeps its dedupe
 * slot… `firstSeenAt` also survives suppression"). The wrong outcome this
 * sweep could produce is "a snooze that never expires", which is EXACTLY the
 * 68/88 structural failure the whole item-state redesign exists to kill — so
 * this sweep runs in enforce mode UNCONDITIONALLY. There is no report-only
 * mode to flip: withholding visibility is never the safe default here, the
 * way withholding an auto-resolve is.
 *
 * THE SANCTIONED SELF-OBSERVATION EXCEPTION, restated once more (see
 * `./pipeline-alarms.ts` and `./closure-verifier.ts`): this module is a THIRD
 * writer of `InboxItem.state` outside the executor, on the same footing —
 * every write is a guarded `updateMany` (branch on the affected-row count,
 * never a bare `update`) plus a fail-CLOSED critical audit.
 *
 * `firstSeenAt` IS NOT TOUCHED — the age clock keeps running across the
 * snooze, which is the entire point (contract §1.2, "nothing can be quietly
 * re-aged to look fresh"). `suppressedUntil`/`suppressReason` are cleared,
 * mirroring `item.undismiss`'s own write (`./actions/handlers/item-suppression.ts`)
 * — the prior reason is not lost, it is on the critical audit's `before`.
 */
import "server-only";

import type { Prisma } from "@prisma/client";
import { withOrg } from "@/lib/with-org";
import { captureError } from "@/lib/observe";
import { logActionCritical } from "@/lib/audit-critical";
import { systemActor } from "@/lib/audit";
import { registerInboxTickHook } from "./tick-hooks";

export const INBOX_SNOOZE_EXPIRY_BATCH = 200;
export const INBOX_SNOOZE_EXPIRY_TICK_BATCH = 50;

const SNOOZE_EXPIRY_LABEL = "inbox-snooze-expiry";

export interface InboxSnoozeExpirySummary {
  readonly scanned: number;
  readonly restored: number;
  readonly lostRace: number;
  readonly rowErrors: number;
}

interface ExpiredSuppressedRow {
  id: string;
  suppressedUntil: Date | null;
  suppressReason: string | null;
}

async function findExpiredSuppressedItems(
  tx: Prisma.TransactionClient,
  orgId: string,
  now: Date,
  take: number
): Promise<ExpiredSuppressedRow[]> {
  return tx.inboxItem.findMany({
    where: { orgId, state: "Suppressed", suppressedUntil: { lte: now } },
    orderBy: { suppressedUntil: "asc" },
    take,
    select: { id: true, suppressedUntil: true, suppressReason: true },
  });
}

/** @returns true only when this call's guarded `updateMany` matched exactly
 *  one row — the item moved out of `Suppressed` under the sweep (an operator
 *  re-snoozed or otherwise decided it) is reported as `lostRace`, never
 *  clobbered. */
async function restoreExpiredItem(
  tx: Prisma.TransactionClient,
  orgId: string,
  row: ExpiredSuppressedRow,
  now: Date
): Promise<boolean> {
  const updated = await tx.inboxItem.updateMany({
    where: { orgId, id: row.id, state: "Suppressed", suppressedUntil: { lte: now } },
    data: { state: "Open", suppressedUntil: null, suppressReason: null },
  });
  if (updated.count !== 1) return false;

  await logActionCritical(
    systemActor(orgId, SNOOZE_EXPIRY_LABEL),
    {
      action: "inbox.snooze_expiry.restore",
      entityType: "InboxItem",
      entityId: row.id,
      changes: {
        before: {
          state: "Suppressed",
          suppressedUntil: row.suppressedUntil?.toISOString() ?? null,
          suppressReason: row.suppressReason,
        },
        after: { state: "Open" },
      },
    },
    tx
  );
  return true;
}

export async function runInboxSnoozeExpirySweep(
  orgId: string,
  now: Date,
  options: { batchSize?: number } = {}
): Promise<InboxSnoozeExpirySummary> {
  const batchSize = options.batchSize ?? INBOX_SNOOZE_EXPIRY_BATCH;
  const rows = await withOrg(orgId, (tx) => findExpiredSuppressedItems(tx, orgId, now, batchSize));

  let restored = 0;
  let lostRace = 0;
  let rowErrors = 0;

  for (const row of rows) {
    try {
      const wrote = await withOrg(orgId, (tx) => restoreExpiredItem(tx, orgId, row, now));
      if (wrote) restored += 1;
      else lostRace += 1;
    } catch (e) {
      captureError(e, { scope: "inbox.snooze_expiry.row", extra: { orgId, itemId: row.id } });
      rowErrors += 1;
    }
  }

  return { scanned: rows.length, restored, lostRace, rowErrors };
}

// ---------------------------------------------------------------------------
// R5 tick-hook wiring
// ---------------------------------------------------------------------------

/** Registered at module import — same pattern as `./pipeline-alarms.ts`'s
 *  `"pipeline-signal-watch"` hook (PR #392) and `./closure-verifier.ts`'s
 *  `"closure-verify"` hook. `./tick.ts` needs a side-effect import of this
 *  module for the registration to run. */
registerInboxTickHook({
  name: "snooze-expiry",
  run: async ({ orgId, now }) => {
    await runInboxSnoozeExpirySweep(orgId, now, { batchSize: INBOX_SNOOZE_EXPIRY_TICK_BATCH });
  },
});
