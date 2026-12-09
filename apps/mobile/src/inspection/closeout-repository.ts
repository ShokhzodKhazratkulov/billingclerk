/**
 * Closing out a STOP, as opposed to signing one vehicle.
 *
 * The driver asserts here that every car on the manifest is accounted for. That
 * assertion is what releases each session's `confirm-workflow` — until it is
 * made, `nextEligibleCommand` skips those commands rather than sending them.
 *
 * Why the gate exists: before it, every vehicle's confirm raced the load gate
 * the moment that vehicle's own signature landed. One won, the rest were
 * refused, and the driver watched a healthy multi-vehicle load turn red. The
 * cure for the refusals that already happened is `retireSupersededConfirms`;
 * this is the cure for causing them in the first place.
 */
import {
  ensureCommand,
  mutateStore,
  normalizeSession,
  readStore,
  waitForStore,
} from './store';
import type { DurableInspectionSession, InspectionPhase } from './store-types';
import {
  sessionsInStopScope,
  stopFeedbackDismissalKeys,
  stopFeedbackSubmissionKey,
  type StopFeedbackSessionRow,
} from '@/screens/stop-feedback-host-contract';
import {
  normalizeStopFeedbackNotes,
  type StopFeedbackAnswer,
} from '@billingclerk/shared/mobile/stop-feedback-contract';

function feedbackRowOf(
  session: DurableInspectionSession
): StopFeedbackSessionRow {
  return {
    key: session.key,
    vehicleId: session.vehicleId,
    finishQueuedAt: session.finishQueuedAt,
    feedback: {
      answer: session.feedback.answer,
      dismissedAt: session.feedback.dismissedAt,
    },
  };
}

/**
 * Which vehicles this DEVICE has closed out locally, whether or not the server
 * knows yet.
 *
 * Keyed on `finishQueuedAt`, deliberately. NOT `signedAt` — that is stamped
 * only when the sign command reaches `done`, i.e. after a successful POST, so
 * it is null in exactly the offline case this selector exists to describe. And
 * not "a session exists", which is true after the first photo. `finishQueuedAt`
 * is written by `queueInspectionFinish` and nothing else, after the signature
 * is staged and the sign command minted, which is the moment the driver
 * actually finished the car.
 */
export async function locallyAccountedVehicleIds(
  loadId: string,
  phase: InspectionPhase,
  manifestIds: readonly string[]
): Promise<Set<string>> {
  await waitForStore();
  const store = await readStore();
  const manifest = new Set(manifestIds);
  const accounted = new Set<string>();
  for (const session of Object.values(store.sessions)) {
    if (session.loadId !== loadId || session.phase !== phase) continue;
    if (!session.finishQueuedAt) continue;
    if (session.vehicleId && manifest.has(session.vehicleId)) {
      accounted.add(session.vehicleId);
      continue;
    }
    // The legacy shape: a manifest that predates per-vehicle rows carries one
    // session with a null vehicleId. It counts for the only car there is, and
    // only when there is at most one — the same fallback `isVehicleSigned` and
    // `assignedVehiclesInspectionGate` both still support.
    if (!session.vehicleId && manifestIds.length <= 1) {
      accounted.add(manifestIds[0] ?? loadId);
    }
  }
  return accounted;
}

/**
 * Close the stop out automatically once every vehicle on the manifest is
 * accounted for on this device.
 *
 * THIS IS THE SATISFYING PATH, and it ships in the same change as the refusal
 * because `DEFECT_LOG.md` C-26 requires exactly that: "A refusal whose
 * resolution is 'a future PR' is not shippable." Without a caller, the gate
 * withholds every confirm forever and no surface can release it — the same
 * shape of defect C-26 was written about.
 *
 * Called from the finish path, after `queueInspectionFinish` has stamped the
 * vehicle that just completed. When that was the last car, the whole stop is
 * closed and every held confirm is released together — which is precisely the
 * behaviour the gate exists to produce: one release, at the end, instead of
 * each vehicle racing the load gate as it finishes.
 *
 * An EXPLICIT driver-facing closeout affordance is still owed by A11. This does
 * not replace it; it makes the gate honest in the meantime, and it is the
 * behaviour a driver would expect anyway on the common path.
 */
