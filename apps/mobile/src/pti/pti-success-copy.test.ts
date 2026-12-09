import { describe, expect, it } from 'vitest';
import {
  isRecentPtiAcknowledgement,
  ptiSuccessEmptyCopy,
  RECENT_PTI_ACKNOWLEDGEMENT_WINDOW_MS,
} from './pti-success-copy';

const NOW = new Date('2026-09-09T19:35:00.000Z');

describe('isRecentPtiAcknowledgement', () => {
  it('is false with nothing ever acknowledged', () => {
    expect(isRecentPtiAcknowledgement(null, NOW)).toBe(false);
  });

  it('is false for unparsable input rather than throwing', () => {
    expect(isRecentPtiAcknowledgement('not a date', NOW)).toBe(false);
  });

  it('is true right after acknowledgement, and at the edge of the window', () => {
    expect(isRecentPtiAcknowledgement(NOW.toISOString(), NOW)).toBe(true);
    const atEdge = new Date(
      NOW.getTime() - RECENT_PTI_ACKNOWLEDGEMENT_WINDOW_MS
    ).toISOString();
    expect(isRecentPtiAcknowledgement(atEdge, NOW)).toBe(true);
  });

  it('is false once the window has passed', () => {
    const stale = new Date(
      NOW.getTime() - RECENT_PTI_ACKNOWLEDGEMENT_WINDOW_MS - 1000
    ).toISOString();
    expect(isRecentPtiAcknowledgement(stale, NOW)).toBe(false);
  });
});

describe('ptiSuccessEmptyCopy', () => {
  it('confirms the record right after an acknowledged submit (D-2026-0909-10)', () => {
    const copy = ptiSuccessEmptyCopy({
      type: 'PreTrip',
      lastAcknowledgedAt: '2026-09-09T19:35:00.000Z',
      now: NOW,
    });
    expect(copy.title).toBe('Logged on the server');
    expect(copy.detail).toMatch(/^Pre-trip inspection recorded at/);
    expect(copy.detail).toMatch(/It is on file for dispatch\.$/);
  });

  it('names the correct type for a post-trip', () => {
    const copy = ptiSuccessEmptyCopy({
      type: 'PostTrip',
      lastAcknowledgedAt: NOW.toISOString(),
      now: NOW,
    });
    expect(copy.detail).toMatch(/^Post-trip inspection recorded at/);
  });

  it('falls back to the genuinely-empty copy with no recent acknowledgement', () => {
    const copy = ptiSuccessEmptyCopy({
      type: 'PreTrip',
      lastAcknowledgedAt: null,
      now: NOW,
    });
    expect(copy).toEqual({
      title: 'Nothing left to send',
      detail:
        'There is no saved inspection on this phone. Anything you submitted is already on file.',
    });
  });

  it('falls back once a past acknowledgement has aged out of the window', () => {
    const stale = new Date(
      NOW.getTime() - RECENT_PTI_ACKNOWLEDGEMENT_WINDOW_MS - 1000
    ).toISOString();
    const copy = ptiSuccessEmptyCopy({
      type: 'PreTrip',
      lastAcknowledgedAt: stale,
      now: NOW,
    });
    expect(copy.title).toBe('Nothing left to send');
  });
});
