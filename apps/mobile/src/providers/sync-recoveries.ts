/**
 * Everything a sync pass does ONCE to heal what an older build left behind.
 *
 * Split out of `offline-sync-provider.tsx` for the reason `driver-queue.ts` was
 * — that file sits against this repository's 600-line ceiling — and the seam is
 * a real one: the provider owns the DRAIN (triggers, coalescing, backoff, the
 * merged banner) and this owns the RECOVERIES, which are the part that runs at
 * most once per launch and has nothing to do with the steady state.
 *
 * NATIVE IMPORTS LIVE HERE. `oversized-upload-heal.ts` reaches
 * `expo-image-manipulator` through `photo-downscale.ts`, which calls
 * `requireNativeModule` at import time and has no host to bind to under plain
 * Node — so this module must stay unreachable from anything `apps/mobile`'s
 * `environment: 'node'` vitest suite loads. Its only importer is
 * `offline-sync-provider.tsx`, a `.tsx` the suite never collects.
 *
 * The exactly-once markers that matter are DURABLE and live in the store
 * (`refusalResumedAt`); the process flags in `SyncRecoveryState` are only an
 * optimisation that skips a redundant store read within one process. See
 * `oversized-upload-recovery.ts` for why that distinction is the whole safety
 * argument — and note the 413 heal deliberately keeps NO such flag, because a
 * capture whose downscale fell back mid-session must be able to heal on the
 * next pass rather than waiting for a force-quit.
 */
import { shouldResumeAuthenticationCommands } from '@/inspection/auth-resume';
import { healOversizedEvidenceUploads } from '@/inspection/oversized-upload-heal';
import {
  resumeAuthenticationCommands,
  resumeRefusedWorkflowCommands,
} from '@/inspection/repository';
import { resumeAuthenticationIntents } from '@/offline/driver-outbox';
import { retireStrandedInputRefusals } from '@/offline/driver-outbox-retirement';
import { resumeAuthenticationTripIntents } from '@/offline/trip-outbox';
import type { TripOutboxScope } from '@/offline/trip-outbox-types';
import { resumePtiAuthenticationCommands } from '@/pti/pti-repository';
import { ptiTodayTruthKey, reconcilePtiAgainstToday } from '@/pti/pti-recovery';
import type { PtiTodayTruth } from '@/pti/pti-reconcile';
import { canRunRecoveries } from './sync-recovery-gate';

/** Process-lifetime bookkeeping for the one-shots. Held in a single provider
 *  ref and MUTATED here, so the provider does not grow one ref per recovery. */
export interface SyncRecoveryState {
  lastResumedAuthenticationKey: string | null;
  /** WHICH driver the last sweep ran for. A new person on the same phone
   *  re-arms it even if the key repeats — see `auth-resume.ts`. */
  lastResumedUserId: string | null;
  resumedRefusals: boolean;
  /** Whether this process has already swept the driver outbox for VIN
   *  refusals an OLDER build left permanently blocked. */
  retiredInputRefusals: boolean;
  /** WHICH `GET /pti/today` answer the PTI reconcile last ran against, so it
   *  runs at most once per distinct server truth rather than on every sync
   *  trigger — see `ptiTodayTruthKey`. */
  lastReconciledPtiTodayKey: string | null;
}

export function newSyncRecoveryState(): SyncRecoveryState {
  return {
    lastResumedAuthenticationKey: null,
    lastResumedUserId: null,
    resumedRefusals: false,
    retiredInputRefusals: false,
    lastReconciledPtiTodayKey: null,
  };
}