export async function closeOutStopIfComplete(
  loadId: string,
  phase: InspectionPhase,
  manifestVehicleIds: readonly string[]
): Promise<boolean> {
  const accounted = await locallyAccountedVehicleIds(
    loadId,
    phase,
    manifestVehicleIds
  );
  // A manifest with no rows is the legacy one-vehicle shape;
  // `locallyAccountedVehicleIds` reports it under the load's own id.
  const required = manifestVehicleIds.length === 0 ? 1 : manifestVehicleIds.length;
  if (accounted.size < required) return false;
  await assertStopCloseout(loadId, phase, manifestVehicleIds);
  return true;
}

/**
 * Assert the stop is closed out, releasing every held `confirm-workflow` on it.
 *
 * One `mutateStore`, so the stamp and the command re-ensure are serialized
 * against every other mutation — a sync pass cannot observe half of this.
 *
 * `ensureCommand` is identity-keyed on `sessionKey:kind:entityId`, so an
 * existing confirm is REUSED rather than re-minted. That matters: re-minting
 * would issue a fresh `requestId`, and the server's idempotency ledger would
 * then treat a retry as a new request. Running this twice must be inert.
 *
 * `queueInspectionFinish` is untouched. Finishing a vehicle still mints its
 * confirm exactly as before; this only decides when that confirm may be sent.
 */
export async function assertStopCloseout(
  loadId: string,
  phase: InspectionPhase,
  manifestVehicleIds: readonly string[]
): Promise<number> {
  return mutateStore((store) => {
    const manifest = new Set(manifestVehicleIds);
    let asserted = 0;
    const now = new Date().toISOString();
    for (const session of Object.values(store.sessions)) {
      if (session.loadId !== loadId || session.phase !== phase) continue;
      if (session.tripScope) continue;
      const inScope = session.vehicleId
        ? manifest.has(session.vehicleId)
        : manifestVehicleIds.length <= 1;
      if (!inScope) continue;
      if (!session.stopAssertedAt) {
        session.stopAssertedAt = now;
        session.updatedAt = now;
        asserted += 1;
      }
      // Re-ensured even when already asserted: the command may have been
      // pruned, and a stop the driver asserted must not be left with nothing
      // queued to advance it.
      ensureCommand(store, session, 'confirm-workflow', null);
    }
    return asserted;
  });
}

/**
 * Every session recorded for this stop (loadId + phase), whatever their
 * finish state.
 *
 * Read-only, and it does no manifest scoping of its own — that decision is
 * `sessionsInStopScope` in `stop-feedback-host-contract.ts`, kept pure and
 * shared with the Workspace so the same rule decides both "is this session
 * part of the stop" and "may the sheet render".
 */
export async function sessionsForStop(
  loadId: string,
  phase: InspectionPhase
): Promise<DurableInspectionSession[]> {
  await waitForStore();
  const store = await readStore();
  return Object.values(store.sessions).filter(
    (session) => session.loadId === loadId && session.phase === phase
  );
}

/**
 * Stamp `feedback.dismissedAt` on EVERY session of this stop, in one
 * `mutateStore` — the Stop Feedback sheet's Skip button.
 *
 * `finishQueuedAt`, `feedback.answer` and `feedback.dismissedAt` are SESSION
 * fields and there is one session per vehicle per phase. A dismissal that
 * only touched the session the driver happened to have open would leave the
 * sheet ready to reopen the moment they tapped into the very next vehicle on
 * the same stop — the same per-session-gate-on-a-per-load-host defect the
 * render gate exists to fix. `stopFeedbackDismissalKeys` decides the SET;
 * this only applies the write.
 */
