/**
 * RETIRING a driver command the server refused because of what the driver TYPED.
 *
 * Its own module rather than a twenty-line addition to `driver-outbox.ts`,
 * which sits at the 600-line ceiling. A SPLIT, not a bump, and the seam is a
 * real one: every other mutation in that file moves a command ALONG its
 * lifecycle — claim, complete, defer, re-arm, resume — and this one ENDS it.
 *
 * Superseded, not blocked, and the word is the fix. Every consumer in this
 * package already skips `supersededAt !== null` (the load summaries, the merged
 * workflow state, the eligibility scan, the retry timer, `generationsOf`), so
 * this one write removes the row from the queue, from the chain barrier that
 * held every later command behind it, and from every surface that was drawing
 * it as "needs attention" beside a Sync button that could not help (C-72).
 *
 * `generationsOf` skipping it is what makes the driver's next attempt real: the
 * corrected VIN mints a FRESH intent with a FRESH requestId instead of
 * re-arming this row, whose payload still holds the VIN the server just
 * refused. `rearmIntent` never replaces a payload, so before this existed the
 * driver retyped, the same wrong VIN went back on the wire, and the refusal
 * repeated forever.
 *
 * The status stays `blocked` because that is what happened — this command will
 * never be sent — and the reason survives beside it because it is the only
 * thing the sheet can say back to the driver (`retiredVinRefusal`).
 */
import { isStrandedInputRefusal } from './driver-input-refusal';
import { mutateDriverOutbox } from './driver-outbox-store';

export async function retireInputRefusal(
  intentId: string,
  patch: { errorCode: string; reason: string; error: string; detail: unknown }
): Promise<void> {
  await mutateDriverOutbox((outbox) => {
    const intent = outbox.intents[intentId];
    if (!intent) return;
    const now = new Date().toISOString();
    intent.status = 'blocked';
    intent.errorCode = patch.errorCode;
    intent.reason = patch.reason;
    intent.error = patch.error;
    intent.detail = patch.detail;
    intent.nextAttemptAt = null;
    intent.supersededAt = now;
    intent.updatedAt = now;
  });
}

/**
 * THE UPGRADE PATH. Retire refusals the PREVIOUS build left permanently blocked.
 *
 * Without this the fix above reaches nobody who already hit the defect. A phone
 * running 2609.09.1 is holding a `validate-vin` row that is `blocked`, NOT
 * superseded, and named by one of the input refusals (`vin_mismatch` and
 * `vin_missing` on a 422, `vehicle_selection_required` on a 409); the new build's refusal path never runs
 * for it, because the command can never be claimed and so can never be refused
 * again. `nextEligibleIntent` skips it, the chain barrier still holds every
 * later command behind it, and the stop still draws "needs attention" with no
 * cure — the same dead end, on a build that has the cure (C-72's second
 * requirement: a reconcile that may retire, not only a retry).
 *
 * Idempotent by construction: a retired row no longer matches the predicate, so
 * running it on every pass costs one store read and nothing else. Purely local
 * — it needs no server truth, because the refusal it retires was already the
 * server's final answer about a value that no longer exists anywhere but here.
 */
export async function retireStrandedInputRefusals(): Promise<number> {
  return mutateDriverOutbox((outbox) => {
    let retired = 0;
    const now = new Date().toISOString();
    for (const intent of Object.values(outbox.intents)) {
      if (intent.supersededAt !== null) continue;
      if (intent.status !== 'blocked') continue;
      if (intent.payload.kind !== 'workflow') continue;
      // The status is the REASON's own, never a literal 422. An older build
      // wrote `http_409` on a `vehicle_selection_required` row and `http_422`
      // on a mismatched VIN, and a sweep keyed to one of them strands the
      // other exactly as before (D-2026-0909-8).
      if (
        !isStrandedInputRefusal({
          command: intent.payload.value.command,
          errorCode: intent.errorCode,
          reason: intent.reason,
        })
      ) {
        continue;
      }
      intent.supersededAt = now;
      intent.updatedAt = now;
      retired += 1;
    }
    return retired;
  });
}
