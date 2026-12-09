/**
 * WHICH react-query caches a finished sync pass invalidates, and on what
 * evidence.
 *
 * Split out of `offline-sync-provider.tsx` at this repository's 600-line
 * ceiling, on the same seam `driver-queue.ts` used: the provider owns the DRAIN
 * (triggers, coalescing, backoff, the merged banner) and this owns the C-4
 * fan-out that follows it. Keeping the fan-out in one named place is also the
 * standing prevention for that class — every mutation must enumerate every
 * query root that reads the rows it touched, and an inventory scattered through
 * a 600-line effect is an inventory nobody can audit.
 *
 * NO NATIVE IMPORTS and no store reads: this takes facts the pass already
 * measured and turns them into invalidations.
 */
import type { QueryClient } from '@tanstack/react-query';
import { expenseListQueryKey, financeSummaryQueryKey } from '@/lib/finance';
import { latestSettlementQueryKey } from '@/lib/settlements';
import { ptiHistoryQueryKey, ptiTodayQueryKey } from '@/pti/use-pti';
import {
  triggerAlwaysRefreshesFinance,
  type SyncTrigger,
} from '@/offline/sync-trigger';

export interface SyncPassOutcome {
  /** The signed-in driver's profile id, for the PTI keys. */
  profileId: string;
  organizationId: string;
  /** The key every auth-scoped money query is namespaced by. */
  authenticationKey: string | null;
  /** A PTI submission actually reached the server on this pass. */
  ptiSynced: boolean;
  /** Physical work creates before-loading and after-unloading PTI tasks. */
  workSynced?: boolean;
  /**
   * WHY the pass ran, when the caller knows.
   *
   * Optional because the provider that calls this does not pass it yet, and
   * `refreshFinance` already carries the same answer for the finance keys.
   * When it IS supplied, a perceivable trigger refreshes the PTI card too —
   * see `ptiRefreshRequired`.
   */
  trigger?: SyncTrigger;
  /**
   * The money surfaces must be refetched. Decided by
   * `financeRefreshRequired` — a perceivable trigger, or a delivery this pass
   * actually made. See `@/offline/sync-trigger` for the full argument.
   */
  refreshFinance: boolean;
}

/**
 * Whether this pass must refetch the PTI Today card and history.
 *
 * `ptiSynced` alone is the same C-31 proxy `refreshFinance` was fixed for: it
 * counts what THIS DEVICE submitted, while the facts on the card are also
 * changed elsewhere — the office voids an inspection, the shift day rolls over
 * at local midnight, a second device submits the post-trip. On an install with
 * nothing to send, `ptiSynced` is false forever and the card kept whatever it
 * drew at launch. So a pass the DRIVER can perceive (mount, foreground, a Sync
 * tap) refetches it, on exactly the rationale `financeRefreshRequired` gives —
 * and the machine-driven triggers keep the narrow gate, so a radio flap cannot
 * strobe the card.
 *
 * `refreshFinance` is the fallback when the caller passes no trigger: it is
 * already true for every perceivable trigger, so the honest reading of "the
 * money surfaces are being refreshed for a reason the driver caused" is that
 * this one should be too.
 */
export function ptiRefreshRequired(outcome: SyncPassOutcome): boolean {
  if (outcome.ptiSynced || outcome.workSynced) return true;
  return outcome.trigger === undefined
    ? outcome.refreshFinance
    : triggerAlwaysRefreshesFinance(outcome.trigger);
}

export async function invalidateAfterSyncPass(
  queryClient: QueryClient,
  outcome: SyncPassOutcome
): Promise<void> {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: ["external-inspection-tasks"] }),
    queryClient.invalidateQueries({ queryKey: ["external-inspection-outbox"] }),
    queryClient.invalidateQueries({ queryKey: ['mobile-operations-inbox'] }),
    queryClient.invalidateQueries({ queryKey: ['mobile-operations-outbox'] }),
    // C-4: the Today card's completed/streak state and the history list must
    // reflect a submission the instant it actually reaches the server — never
    // merely because the driver tapped Submit locally. And ALSO on a pass the
    // driver caused, because `ptiSynced` only counts this device's own sends
    // (`ptiRefreshRequired`).
    ...(ptiRefreshRequired(outcome)
      ? [
          queryClient.invalidateQueries({
            queryKey: ptiTodayQueryKey(
              outcome.profileId,
              outcome.organizationId
            ),
          }),
          queryClient.invalidateQueries({
            queryKey: ptiHistoryQueryKey(
              outcome.profileId,
              outcome.organizationId
            ),
          }),
        ]
      : []),
    // C-4, and on the same rule: a COD report, an expense claim, or a
    // settlement changes what the finance surfaces must draw, and it does so
    // when the SERVER takes it — never when the driver tapped Send.
    //
    // PR 376 gated this on `completed > 0` alone, which broke the OTHER half of
    // the same rule. `completed` counts what THIS DEVICE delivered, and the
    // facts on the Pay tab are changed by other people — a dispatcher marking a
    // load paid, a settlement being issued. On an install wedged by the photo
    // 413 (everything blocked, no attempts, so `completed` is 0 forever) the
    // gate never opened and the Pay tab showed the same numbers for the app's
    // whole foreground life. That is C-31: a proxy signal read as proof of the
    // thing it only correlates with — and D-2026-0729-4 is the same defect from
    // the other side, a driver who foregrounded after payroll finalized and
    // kept seeing the previous statement.
    //
    // `refreshFinance` now asks whether the pass is one the DRIVER can perceive
    // — mount, foreground and a Sync tap always refetch, while the
    // machine-driven triggers keep PR 376's answer, which is what stops a radio
    // flap flashing the Pay tab's RefreshControl.
    //
    // ALL FIVE KEYS OR NONE. They are one screen's worth of facts, and
    // refreshing a subset is how the Pay tab ends up drawing a settlement
    // against a stale summary.
    ...(outcome.refreshFinance
      ? [
          queryClient.invalidateQueries({ queryKey: ['mobile-cod-prompt'] }),
          queryClient.invalidateQueries({ queryKey: ['mobile-load-finance'] }),
          queryClient.invalidateQueries({
            queryKey: financeSummaryQueryKey(outcome.authenticationKey),
          }),
          queryClient.invalidateQueries({
            queryKey: expenseListQueryKey(outcome.authenticationKey),
          }),
          queryClient.invalidateQueries({
            queryKey: latestSettlementQueryKey(outcome.authenticationKey),
          }),
        ]
      : []),
  ]);
}
