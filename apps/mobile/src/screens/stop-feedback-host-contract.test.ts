import { describe, expect, it } from 'vitest';
import {
  sessionsInStopScope,
  stopFeedbackDismissalKeys,
  stopFeedbackMayRender,
  stopFeedbackSubmissionKey,
  type StopFeedbackSessionRow,
} from './stop-feedback-host-contract';

function row(
  key: string,
  vehicleId: string | null,
  overrides: Partial<StopFeedbackSessionRow> = {}
): StopFeedbackSessionRow {
  return {
    key,
    vehicleId,
    finishQueuedAt: null,
    feedback: { answer: null, dismissedAt: null },
    ...overrides,
  };
}

const MANIFEST = ['v1', 'v2', 'v3'];

describe('sessionsInStopScope', () => {
  it('drops a session for a vehicle not on this manifest', () => {
    const sessions = [row('a', 'v1', { finishQueuedAt: 'now' }), row('b', 'stranger')];
    expect(sessionsInStopScope(sessions, MANIFEST).map((s) => s.key)).toEqual(['a']);
  });

  it('keeps the legacy null-vehicle session only for a single-car manifest', () => {
    const legacy = [row('legacy', null)];
    expect(sessionsInStopScope(legacy, ['v1'])).toHaveLength(1);
    expect(sessionsInStopScope(legacy, MANIFEST)).toHaveLength(0);
  });
});

describe('stopFeedbackMayRender', () => {
  it('is false on vehicle 1 of 3, true only after vehicle 3', () => {
    const oneDone = [
      row('a', 'v1', { finishQueuedAt: 'now' }),
      row('b', 'v2'),
      row('c', 'v3'),
    ];
    expect(stopFeedbackMayRender(oneDone, MANIFEST)).toBe(false);

    const allDone = [
      row('a', 'v1', { finishQueuedAt: 'now' }),
      row('b', 'v2', { finishQueuedAt: 'now' }),
      row('c', 'v3', { finishQueuedAt: 'now' }),
    ];
    expect(stopFeedbackMayRender(allDone, MANIFEST)).toBe(true);
  });

  it('is false when the manifest has more vehicles than there are sessions', () => {
    const partial = [row('a', 'v1', { finishQueuedAt: 'now' })];
    expect(stopFeedbackMayRender(partial, MANIFEST)).toBe(false);
  });

  it('stays false once any session in scope already carries an answer', () => {
    const allDone = [
      row('a', 'v1', { finishQueuedAt: 'now', feedback: { answer: 'Yes', dismissedAt: null } }),
      row('b', 'v2', { finishQueuedAt: 'now' }),
      row('c', 'v3', { finishQueuedAt: 'now' }),
    ];
    expect(stopFeedbackMayRender(allDone, MANIFEST)).toBe(false);
  });

  it('stays false once any session in scope already carries a dismissal', () => {
    const allDone = [
      row('a', 'v1', { finishQueuedAt: 'now', feedback: { answer: null, dismissedAt: 'now' } }),
      row('b', 'v2', { finishQueuedAt: 'now' }),
      row('c', 'v3', { finishQueuedAt: 'now' }),
    ];
    expect(stopFeedbackMayRender(allDone, MANIFEST)).toBe(false);
  });

  it('ignores a session for a vehicle outside the manifest, in either direction', () => {
    // A stray session must neither block (it is not owed) nor let the stop
    // through early (it is not one of the three that must finish).
    const allDone = [
      row('a', 'v1', { finishQueuedAt: 'now' }),
      row('b', 'v2', { finishQueuedAt: 'now' }),
      row('c', 'v3', { finishQueuedAt: 'now' }),
      row('stray', 'v99'),
    ];
    expect(stopFeedbackMayRender(allDone, MANIFEST)).toBe(true);
  });

  it('handles the single-vehicle legacy manifest (no vehicle rows)', () => {
    expect(stopFeedbackMayRender([row('legacy', null)], [])).toBe(false);
    expect(
      stopFeedbackMayRender([row('legacy', null, { finishQueuedAt: 'now' })], [])
    ).toBe(true);
  });
});

describe('stopFeedbackDismissalKeys', () => {
  it('names every session of the stop, not the one the driver has open', () => {
    const sessions = [
      row('a', 'v1', { finishQueuedAt: 'now' }),
      row('b', 'v2', { finishQueuedAt: 'now' }),
      row('c', 'v3', { finishQueuedAt: 'now' }),
    ];
    expect(stopFeedbackDismissalKeys(sessions, MANIFEST).sort()).toEqual([
      'a',
      'b',
      'c',
    ]);
  });

  it('excludes a session for a vehicle outside the manifest', () => {
    const sessions = [row('a', 'v1'), row('stray', 'v99')];
    expect(stopFeedbackDismissalKeys(sessions, ['v1'])).toEqual(['a']);
  });
});

describe('stopFeedbackSubmissionKey', () => {
  it('is deterministic — the lowest key in scope, not iteration order', () => {
    const sessions = [row('zzz', 'v1'), row('aaa', 'v2'), row('mmm', 'v3')];
    expect(stopFeedbackSubmissionKey(sessions, MANIFEST)).toBe('aaa');
  });

  it('is null when nothing is in scope', () => {
    expect(stopFeedbackSubmissionKey([row('stray', 'v99')], MANIFEST)).toBeNull();
  });
});
