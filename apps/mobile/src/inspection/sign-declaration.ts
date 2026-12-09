/**
 * What the signature declares about the marks the driver removed (F6).
 *
 * A queued `delete-damage` races the signature and loses. The sign barrier in
 * `sync-contract.ts` deliberately EXCLUDES that command — a permanently stuck
 * delete must never cost the driver a signature — so a delete that took one
 * transient 5xx is still pending when `sign-inspection` posts, the server signs
 * with the mark still in the database, and the retry then meets the post-sign
 * seal and dies terminal. The signed bill of lading keeps a mark the driver
 * removed and neither signer ever saw.
 *
 * So the removal stops being a separate write that has to win a race, and
 * becomes part of the signature itself: the sign request names the marks this
 * device retired, and the server applies them inside the signing transaction.
 * The barrier rationale survives untouched — with the declaration, a stuck
 * delete now costs nothing at all.
 *
 * PURE, and its own module, for two reasons. The decision has to be reachable
 * by a node test without the durable store or a mocked `fetch`; and every file
 * under `apps/mobile/src` is walked by the release network-source contract, so
 * a module with zero imports can never become a place network behaviour hides.
 */
import type { DurableInspectionSession } from './store-types';

/**
 * The SERVER ids of marks this device retired before the signature.
 *
 * Built by the transport performer at SEND time, never at enqueue time, and
 * that is the property that matters: `sync.ts` reloads the session at the top
 * of every loop iteration, so the set handed to `signInspection` is the driver's
 * state as of this attempt. A set captured when `queueInspectionFinish` minted
 * the command would miss exactly the removal this defect is about — the one the
 * driver made after tapping Finish, which `assertUnsigned` deliberately permits.
 *
 * A tombstone with NO `remoteId` is skipped. It is unreachable at signing time
 * (`nextEligibleCommand` holds the signature until every `upload-damage`
 * reaches `done`, so every mark this device sent has its id by now), and the
 * skip fails in the safe direction anyway: a mark the server never received
 * cannot be named, and naming nothing removes nothing.
 *
 * LIVE marks are never named. The declaration is a list of removals, not a
 * picture of the screen, and the difference is load-bearing: the web capture
 * page writes marks to the SAME inspection and phase, this device never
 * hydrates `damages` from the server, so a "delete everything I cannot see"
 * instruction would destroy a consignee's delivery exception the moment the
 * driver signed from the app.
 */
export function declaredRemovedConditionMarkIds(
  session: Pick<DurableInspectionSession, 'damages'>
): string[] {
  const ids: string[] = [];
  for (const mark of session.damages) {
    if (!mark.removedAt) continue;
    if (!mark.remoteId) continue;
    if (ids.includes(mark.remoteId)) continue;
    ids.push(mark.remoteId);
  }
  return ids;
}
