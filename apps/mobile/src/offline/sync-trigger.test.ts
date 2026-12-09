/**
 * The one true PR #376 regression, pinned.
 *
 * #376 gated the finance/settlement/COD/expense invalidation on
 * `(driverSummary?.completed ?? 0) > 0` to stop a radio flap flashing the Pay
 * tab's RefreshControl. `completed` counts what THIS DEVICE delivered — so on a
 * wedged install (everything blocked, no attempts, `completed` 0 forever) the
 * Pay tab never refreshed again for the app's whole foreground life, and a
 * dispatcher marking a load paid or a settlement being issued was invisible.
 * That is C-31, and D-2026-0729-4 is the same defect from the other side.
 */
import { describe, expect, it } from 'vitest';
import {
  financeRefreshRequired,
  SYNC_TRIGGERS,
  triggerAlwaysRefreshesFinance,
  type SyncTrigger,
} from './sync-trigger';

describe('which passes always refresh the money surfaces', () => {
  it('THE REGRESSION: a foreground pass refreshes even when nothing was delivered', () => {
    // The wedged install. Every command blocked, so `completed` can never leave
    // zero, and #376 left the Pay tab frozen on it.
    expect(financeRefreshRequired(triggerAlwaysRefreshesFinance('foreground'), 0)).toBe(true);
    expect(financeRefreshRequired(triggerAlwaysRefreshesFinance('mount'), 0)).toBe(true);
    expect(financeRefreshRequired(triggerAlwaysRefreshesFinance('manual'), 0)).toBe(true);
  });

  it('KEEPS the #376 fix: a machine-driven idle pass does not refetch', () => {
    // The reason the gate was added. A radio flap fires `network` repeatedly,
    // the retry timer re-arms itself, and every durable enqueue kicks a pass.
    for (const trigger of ['network', 'retry-timer', 'store-change'] as SyncTrigger[]) {
      expect(financeRefreshRequired(triggerAlwaysRefreshesFinance(trigger), 0)).toBe(false);
    }
  });

  it('a machine-driven pass that DID deliver still refetches', () => {
    for (const trigger of ['network', 'retry-timer', 'store-change'] as SyncTrigger[]) {
      expect(financeRefreshRequired(triggerAlwaysRefreshesFinance(trigger), 1)).toBe(true);
    }
  });

  it('classifies every trigger, with no silent default', () => {
    // The switch in `triggerAlwaysRefreshesFinance` is exhaustive, so a new
    // member is a compile error rather than a quiet fall into the gated branch.
    const classified = SYNC_TRIGGERS.map((trigger) => [
      trigger,
      triggerAlwaysRefreshesFinance(trigger),
    ]);
    expect(classified).toEqual([
      ['mount', true],
      ['foreground', true],
      ['network', false],
      ['retry-timer', false],
      ['store-change', false],
      ['manual', true],
    ]);
  });

  it('accumulates a forcing trigger that a coalesced pass would otherwise drop', () => {
    // `syncNow` returns the pass already in flight, so a foregrounding that
    // lands mid-pass has no pass of its own to carry its trigger. The provider
    // sets the ref BEFORE the coalesce check; this is the shape it then reads.
    expect(financeRefreshRequired(true, 0)).toBe(true);
    expect(financeRefreshRequired(false, 0)).toBe(false);
  });
});
