/**
 * `pipeline.acknowledge_alarm` — the ONLY action a `Pipeline`-tier item accepts.
 *
 * A `Pipeline` card means INTAKE IS BROKEN, and contract §8 is explicit about
 * what that implies: "when intake is broken, the dollar figures are lies." Which
 * is why this action exists as its own family rather than as a snooze with a
 * different label:
 *
 *  - **The window is fixed by the SERVER at 4 hours and the caller cannot change
 *    it** (`PIPELINE_ACK_WINDOW_HOURS`, catalog). A caller-supplied duration
 *    would let the loudest possible alarm — "we have received nothing for N
 *    hours" — be hidden for a month with one click. This is a C-2 guard on the
 *    server side of the boundary, not a `max` on an input the server then trusts.
 *  - **It is READ-ONLY with respect to the drought itself.** It writes no signal,
 *    clears no baseline, and closes nothing: `observe()` returns `Suppressed`,
 *    never `Resolved`. Acknowledging an alarm is a statement about the OPERATOR
 *    ("I have seen this"), never about the pipeline.
 *  - **The note is mandatory.** An acknowledgement with no note is
 *    indistinguishable from a mis-click on the one tier that outranks every
 *    dollar figure on the screen.
 *
 * LOCAL lane: one transaction, effect + receipt + critical audit.
 */
import "server-only";

import {
  loadInboxItem,
} from "../../command-rows";
import { PIPELINE_ACK_WINDOW_HOURS, type acknowledgeAlarmArgsSchema } from "../catalog";
import type { InboxLocalHandler, InboxObservation } from "../handler-contract";
import type { z } from "zod";
import {
  assertEffectAffectedOneRow,
  baseItemPrecondition,
  itemExposure,
  writeSuppression,
} from "./common";

type AcknowledgeAlarmArgs = z.infer<typeof acknowledgeAlarmArgsSchema>;

const HOUR_MS = 60 * 60_000;

/** The server's window. Derived from the catalog constant so the number a
 *  reviewer reads in the catalog IS the number the effect writes. */
function ackWindowUntil(now: Date): Date {
  return new Date(now.getTime() + PIPELINE_ACK_WINDOW_HOURS * HOUR_MS);
}

export const acknowledgeAlarmHandler: InboxLocalHandler<AcknowledgeAlarmArgs> = {
  actionId: "pipeline.acknowledge_alarm",
  effectClass: "local",
  summaryKeys: ["acknowledgedUntil", "windowHours"],
  // A drought has no invoice, so its stored exposure is legitimately NULL — and
  // NULL must stay NULL (C-5). `itemExposure` never coerces it to 0.
  exposure: itemExposure,
  preconditions: (tx, orgId, item) => baseItemPrecondition(tx, orgId, item),
  async execute(ctx) {
    const until = ackWindowUntil(ctx.now);
    const affected = await writeSuppression(ctx.tx, {
      orgId: ctx.orgId,
      itemId: ctx.item.id,
      suppressedUntil: until,
      suppressReason: `alarm acknowledged: ${ctx.args.note}`,
    });
    assertEffectAffectedOneRow(affected, {
      actionId: "pipeline.acknowledge_alarm",
      itemId: ctx.item.id,
    });
    return {
      effectRef: ctx.item.id,
      summary: {
        acknowledgedUntil: until.toISOString(),
        windowHours: PIPELINE_ACK_WINDOW_HOURS,
      },
    };
  },
  async observe(tx, orgId, item, record): Promise<InboxObservation> {
    const fresh = await loadInboxItem(tx, orgId, item.id);
    const until = fresh?.suppressedUntil ?? null;
    // The instant this action's own effect wrote and committed — read back out
    // of the durable record, never re-derived from a second clock.
    const expected = record.summary.acknowledgedUntil;
    const changed =
      until !== null && typeof expected === "string" && until.toISOString() === expected;
    return {
      changed,
      // NEVER `Resolved`: the drought is still happening. The card comes back in
      // four hours whether or not anyone fixed anything.
      itemState: "Suppressed",
      outcomeCode: changed ? "alarm_acknowledged" : "acknowledgement_not_observed",
      outcomeRef: null,
      observedState: {
        acknowledgedUntil: until === null ? null : until.toISOString(),
        suppressReason: fresh?.suppressReason ?? null,
        firstSeenAt: fresh?.firstSeenAt.toISOString() ?? null,
      },
      reason: changed
        ? "the acknowledgement window was read back from the committed row"
        : "the item's suppressedUntil does not match the server-fixed acknowledgement window",
    };
  },
};
