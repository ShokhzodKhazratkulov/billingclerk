/**
 * Applying the PTI reconcile, and the 401 sweep entry point for the PTI queue.
 *
 * The split from `pti-reconcile.ts` is the usual one in this codebase: the
 * DECISION is pure and node-testable, this file is the part that writes. It
 * touches the durable store (and therefore `expo-file-system` through
 * `pti-repository`), so it belongs on the same side of the boundary as
 * `sync-recoveries.ts`, which is its only caller.
 */
import {
  discardDraftKeyIfFullySynced,
  isTerminalPtiCommand,
  listAllPtiCommands,
  listAllPtiDrafts,
  rearmPtiSubmit,
  retirePtiDraft,
} from './pti-repository';
import {
  planPtiReconcile,
  type PtiReconcilePlan,
  type PtiTodayTruth,
} from './pti-reconcile';

export interface PtiReconcileOutcome {
  retired: number;
  rearmed: number;
  discarded: number;
  /** Signed inspections the server never received and never can. KEPT on the
   *  device; the count exists so the office has a trace (the caller logs it). */
  unfiled: number;
}

/**
 * The identity of a `today` payload, so a caller can run this at most once per
 * distinct server answer rather than on every sync trigger.
 *
 * SCOPED BY ACTOR. The PTI store is per-driver (`src/lib/actor-scope.ts`) but
 * the process-lifetime skip flag is not, so without the userId a second driver
 * signing in on the same phone within one process could inherit the first
 * driver's "already reconciled" answer and have their own drafts skipped
 * entirely — the launch recovery silently not running for the person who needs
 * it (F4 of the adversarial review).
 */
export function ptiTodayTruthKey(
  today: PtiTodayTruth,
  userId: string | null
): string {
  return `${userId ?? 'signed-out'}|${today.shiftDate}|${today.preTripCompleted}|${today.postTripCompleted}`;
}

/**
 * Reconcile every local PTI draft against `GET /pti/today`.
 *
 * Ordering matters: retire first (which cancels what can never be accepted),
 * then collect whatever that made fully terminal, then re-arm. Re-arming last
 * means a command that a retirement in the same pass just cancelled can never
 * be put back in the queue by this same pass.
 *
 * WHAT IS NEVER COLLECTED HERE: a draft retired as UNFILED. Its shift day left
 * the server's accepted window while the submit was still refused, which means
 * a signed DVIR — signature, photos, answers, the driver's attestation — exists
 * on this phone and NOWHERE else. Deleting that on a background launch sweep,
 * with no notice and no trace, is destroying evidence (F1 of the adversarial
 * review; the first draft of this file did exactly that two days after any
 * permanent refusal). It is kept, surfaced to the driver by the Today card and
 * the success screen, and removed only by their own "Discard and start over".
 */
export async function reconcilePtiAgainstToday(
  today: PtiTodayTruth
): Promise<PtiReconcileOutcome> {
  const [drafts, commands] = await Promise.all([
    listAllPtiDrafts(),
    listAllPtiCommands(),
  ]);
  const plan: PtiReconcilePlan = planPtiReconcile({ drafts, commands, today });
  const outcome: PtiReconcileOutcome = {
    retired: 0,
    rearmed: 0,
    discarded: 0,
    unfiled: 0,
  };

  for (const retirement of plan.retire) {
    const unfiled = retirement.reason === 'shift-window-closed';
    if (
      await retirePtiDraft(retirement.draftKey, {
        cancelCommands: retirement.cancelCommands,
        reason: retirement.reason,
        unfiled,
      })
    ) {
      outcome.retired += 1;
      if (unfiled) outcome.unfiled += 1;
    }
    if (unfiled) continue;
    if (await discardDraftKeyIfFullySynced(retirement.draftKey)) {
      outcome.discarded += 1;
    }
  }
  for (const commandId of plan.rearm) {
    if (await rearmPtiSubmit(commandId)) outcome.rearmed += 1;
  }

  // THE LAUNCH SWEEP, and it is the reason `runPtiSync` can retire without
  // collecting. The planner skips a draft that is already retired, so an
  // acknowledged inspection whose driver never tapped Done — they backgrounded
  // the app, or the phone died — would otherwise keep its row and its
  // signature PNG until the next inspection of the same type replaced it.
  // Launch is the safe moment: no success screen is on-screen reading it.
  outcome.discarded += await collectRetiredPtiDrafts();
  return outcome;
}

/**
 * Delete every retired draft with nothing left to send. Unfiled drafts are
 * exempt — see above; they are the driver's to discard.
 */
export async function collectRetiredPtiDrafts(): Promise<number> {
  const [drafts, commands] = await Promise.all([
    listAllPtiDrafts(),
    listAllPtiCommands(),
  ]);
  let collected = 0;
  for (const draft of drafts) {
    if (draft.retiredAt === null || draft.unfiledAt !== null) continue;
    const own = commands.filter((command) => command.draftKey === draft.key);
    if (!own.every((command) => isTerminalPtiCommand(command.status))) continue;
    if (await discardDraftKeyIfFullySynced(draft.key)) collected += 1;
  }
  return collected;
}
