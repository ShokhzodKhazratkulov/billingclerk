/**
 * WHY a sync pass is running, and what that means for the money caches.
 *
 * THE REGRESSION this exists to close (PR #376): the offline provider's
 * invalidation of the finance/settlement/COD/expense query keys was gated on
 * `(driverSummary?.completed ?? 0) > 0` — "only refetch the money surfaces when
 * this pass actually delivered something". That gate was added for a real
 * reason: without it, every idle pass refetched four money queries and flashed
 * the Pay tab's RefreshControl, and the network listener fires a pass on every
 * radio flap, so a driver in patchy coverage watched the tab strobe.
 *
 * But `completed` counts what THIS DEVICE delivered, and the money facts the
 * Pay tab draws are changed by other people: a dispatcher marks a load paid, a
 * settlement is issued, an expense is approved. On a wedged install — every
 * command `blocked`, so no attempts, so `completed` is 0 forever — the gate
 * never opens and the Pay tab shows the same numbers for the whole foreground
 * life of the app. `completed > 0` is a proxy for "something changed", and it
 * only ever correlated with it (defect class C-31). D-2026-0729-4 already
 * recorded this exact failure once, in the opposite direction: a driver who
 * foregrounded after payroll finalized kept seeing the previous statement,
 * because the latest-settlement key was missing from the lifecycle fanout.
 *
 * The fix keeps both properties by asking a different question — not "did we
 * deliver anything?" but "is this pass one the DRIVER can perceive?".
 *
 * - `mount`, `foreground`, `manual` — the driver just launched, just came back
 *   to the app, or just pressed Sync. Each is bounded by a human action, so
 *   there is no flap to protect against, and each is exactly the moment stale
 *   money data is most likely to be read. ALWAYS invalidate.
 * - `network`, `retry-timer`, `store-change` — machine-driven and unbounded.
 *   A radio flap fires `network` repeatedly, the retry timer re-arms itself,
 *   and every durable enqueue kicks a pass. These keep the #376 gate.
 *
 * `network` staying gated is the knowing trade, and it is the one D-2026-0729-4
 * would argue with: a reconnect after a long dead zone is genuinely a good
 * moment to refresh. It is also the trigger that flaps. The `foreground` path
 * covers the realistic journey (a driver who has been out of signal is not
 * staring at the Pay tab in their pocket), and the statement surfaces carry
 * pull-to-refresh — added by that same defect — as the direct lever. A pass
 * that DOES deliver something on reconnect still invalidates through the
 * `completed > 0` half.
 *
 * ZERO IMPORTS on purpose, so the decision is testable without mounting a
 * provider, a query client or a native store — the same split as
 * `photo-downscale-contract.ts`.
 */

export type SyncTrigger =
  | 'mount'
  | 'foreground'
  | 'network'
  | 'retry-timer'
  | 'store-change'
  | 'manual';

/** Every trigger, so a test can prove this file classifies all of them. */
export const SYNC_TRIGGERS: readonly SyncTrigger[] = [
  'mount',
  'foreground',
  'network',
  'retry-timer',
  'store-change',
  'manual',
];

/**
 * Whether this trigger alone earns a finance refetch, regardless of what the
 * pass delivered.
 *
 * A `switch` rather than a set membership test, so adding a member to
 * `SyncTrigger` is a compile error here instead of silently defaulting to the
 * gated branch — the same reasoning `updateCommandItem` gives for its own
 * exhaustive switch.
 */
export function triggerAlwaysRefreshesFinance(trigger: SyncTrigger): boolean {
  switch (trigger) {
    case 'mount':
    case 'foreground':
    case 'manual':
      return true;
    case 'network':
    case 'retry-timer':
    case 'store-change':
      return false;
  }
}

/**
 * The gate itself.
 *
 * `forcedByTrigger` is passed as a boolean rather than a trigger because the
 * provider ACCUMULATES it: `syncNow` coalesces onto a pass already in flight
 * and returns it, so a foregrounding that arrives mid-pass would otherwise have
 * its trigger thrown away entirely. The provider sets a ref before the coalesce
 * check and clears it here, which means the forcing survives into whichever
 * pass reaches this point — the running one, or the re-entry `rerunRequested`
 * schedules after it.
 */
export function financeRefreshRequired(
  forcedByTrigger: boolean,
  driverCompleted: number
): boolean {
  return forcedByTrigger || driverCompleted > 0;
}
