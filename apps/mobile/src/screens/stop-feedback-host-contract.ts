/**
 * Whether the Stop Feedback sheet may render on the Workspace, and which
 * session carries the write — separated from the screen exactly the way
 * `stop-workspace-contract.ts` separates the rest of this screen's state.
 *
 * The sheet used to open per VEHICLE, inside `inspection-screen.tsx`, the
 * instant a signature landed — a private question about "the people at this
 * location" put in front of whoever is holding the phone, on a load where
 * that could still be the consignee. Hosting it here, gated on the WHOLE
 * stop rather than one session, is what turns nine prompts on a nine-car
 * pickup into one.
 *
 * `finishQueuedAt` and `feedback` are SESSION fields — one session per
 * vehicle per phase — so "may this render", "which sessions does a
 * dismissal touch" and "which session carries the answer" all have to
 * reason over every session of the stop, never one. Kept pure and
 * zero-store so every decision is provable in node without a renderer (A8's
 * lesson, restated).
 */

export interface StopFeedbackSessionRow {
  key: string;
  vehicleId: string | null;
  finishQueuedAt: string | null;
  feedback: {
    answer: string | null;
    dismissedAt: string | null;
  };
}

/**
 * The sessions of THIS stop that count toward the manifest — the same
 * legacy-fallback shape `locallyAccountedVehicleIds` and `assertStopCloseout`
 * both use: a manifest that predates per-vehicle rows carries one session
 * with a null vehicleId, and it counts only when there is at most one car.
 */
export function sessionsInStopScope<T extends { vehicleId: string | null }>(
  sessions: readonly T[],
  manifestVehicleIds: readonly string[]
): T[] {
  const manifest = new Set(manifestVehicleIds);
  return sessions.filter((session) =>
    session.vehicleId
      ? manifest.has(session.vehicleId)
      : manifestVehicleIds.length <= 1
  );
}

/**
 * May the Stop Feedback sheet render?
 *
 * Only once EVERY vehicle on the manifest is locally finished — a per-load
 * host must never offer feedback on a stop that still has open cars, or a
 * driver two cars into a nine-car pickup sees it early. And only while none
 * of those sessions already carries an answer or a dismissal, so the prompt
 * cannot reopen every time the driver revisits the Workspace after handling
 * it once.
 */
export function stopFeedbackMayRender(
  sessions: readonly StopFeedbackSessionRow[],
  manifestVehicleIds: readonly string[]
): boolean {
  const inScope = sessionsInStopScope(sessions, manifestVehicleIds);
  const required =
    manifestVehicleIds.length === 0 ? 1 : manifestVehicleIds.length;
  if (inScope.length < required) return false;
  if (!inScope.every((session) => session.finishQueuedAt)) return false;
  return inScope.every(
    (session) => !session.feedback.answer && !session.feedback.dismissedAt
  );
}

/**
 * Every session key a dismissal must write `dismissedAt` to — every session
 * of this stop, never only the one the driver happened to have open last.
 * Skipping a sibling here is how the sheet would reopen the moment the
 * driver taps into the very next vehicle.
 */
export function stopFeedbackDismissalKeys(
  sessions: readonly StopFeedbackSessionRow[],
  manifestVehicleIds: readonly string[]
): string[] {
  return sessionsInStopScope(sessions, manifestVehicleIds).map(
    (session) => session.key
  );
}

/**
 * Which session's `submit-feedback` command carries the answer.
 *
 * Any in-scope session works — the server reads the STOP, not the vehicle —
 * but the choice has to be deterministic, or two renders of the same stop
 * could queue the command against two different sessions and the driver
 * would see the same answer appear to submit twice. Sorted by key so the
 * pick never depends on object iteration order.
 */
export function stopFeedbackSubmissionKey(
  sessions: readonly StopFeedbackSessionRow[],
  manifestVehicleIds: readonly string[]
): string | null {
  const inScope = sessionsInStopScope(sessions, manifestVehicleIds);
  if (inScope.length === 0) return null;
  return [...inScope].sort((a, b) => a.key.localeCompare(b.key))[0].key;
}
