/**
 * Banner precedence for AppGate (S3/app-gate finding): a wedged sync queue
 * and a plain offline state can both be true at once, and the two used to
 * stack as separate 38pt banners, shifting every screen below by up to 76pt.
 * At most one banner shows at a time. The wedged queue is the worse state —
 * real work stuck, not just offline — so it always wins.
 */
import { isWorkspaceStateUnconfirmed } from '@/lib/workspace-state';

/** An unconfirmed workspace remains unready, but needs its recovery action
 * instead of an endless loading screen. It still cannot render children. */
export function shouldShowWorkspaceLoading(isReady: boolean, error: Error | null): boolean {
  return !isReady && !isWorkspaceStateUnconfirmed(error);
}

export interface GateBanner {
  icon: 'exclamationmark.triangle' | 'wifi.slash';
  message: string;
  /** A wedged-queue notice is informational only; offline offers a retry. */
  pressable: boolean;
}

export function resolveGateBanner(input: {
  wedged: string | null | undefined;
  usingOfflineData: boolean;
}): GateBanner | null {
  if (input.wedged) {
    // Wedged AND offline: keep the worse fact but never lose the only retry
    // affordance — a wedge usually cannot clear without the reconnect.
    return input.usingOfflineData
      ? {
          icon: 'exclamationmark.triangle',
          message: `${input.wedged} Offline — tap to retry.`,
          pressable: true,
        }
      : { icon: 'exclamationmark.triangle', message: input.wedged, pressable: false };
  }
  if (input.usingOfflineData) {
    return {
      icon: 'wifi.slash',
      message: 'Offline. Saved work syncs on reconnect.',
      pressable: true,
    };
  }
  return null;
}
