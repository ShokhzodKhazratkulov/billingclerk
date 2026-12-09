/**
 * What the PTI outbox owes the server, decided against server truth.
 *
 * PURE, and with ZERO react-native / expo imports on purpose: this is the
 * decision the whole C-72 fix turns on, so it has to be reachable from a plain
 * `vitest run` in a node environment. The caller
 * (`pti-recovery.ts` → `sync-recoveries.ts`) owns every durable write.
 *
 * THE PROBLEM IT SOLVES. A PTI draft is a tombstone the moment its submit
 * takes any 4xx: nothing re-queues it, nothing garbage-collects it, and the
 * checklist screen redirects around it forever. But the device is the only
 * party that is stuck — `GET /pti/today` knows, for the current shift, whether
 * each type is already on file. Comparing the two is enough to decide, per
 * draft, between "the server took it" (retire), "the server never saw it and
 * still could" (re-arm — the submit is idempotent on `clientMutationId`) and
 * "the server can never take it" (retire and cancel).
 *
 * THE ACCEPTED WINDOW. `src/lib/pti-day.ts` accepts a shiftDate that is the
 * server-receipt day or the day before in the driver's time zone, and REJECTS
 * anything else rather than clamping it (49 CFR 396.11 anti-backdating). A
 * draft that has aged past that window therefore has no future in which it can
 * be accepted, whatever the network does.
 */
import { addDaysUTC, toDayStringUTC } from '@billingclerk/shared/date-utils';
import type { PtiType } from './pti-domain';
import type { PtiCommand, PtiDraft } from './pti-store';

/** The slice of `GET /pti/today` this decision needs. */
export interface PtiTodayTruth {
  /** The driver-local shift day the server is currently accepting, YYYY-MM-DD. */
  shiftDate: string;
  preTripCompleted: boolean;
  postTripCompleted: boolean;
}

export interface PtiReconcileInput {
  drafts: readonly PtiDraft[];
  commands: readonly PtiCommand[];
  today: PtiTodayTruth;
}

export type PtiReconcileRetireReason =
  | 'submit-acknowledged'
  | 'shift-window-closed'
  | 'server-already-has-row';

export interface PtiReconcileRetirement {
  draftKey: string;
  reason: PtiReconcileRetireReason;
  /** Cancel every command still unsent. False only for an acknowledged
   *  submit, whose photo commands must keep draining. */
  cancelCommands: boolean;
}

export interface PtiReconcilePlan {
  retire: PtiReconcileRetirement[];
  /** Command ids to put back in the queue. */
  rearm: string[];
}

export const EMPTY_PTI_RECONCILE_PLAN: PtiReconcilePlan = { retire: [], rearm: [] };

/**
 * The shift day this draft would submit under.
 *
 * `shiftDate` is set from `today.shiftDate` the moment equipment is chosen, so
 * it is present on every draft this build can start. The fallback covers rows
 * written before that field existed (or started without equipment): the server
 * derives the day from `completedAt` in exactly that case, so deriving it the
 * same way here keeps the window test honest rather than guessing.
 *
 * CAVEAT, and it is unreachable rather than fixed: the fallback reads a UTC
 * day while the server's window is evaluated in the DRIVER's time zone, so a
 * draft completed late in the evening west of UTC could be judged a day early
 * — retiring it as unfiled a day sooner than the server would have refused it.
 * It cannot fire today because a draft with no `shiftDate` also has no
 * equipment, and `submitPti` (`pti-transport.ts`) never sends one, so such a
 * row can never have a queued submit to reconcile. If `shiftDate` ever becomes
 * genuinely optional on a submittable draft, this must take the draft's
 * `timeZone` and use `toDayStringInTimeZone`.
 */
function effectiveShiftDay(draft: PtiDraft): string {
  if (draft.shiftDate) return draft.shiftDate;
  const stamp = draft.completedAt ?? draft.startedAt;
  return toDayStringUTC(new Date(stamp));
}

function isCompletedOnServer(today: PtiTodayTruth, type: PtiType): boolean {
  return type === 'PreTrip' ? today.preTripCompleted : today.postTripCompleted;
}

