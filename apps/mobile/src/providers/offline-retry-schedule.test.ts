import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SyncQueueFailure } from '@/offline/sync-isolation';
import { nextFutureRetryAt } from '@/offline/retry-wake-contract';
import { nextOfflineRetryAt } from './offline-retry-schedule';

const readers = vi.hoisted(() => ({
  inspection: vi.fn<() => Promise<string | null>>(),
  pti: vi.fn<() => Promise<string | null>>(),
  driver: vi.fn<() => Promise<string | null>>(),
  trip: vi.fn<() => Promise<string | null>>(),
  external: vi.fn<() => Promise<string | null>>(),
}));

vi.mock('@/inspection/repository', () => ({
  nextInspectionRetryAt: readers.inspection,
}));
vi.mock('@/external-inspection/external-inspection-outbox', () => ({ nextExternalInspectionRetryAt: readers.external }));
vi.mock('@/pti/pti-repository', () => ({ nextPtiRetryAt: readers.pti }));
vi.mock('@/offline/driver-outbox', () => ({
  nextDriverRetryAt: readers.driver,
}));
vi.mock('@/offline/trip-outbox', () => ({
  nextTripRetryAt: readers.trip,
}));

const NOW = new Date('2026-08-24T17:41:04.000Z');
const SCOPE = { orgId: 'org_trip_pilot', userId: 'user_1' };

describe('nextFutureRetryAt', () => {
  it('returns only the earliest deadline strictly after the completed pass', () => {
    expect(
      nextFutureRetryAt(
        [
          '2026-08-24T17:41:03.000Z',
          '2026-08-24T17:41:04.000Z',
          '2026-08-24T17:42:00.000Z',
          '2026-08-24T17:41:30.000Z',
        ],
        NOW
      )
    ).toBe('2026-08-24T17:41:30.000Z');
  });

  it('fails loud on corrupt durable timing', () => {
    expect(() => nextFutureRetryAt(['not-a-date'], NOW)).toThrow(
      'Saved offline retry timing is unreadable.'
    );
  });
});

describe('nextOfflineRetryAt', () => {
  beforeEach(() => {
    readers.inspection.mockResolvedValue(null);
    readers.pti.mockResolvedValue(null);
    readers.driver.mockResolvedValue(null);
    readers.trip.mockResolvedValue(null);
    readers.external.mockResolvedValue(null);
  });

  it('does not re-arm after every queue returns an already-due deadline', async () => {
    readers.inspection.mockResolvedValue('2026-08-24T17:40:00.000Z');
    readers.pti.mockResolvedValue('2026-08-24T17:41:04.000Z');
    readers.driver.mockResolvedValue('2026-08-23T17:41:04.000Z');
    readers.trip.mockResolvedValue('2026-08-24T17:41:03.999Z');
    const failures: SyncQueueFailure[] = [];

    await expect(
      nextOfflineRetryAt(SCOPE, (failure) => failures.push(failure), NOW)
    ).resolves.toBeNull();
    expect(failures).toEqual([]);
  });

  it('keeps a future queue wake while isolating an unreadable sibling', async () => {
    readers.inspection.mockResolvedValue('corrupt');
    readers.driver.mockResolvedValue('2026-08-24T17:43:00.000Z');
    readers.trip.mockResolvedValue('2026-08-24T17:42:00.000Z');
    const failures: SyncQueueFailure[] = [];

    await expect(
      nextOfflineRetryAt(SCOPE, (failure) => failures.push(failure), NOW)
    ).resolves.toBe('2026-08-24T17:42:00.000Z');
    expect(failures).toEqual([
      {
        queue: 'inspection',
        message: 'Saved offline retry timing is unreadable.',
      },
    ]);
  });
});