export async function dismissStopFeedbackForStop(
  loadId: string,
  phase: InspectionPhase,
  manifestVehicleIds: readonly string[]
): Promise<string[]> {
  return mutateStore((store) => {
    const sessions = Object.values(store.sessions).filter(
      (session) => session.loadId === loadId && session.phase === phase
    );
    const keys = stopFeedbackDismissalKeys(sessions, manifestVehicleIds);
    const now = new Date().toISOString();
    for (const key of keys) {
      const current = store.sessions[key];
      if (!current) continue;
      store.sessions[key] = normalizeSession({
        ...current,
        feedback: {
          ...current.feedback,
          dismissedAt: current.feedback.dismissedAt ?? now,
        },
        updatedAt: now,
      });
    }
    return keys;
  });
}

/**
 * Submit the Stop Feedback answer for the whole stop, in ONE `mutateStore`.
 *
 * `feedback` is a SESSION field — one session per vehicle per phase — but the
 * Workspace hosts the sheet once per (loadId, phase). Queuing the
 * `submit-feedback` command against a single representative session (the
 * `stopFeedbackSubmissionKey`) and leaving its siblings alone left every
 * sibling with `finishQueuedAt` set, `answer` still null and `dismissedAt`
 * still null — exactly the condition `inspection-screen.tsx`'s legacy
 * per-session recovery check reads. Re-opening ANY sibling vehicle's
 * inspection screen re-prompted for feedback the driver had already given —
 * up to eight more times on a nine-car pickup, the exact defect A14 exists to
 * kill, surviving through the recovery path.
 *
 * This stamps every OTHER in-scope session's `dismissedAt` in the SAME
 * mutation that queues the command on the chosen session, so there is no
 * window in which a sibling reads as "not yet asked". The target keeps its
 * own `dismissedAt: null` — an answer, not a dismissal, is what silences it.
 * `stopFeedbackSubmissionKey` / `sessionsInStopScope` decide WHICH keys;
 * this only applies the write.
 */
export async function submitStopFeedbackForStop(
  loadId: string,
  phase: InspectionPhase,
  manifestVehicleIds: readonly string[],
  answer: StopFeedbackAnswer,
  notes: string
): Promise<DurableInspectionSession[]> {
  return mutateStore((store) => {
    const sessions = Object.values(store.sessions).filter(
      (session) => session.loadId === loadId && session.phase === phase
    );
    const rows = sessions.map(feedbackRowOf);
    const targetKey = stopFeedbackSubmissionKey(rows, manifestVehicleIds);
    if (!targetKey) return [];
    const target = store.sessions[targetKey];
    if (!target) return [];
    if (!target.finishQueuedAt) {
      throw new Error(
        'Stop feedback is available only after the inspection is signed.'
      );
    }

    const now = new Date().toISOString();
    const touched: DurableInspectionSession[] = [];

    const nextTarget = normalizeSession({
      ...target,
      feedback: {
        answer,
        notes: normalizeStopFeedbackNotes(notes),
        dismissedAt: null,
        submittedAt: target.feedback.submittedAt,
      },
      updatedAt: now,
    });
    store.sessions[targetKey] = nextTarget;
    ensureCommand(store, nextTarget, 'submit-feedback', null);
    touched.push(nextTarget);

    const siblingKeys = sessionsInStopScope(rows, manifestVehicleIds)
      .map((row) => row.key)
      .filter((key) => key !== targetKey);
    for (const key of siblingKeys) {
      const current = store.sessions[key];
      if (!current) continue;
      const next = normalizeSession({
        ...current,
        feedback: {
          ...current.feedback,
          dismissedAt: current.feedback.dismissedAt ?? now,
        },
        updatedAt: now,
      });
      store.sessions[key] = next;
      touched.push(next);
    }

    return touched;
  });
}