/**
 * Decide what to do with every local PTI draft.
 *
 * IDEMPOTENT by construction: retirement is skipped for a draft that already
 * carries `retiredAt`, and a re-arm only ever names a command that is
 * `blocked` or `retryable` — applying the plan moves both out of the set that
 * produced them, so a second run over the resulting store yields an empty
 * plan. That property is a test, not a comment (`pti-reconcile.test.ts`).
 */
export function planPtiReconcile(input: PtiReconcileInput): PtiReconcilePlan {
  const { today } = input;
  const acceptedDays = new Set([
    today.shiftDate,
    toDayStringUTC(addDaysUTC(new Date(`${today.shiftDate}T00:00:00.000Z`), -1)),
  ]);
  const plan: PtiReconcilePlan = { retire: [], rearm: [] };

  for (const draft of input.drafts) {
    if (draft.retiredAt !== null) continue;
    const commands = input.commands.filter(
      (command) => command.draftKey === draft.key
    );
    const submit = commands.find(
      (command) => command.kind === 'submit-inspection'
    );
    // No submit command means the driver has not signed yet. Their answers are
    // work in progress, not a queue — nothing here may touch them.
    if (!submit) continue;
    // A second device's signed report is independent evidence. A daily
    // completion flag is not its receipt, and must never delete or rewrite it.
    if (submit.errorCode === 'occurrence_completed' || draft.reportContext) continue;

    // (a) The server took it. Retire, but leave the photo commands alone: they
    // are attachments to an inspection that now exists.
    if (submit.status === 'done') {
      plan.retire.push({
        draftKey: draft.key,
        reason: 'submit-acknowledged',
        cancelCommands: false,
      });
      continue;
    }
    // A command mid-flight is not this pass's business.
    if (submit.status === 'syncing' || submit.status === 'cancelled') continue;

    // (c) Aged out of the accepted window. No network outcome can rescue it.
    if (!acceptedDays.has(effectiveShiftDay(draft))) {
      plan.retire.push({
        draftKey: draft.key,
        reason: 'shift-window-closed',
        cancelCommands: true,
      });
      continue;
    }

    // (d) The server already holds this type for THIS shift while the local
    // submit never settled — another device, or an acknowledgement lost on the
    // wire. Only meaningful when the draft is for the current shift: the
    // completion flags say nothing about yesterday's.
    if (
      effectiveShiftDay(draft) === today.shiftDate &&
      isCompletedOnServer(today, draft.type)
    ) {
      plan.retire.push({
        draftKey: draft.key,
        reason: 'server-already-has-row',
        cancelCommands: true,
      });
      continue;
    }

    // (b) Inside the window, the server has no row, and the submit is parked.
    // Re-arm it: `POST /pti` is idempotent on `clientMutationId`, so this
    // either lands the missing record or comes back as a replay.
    if (submit.status === 'blocked' || submit.status === 'retryable') {
      plan.rearm.push(submit.id);
    }
  }

  return plan;
}

/**
 * Whether to treat the server as ALREADY HOLDING this shift's inspection, when
 * the driver has asked to discard a refused draft.
 *
 * FAILS CLOSED, and that asymmetry is the whole function. Saying "no row" when
 * there is one deletes the driver's only local copy of a record they can no
 * longer see AND lets the next attempt mint a duplicate DVIR under a fresh
 * `clientMutationId`; saying "there is a row" when there is not merely retires
 * the draft instead of deleting it, which the driver can repeat. So anything
 * short of a FRESH, SUCCESSFUL server answer that explicitly says "not
 * completed" is read as "there is a row" (F3 of the adversarial review: the
 * screen was reading a cached `today` that may predate the lost acknowledgement
 * it is trying to recover from).
 *
 * `fromCache` is the offline snapshot flag `cachedApiRequest` sets — a cached
 * answer is not evidence about right now.
 */
export function resolveServerHasRowForShift(
  answer: {
    status: string;
    fromCache: boolean | null;
    completed: boolean | null;
  } | null
): boolean {
  if (answer === null) return true;
  if (answer.status !== 'success') return true;
  if (answer.fromCache !== false) return true;
  if (answer.completed === null) return true;
  return answer.completed;
}