export async function runOneShotRecoveries(
  state: SyncRecoveryState,
  authenticationKey: string | null,
  /** The actor whose documents this pass may touch, or null when signed out. */
  scope: TripOutboxScope | null,
  /** The server's current PTI truth, or null when `GET /pti/today` has not
   *  answered yet on this device. */
  ptiToday: PtiTodayTruth | null,
  /** Called when the 413 heal actually requeued something, AFTER the drain
   *  that started this pass may already have walked past it. See below. */
  onHealed: () => void
): Promise<void> {
  // NOTHING HERE MAY RUN WITHOUT A BOUND ACTOR (see `sync-recovery-gate.ts`).
  //
  // Every recovery below mutates a per-actor durable store, and `documentKey()`
  // THROWS when the scope is absent — out of a function the provider awaits
  // BEFORE its per-queue boundaries, so one unbound cold start took down the
  // whole pass and surfaced as an unhandled rejection. The pass re-fires the
  // moment a scope binds (`recoveryScopeKey` is a dependency of the provider's
  // mount effect), and no `state` flag is stamped here, so nothing is skipped
  // by having returned early.
  if (!canRunRecoveries(scope)) return;
  if (
    authenticationKey !== null &&
    scope !== null &&
    shouldResumeAuthenticationCommands(
      state.lastResumedAuthenticationKey,
      authenticationKey,
      state.lastResumedUserId,
      scope.userId
    )
  ) {
    // ALL THREE QUEUES, not just the inspection one. A 401 parks rows in every
    // outbox that talks to the server, and until this landed only one of them
    // could ever come back — see `resumeAuthenticationIntents` for what that
    // cost a queued COD attestation.
    await resumeAuthenticationCommands(authenticationKey);
    await resumeAuthenticationIntents(authenticationKey);
    await resumeAuthenticationTripIntents(scope, authenticationKey);
    // FOUR queues now. PTI was the one durable outbox this sweep never
    // covered, so a submit that took a 401 while the session was expiring
    // stayed `blocked` for the life of the install even after the same driver
    // signed back in on the same phone (C-72).
    await resumePtiAuthenticationCommands(authenticationKey);
    state.lastResumedAuthenticationKey = authenticationKey;
    state.lastResumedUserId = scope.userId;
  }
  // Outside the authentication block on purpose: this heals commands the
  // PREVIOUS build killed, and that has nothing to do with whether the key just
  // changed. The flag only skips a redundant store read — the durable
  // `refusalResumedAt` is what actually makes it exactly-once.
  if (!state.resumedRefusals) {
    await resumeRefusedWorkflowCommands();
    state.resumedRefusals = true;
  }
  // THE DRIVER OUTBOX'S OWN RETIREMENT SWEEP, and it is not the same thing as
  // the resume above — that one revives, this one ENDS. A `validate-vin` an
  // older build refused with `vin_mismatch` is `blocked` and unclaimable, so
  // the refusal path in `driver-outbox-sync.ts` can never run for it again and
  // every later command on that load stays behind it forever. Reviving it would
  // put the VIN the server already refused back on the wire; retiring it
  // re-opens the gate so the driver can type a different one (C-72).
  if (!state.retiredInputRefusals) {
    const retired = await retireStrandedInputRefusals();
    state.retiredInputRefusals = true;
    if (retired > 0) {
      console.warn('[sync-recoveries] retired VIN refusals an older build blocked', {
        retired,
      });
    }
  }
  // THE PTI RECONCILE — the recovery PTI never had.
  //
  // Every other durable queue in this app either retries on a curve or can be
  // revived by one of the sweeps above. PTI's submit could do neither: one 4xx
  // wrote `blocked`, `claimPtiCommand` refused `blocked` forever, and nothing
  // ever compared the local draft with the server's own answer for the shift.
  // The result was a tombstone that hid the checklist behind a permanent
  // redirect and refused sign-out (C-72, D-2026-0908-32).
  //
  // The decision is pure and lives in `pti-reconcile.ts`; this only supplies
  // the server truth and the once-per-answer gate. Awaited, unlike the 413
  // heal below: it is three small store reads and it must finish before the
  // PTI drain later in this pass, or a re-armed submit waits for the next
  // trigger.
  if (ptiToday !== null) {
    const truthKey = ptiTodayTruthKey(ptiToday, scope?.userId ?? null);
    if (state.lastReconciledPtiTodayKey !== truthKey) {
      // Stamped BEFORE the await: a second pass entering while this one is in
      // flight must not run the same reconcile again. The work itself is
      // idempotent (see `planPtiReconcile`), so a stamp that outruns a
      // failure costs at most one skipped reconcile until the next answer.
      state.lastReconciledPtiTodayKey = truthKey;
      try {
        const outcome = await reconcilePtiAgainstToday(ptiToday);
        // THE ONE TRACE for a signed DVIR the server never received. The row
        // stays on the device and the driver is shown it, but nothing else in
        // this app would ever say it happened — and "the office never heard
        // about an inspection that was signed" is exactly the fact worth a log
        // line (F1).
        if (outcome.unfiled > 0) {
          console.warn(
            '[sync-recoveries] pti drafts retired UNFILED — signed inspections the server never received',
            { unfiled: outcome.unfiled, shiftDate: ptiToday.shiftDate }
          );
        }
      } catch (cause) {
        state.lastReconciledPtiTodayKey = null;
        console.warn('[sync-recoveries] pti reconcile failed', cause);
      }
    }
  }
  // The 413 recovery, and it is NOT the same shape as the resume above: the
  // durable FILE has to be re-encoded before the command can be revived, or the
  // retry re-sends the same oversized body and takes the same 413.
  //
  // NOT AWAITED, deliberately. Re-encoding is the only recovery here that does
  // real work — a full-resolution JPEG decode per wedged photo, up to eight per
  // vehicle, sequential by design. Awaiting it put that entire cost in front of
  // EVERY queue in the pass, so the driver's Arrived tap, PTI submission and
  // messages sat undelivered behind it on the launch of exactly the wedged
  // installs this targets. Kicking it off instead costs the pass nothing.
  //
  // The requeued commands still get drained, by two independent paths:
  //  - The inspection drain re-lists commands on every iteration of its
  //    while-loop (`sync.ts` re-reads `listSessionCommands(sessionKey)` at the
  //    top of each turn, verified in sync.ts:238-241), so a heal that lands
  //    mid-pass is picked up by the pass already running.
  //  - `onHealed` covers the case where the pass finished first. The provider
  //    wires it to a fresh `syncNow('store-change')`.
  //
  // The overlap is SAFE, not merely tolerated: `mutateStore` serializes every
  // write through a single `mutationQueue` promise chain (store.ts:504-519), so
  // the requeue and a concurrent claim/settle cannot interleave inside one
  // store document; and `requeueOversizedEvidenceUpload` re-evaluates its
  // blocked/413/unstamped predicate INSIDE its own mutation, so a command the
  // drain already moved is left alone and reports false.
  //
  // No process flag guards it any more. The old one meant a mid-session capture
  // whose downscale fell back to full resolution wedged until the driver
  // force-quit; running every pass heals it on the next one. The cost on an
  // idle store is a single `readStore` among the several this pass already
  // does, and `healOversizedEvidenceUploads` keeps a per-launch set of uris
  // whose re-encode failed, so a device that cannot shrink its photos does not
  // re-decode them on every trigger.
  // `healOversizedEvidenceUploads` is single-flight: a pass that starts while
  // an earlier heal is still decoding JOINS it rather than racing it over the
  // same files. That means this `.then` can fire on a run this pass did not
  // start, and both callers see the same count — which is what we want. An
  // extra `syncNow('store-change')` is free (it coalesces into the running
  // pass), and dropping the second one could strand the requeued commands.
  void healOversizedEvidenceUploads()
    .then((healed) => {
      if (healed > 0) onHealed();
    })
    // Caught HERE rather than left to `void`: an unhandled rejection in React
    // Native is a red-box in dev and silent in prod, and this recovery failing
    // must never look like the sync pass failing.
    .catch((cause) => {
      console.warn('[sync-recoveries] oversized upload heal failed', cause);
    });
}
