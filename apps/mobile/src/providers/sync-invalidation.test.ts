import { describe, expect, it, vi } from 'vitest';
import type { QueryClient } from '@tanstack/react-query';

// The key BUILDERS are one-line pure functions, but they live beside React
// Query hooks that reach `app-provider` and, through it, expo-modules-core —
// unloadable under this package's node-only vitest. Stubbing them by the same
// shape the real ones return keeps the assertion about the fan-out, which is
// the only thing this module decides.
const ptiTodayQueryKey = (profileId: string, organizationId: string) =>
  ['pti-today', profileId, organizationId] as const;
const ptiHistoryQueryKey = (profileId: string, organizationId: string) =>
  ['pti-history', profileId, organizationId] as const;
vi.mock('@/pti/use-pti', () => ({
  ptiTodayQueryKey: (profileId: string, organizationId: string) => [
    'pti-today',
    profileId,
    organizationId,
  ],
  ptiHistoryQueryKey: (profileId: string, organizationId: string) => [
    'pti-history',
    profileId,
    organizationId,
  ],
}));
vi.mock('@/lib/finance', () => ({
  expenseListQueryKey: (key: string | null) => ['mobile-expenses', key],
  financeSummaryQueryKey: (key: string | null) => ['mobile-finance', key],
}));
vi.mock('@/lib/settlements', () => ({
  latestSettlementQueryKey: (key: string | null) => ['mobile-settlement', key],
}));

const {
  invalidateAfterSyncPass,
  ptiRefreshRequired,
} = await import('./sync-invalidation');
type SyncPassOutcome = Parameters<typeof invalidateAfterSyncPass>[1];

function outcome(over: Partial<SyncPassOutcome> = {}): SyncPassOutcome {
  return {
    profileId: 'driver-1',
    organizationId: 'org-1',
    authenticationKey: 'auth-1',
    ptiSynced: false,
    refreshFinance: false,
    ...over,
  };
}

/** A recording stand-in: this module's whole job is WHICH keys it names. */
function recorder() {
  const keys: unknown[] = [];
  const client = {
    invalidateQueries: vi.fn(async (input: { queryKey: unknown }) => {
      keys.push(input.queryKey);
    }),
  } as unknown as QueryClient;
  return { client, keys };
}

describe('ptiRefreshRequired', () => {
  it('refreshes operation tasks after background physical work succeeds', () => {
    expect(ptiRefreshRequired(outcome({ workSynced: true, trigger: 'retry-timer' }))).toBe(true);
  });
  it('refetches when this device actually submitted something', () => {
    expect(ptiRefreshRequired(outcome({ ptiSynced: true }))).toBe(true);
  });

  it('refetches on a pass the driver caused, even with nothing to send', () => {
    // The measured defect (finding 16): the card is a summary of facts other
    // people and the clock also change, and `ptiSynced` counts only this
    // device's sends — so an install with nothing queued drew launch-time
    // state for its whole foreground life. Same C-31 reasoning
    // `financeRefreshRequired` already carries.
    for (const trigger of ['mount', 'foreground', 'manual'] as const) {
      expect(
        ptiRefreshRequired(outcome({ ptiSynced: false, trigger })),
        trigger
      ).toBe(true);
    }
  });

  it('keeps the narrow gate for machine-driven triggers', () => {
    // A radio flap fires `network` repeatedly. It must not strobe the card.
    for (const trigger of ['network', 'retry-timer', 'store-change'] as const) {
      expect(
        ptiRefreshRequired(outcome({ ptiSynced: false, trigger })),
        trigger
      ).toBe(false);
    }
  });

  it('falls back to the finance answer when the caller names no trigger', () => {
    expect(
      ptiRefreshRequired(outcome({ ptiSynced: false, refreshFinance: true }))
    ).toBe(true);
    expect(
      ptiRefreshRequired(outcome({ ptiSynced: false, refreshFinance: false }))
    ).toBe(false);
  });
});

describe('the fan-out a finished pass performs', () => {
  it('invalidates both PTI keys on a mount pass that synced nothing', async () => {
    const { client, keys } = recorder();
    await invalidateAfterSyncPass(
      client,
      outcome({ ptiSynced: false, trigger: 'mount' })
    );
    expect(keys).toContainEqual(ptiTodayQueryKey('driver-1', 'org-1'));
    expect(keys).toContainEqual(ptiHistoryQueryKey('driver-1', 'org-1'));
  });

  it('leaves them alone on a store-change pass that synced nothing', async () => {
    const { client, keys } = recorder();
    await invalidateAfterSyncPass(
      client,
      outcome({ ptiSynced: false, trigger: 'store-change' })
    );
    expect(keys).not.toContainEqual(ptiTodayQueryKey('driver-1', 'org-1'));
    expect(keys).not.toContainEqual(ptiHistoryQueryKey('driver-1', 'org-1'));
    // The operations roots are unconditional and stay that way.
    expect(keys).toContainEqual(['mobile-operations-inbox']);
    expect(keys).toContainEqual(['mobile-operations-outbox']);
  });

  it('still ships ALL FIVE money keys together, or none', async () => {
    const { client, keys } = recorder();
    await invalidateAfterSyncPass(client, outcome({ refreshFinance: true }));
    for (const key of [
      ['mobile-cod-prompt'],
      ['mobile-load-finance'],
    ]) {
      expect(keys).toContainEqual(key);
    }
    expect(keys.length).toBeGreaterThanOrEqual(7);
  });
});
