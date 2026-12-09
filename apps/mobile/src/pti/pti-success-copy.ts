/**
 * What the PTI success screen says once its draft is gone — pulled out of
 * `pti-success-screen.tsx` so the decision stays directly testable (the
 * package's vitest suite is `environment: 'node'` with no renderer).
 *
 * THE DEFECT THIS REPLACES (D-2026-0909-10). "Nothing left to send" was the
 * screen's ONLY answer once `draft` read null, whatever the reason. Right
 * after an acknowledged submit that is a lie: the launch reconcile
 * (`pti-recovery.ts`'s `collectRetiredPtiDrafts`) can run on the very `today`
 * refetch this screen's own `useEffect` triggers, collecting the retired
 * draft — evidence, photos, defect count and all — while the driver is still
 * reading the confirmation. `PtiStore.lastAcknowledged` is the one fact that
 * survives that collection; this decides how RECENT it has to be to still
 * mean "you are looking at the aftermath of your own submit" rather than
 * "you opened this screen with nothing here at all".
 */
import type { PtiType } from './pti-domain';

export interface PtiSuccessEmptyCopy {
  title: string;
  detail: string;
}

/**
 * How long an acknowledgement still reads as "this just happened" rather
 * than a fact from some earlier shift. Generous enough to survive a driver
 * backgrounding the app for a few minutes mid-read, short enough that
 * re-opening this screen tomorrow with nothing queued still reads as empty.
 */
export const RECENT_PTI_ACKNOWLEDGEMENT_WINDOW_MS = 30 * 60 * 1000;

export function isRecentPtiAcknowledgement(
  lastAcknowledgedAt: string | null,
  now: Date
): boolean {
  if (!lastAcknowledgedAt) return false;
  const at = new Date(lastAcknowledgedAt).getTime();
  if (Number.isNaN(at)) return false;
  return Math.abs(now.getTime() - at) <= RECENT_PTI_ACKNOWLEDGEMENT_WINDOW_MS;
}

/**
 * The copy for the screen's "no draft" branch, once `draft` and `template`
 * have both come back null (`pti-success-screen.tsx`'s own `undescribable`
 * arm is a SEPARATE case — a draft that is still here but whose checklist
 * dropped out of `today` — and never reaches this function).
 */
export function ptiSuccessEmptyCopy(input: {
  type: PtiType;
  lastAcknowledgedAt: string | null;
  now: Date;
}): PtiSuccessEmptyCopy {
  if (isRecentPtiAcknowledgement(input.lastAcknowledgedAt, input.now)) {
    const typeLabel = input.type === 'PreTrip' ? 'Pre-trip' : 'Post-trip';
    // Non-null: `isRecentPtiAcknowledgement` already rejected null/unparsable.
    const time = new Date(input.lastAcknowledgedAt as string).toLocaleTimeString(
      undefined,
      { hour: 'numeric', minute: '2-digit' }
    );
    return {
      title: 'Logged on the server',
      detail: `${typeLabel} inspection recorded at ${time}. It is on file for dispatch.`,
    };
  }
  return {
    title: 'Nothing left to send',
    detail:
      'There is no saved inspection on this phone. Anything you submitted is already on file.',
  };
}
