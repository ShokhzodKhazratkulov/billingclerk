/**
 * When a row blocked on authentication may be put back in the queue.
 *
 * PURE, and shared by all three outboxes (inspection commands, driver intents,
 * Trip intents) rather than restated in each. Restating it is how two queues end
 * up disagreeing about what a 401 means while the driver reads one banner fed by
 * both — the same argument `DriverIntentStatus` makes for importing the status
 * vocabulary instead of copying it.
 */

/** The three durable columns a 401 writes, whichever store holds the row. */
export interface AuthenticationBlockedRow {
  status: string;
  errorCode: string | null;
  blockedAuthenticationKey: string | null;
  /** WHO was signed in when the 401 landed. Null on any row written before
   *  this column existed — see `shouldResumeBlockedRow` for what that means. */
  blockedUserId: string | null;
}

/**
 * Whether a sync pass should run the resume sweep at all.
 *
 * `lastResumed*` is process-lifetime bookkeeping (`SyncRecoveryState`) that only
 * skips a redundant store read; the durable decision is per row, below.
 *
 * A userId change re-arms the sweep even when the authentication key somehow
 * repeats. That is not defensive noise: the sweep is the only thing that can
 * REFUSE the previous user's rows, and it can only refuse them if it runs.
 */
export function shouldResumeAuthenticationCommands(
  lastResumedAuthenticationKey: string | null,
  currentAuthenticationKey: string | null,
  lastResumedUserId: string | null,
  currentUserId: string | null
): boolean {
  if (currentAuthenticationKey === null || currentUserId === null) return false;
  if (currentUserId !== lastResumedUserId) return true;
  return currentAuthenticationKey !== lastResumedAuthenticationKey;
}

/**
 * Whether THIS row may be revived under the session that is signed in now.
 *
 * Three conditions, and the third is the one that was missing:
 *
 *  1. It is actually parked on a 401 (`blocked` + `authentication_required`).
 *     `blocked` alone is terminal for good reasons elsewhere — a photo-cap 409,
 *     a signed-phase conflict — and reviving those would re-send a request the
 *     server has already refused on its merits.
 *  2. The session has genuinely CHANGED. Re-queueing under the same key that
 *     just took the 401 is a spin, not a recovery.
 *  3. THE SAME PERSON is signing in. A new `sessionId` for the same driver is
 *     the case this exists for — they re-authenticated and their queued work
 *     must go. A different driver on the same phone is the case that must be
 *     refused: their cookie would carry the previous driver's COD attestation,
 *     expense claim or signed inspection to the server under their name.
 *
 * `blockedUserId === null` is a row written before that column existed. It is
 * treated as resumable: the row lives in a per-actor document (see
 * `src/lib/actor-scope.ts`), so the only actor that can read it is the one it
 * belongs to, and refusing it instead would strand exactly the queued work F3
 * exists to un-strand.
 */
export function shouldResumeBlockedRow(
  row: AuthenticationBlockedRow,
  currentAuthenticationKey: string,
  currentUserId: string | null
): boolean {
  if (row.status !== 'blocked') return false;
  if (row.errorCode !== 'authentication_required') return false;
  if (row.blockedAuthenticationKey === currentAuthenticationKey) return false;
  if (row.blockedUserId !== null && row.blockedUserId !== currentUserId) {
    return false;
  }
  return true;
}
