/**
 * Which capture step a rehydrated inspection screen should land on — the
 * driver's answer, not the reducer's default.
 *
 * `inspection-screen.tsx` seeds `useState<CaptureStep>('photos')`
 * unconditionally, and its focus-rehydrate effect (`loadSession` →
 * `dispatch(captureHydration(stored))`) restores everything else — the
 * covered angles, the attestation, the signer name, the staged signatures —
 * but never touches `step`. A driver killed on the sign step relaunches to
 * `'photos'` and has to re-tap through photos → review → sign from
 * scratch — F8.
 *
 * This module is the fix: a pure function over the durable session, called
 * once from the same rehydrate effect that already restores everything
 * else. Pure because `apps/mobile` runs vitest with `environment: 'node'`
 * and collects only `*.test.ts` — there is no renderer to mount the screen
 * and prove a rule left inline in its `useFocusEffect` callback.
 *
 * ZERO SERVER IMPORTS (C-8): only the step vocabulary, the shared
 * photo-angle list, and the persisted session shape as a type (erased at
 * compile time, so it carries no runtime import at all).
 */
import type { CaptureStep } from '@billingclerk/core/capture-flow';
import { PHOTO_ANGLES } from '@billingclerk/shared/inspection-shared';
import type { DurableInspectionSession } from '@/inspection/store-types';

export function initialStepForSession(
  session: DurableInspectionSession
): CaptureStep {
  // Finish already ran on this session: `finish-contract.ts` only calls
  // `queueInspectionFinish` after every required signature is staged
  // (`repository.ts:270-301`), and nothing un-finishes it. Land on the
  // review/evidence summary, not a sign step with nothing left to sign.
  // Checked FIRST and unconditionally — even a session that somehow reached
  // this state with incomplete capture (should not happen; Finish gates on
  // `canFinish`) must not be sent backward into re-shooting photos.
  if (session.finishQueuedAt !== null) return 'review';

  const covered = new Set(session.evidence.map((item) => item.angle));
  const captureComplete = PHOTO_ANGLES.every((angle) => covered.has(angle));
  if (!captureComplete) return 'photos';

  // Capture is done. If the driver had already started the legal handoff —
  // a signature durably staged (`stageSignature`), or a name durably typed
  // (the sibling F8 fix in `inspection-step-content.tsx` now persists
  // `signerName` on every keystroke, not only at Finish) — put them back on
  // `sign` where they left off, rather than the `review` summary they
  // already passed through to get there.
  const startedSigning =
    Object.keys(session.signatures).length > 0 || Boolean(session.signerName);
  return startedSigning ? 'sign' : 'review';
}

/** `SyncStatusBanner`'s `status`, resolved once — the same precedence the
 *  screen and the photos-step fold line both need (M-30). */
export type InspectionSyncStatus = 'syncing' | 'failed' | 'queued' | 'synced';

export function inspectionSyncStatus(input: {
  failedCount: number;
  pendingCount: number;
  working: boolean;
}): InspectionSyncStatus {
  if (input.working) return 'syncing';
  if (input.failedCount > 0) return 'failed';
  if (input.pendingCount > 0) return 'queued';
  return 'synced';
}

/**
 * D2-10. The ONE sync line the wizard is allowed, resolved to a short word for
 * the footer's `StatusIndicator`.
 *
 * The screen used to say the same thing three times on one scroll: the sync
 * banner at the top, a sentence inside the progress instrument, and a fold
 * line under its bar. `StatusIndicator` clamps to one line and uppercases, so
 * these are WORDS, not the banner's sentences — the banner keeps the detail.
 */
export interface InspectionFooterStatus {
  label: string;
  tone: 'neutral' | 'info' | 'success';
}

export function inspectionFooterStatus(
  status: InspectionSyncStatus,
  input: { pending: number }
): InspectionFooterStatus {
  switch (status) {
    case 'syncing':
      return { label: 'Sending', tone: 'info' };
    case 'failed':
      // Deliberately NOT a danger tone: the failure already has one channel on
      // this screen (`SyncStatusBanner`), and a second alarm in the footer
      // would be the same fact shouted twice — the exact defect D2-1 names.
      return { label: 'Not sent yet', tone: 'neutral' };
    case 'queued':
      return {
        label: `${input.pending} saved on device`,
        tone: 'neutral',
      };
    case 'synced':
      return { label: 'Synced', tone: 'success' };
  }
}
