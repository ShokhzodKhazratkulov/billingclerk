import { describe, expect, it } from 'vitest';
import type { MobileLoad } from '@/domain/types';
import {
  instructionPreview,
  NEXT_STOP_COPY,
  nextStopAction,
  nextStopSyncLine,
  syncLineHeadline,
  retryFeedbackLine,
} from './today-next-stop-contract';

function load(state: string, overrides: Partial<MobileLoad> = {}): MobileLoad {
  return {
    id: 'load-1',
    workflow: { state, nextActionLabel: null },
    ...overrides,
  } as unknown as MobileLoad;
}

function counts(overrides: Partial<Parameters<typeof nextStopSyncLine>[0] & object> = {}) {
  return {
    pending: 0,
    blocked: 0,
    syncing: 0,
    needsAttention: 0,
    awaitingCloseout: 0,
    reason: null,
    reasonError: null,
    reasonDetail: null as unknown,
    reasonStatus: null as 'blocked' | 'needs_attention' | null,
    ...overrides,
  };
}

describe('the one thing the stop is asking for', () => {
  it('accepts an assignment without asking iOS for a coordinate', () => {
    expect(nextStopAction(load('Assigned'))).toEqual({
      kind: 'command',
      label: NEXT_STOP_COPY.accept,
      command: 'acknowledge',
      captureLocation: false,
    });
  });

  it('captures the coordinate on arrival, and only on arrival', () => {
    // Arrival is the moment a coordinate means something.
    expect(nextStopAction(load('Acknowledged'))).toEqual({
      kind: 'command',
      label: NEXT_STOP_COPY.arrivePickup,
      command: 'arrive-pickup',
      captureLocation: true,
    });
    expect(nextStopAction(load('InTransit'))).toEqual({
      kind: 'command',
      label: NEXT_STOP_COPY.arriveDelivery,
      command: 'arrive-delivery',
      captureLocation: true,
    });
  });

  it('opens the stop once the driver is standing in it', () => {
    for (const state of ['PickupArrived', 'VinVerified', 'DeliveryArrived']) {
      expect(nextStopAction(load(state))).toEqual({
        kind: 'open',
        label: NEXT_STOP_COPY.open,
      });
    }
  });

  it('keeps the server wording for a state only an older install can be in', () => {
    // `PickupInspected` is no longer minted. An install stranded there must
    // keep a way out, and this card must not name a state it cannot produce.
    const stranded = load('PickupInspected', {
      workflow: { state: 'PickupInspected', nextActionLabel: 'Start transit' },
    } as Partial<MobileLoad>);
    expect(nextStopAction(stranded)).toEqual({
      kind: 'command',
      label: 'Start transit',
      command: 'start-transit',
      captureLocation: false,
    });
  });

  it('offers the workspace rather than nothing on a finished load', () => {
    expect(nextStopAction(load('Completed')).kind).toBe('open');
  });
});

describe('the honest-state line', () => {
  it('reports a blocked command first, with its MAPPED headline — never the raw reason code', () => {
    // FIX (M-34): the old behaviour quoted `reason` verbatim, so the driver
    // read the literal token "inspection_missing". Severity order is
    // unchanged — never a max or a sum: a load that is both syncing and
    // refused must be reported as refused.
    expect(
      nextStopSyncLine(
        counts({
          pending: 4,
          syncing: 3,
          blocked: 1,
          reason: 'inspection_missing',
          reasonStatus: 'blocked',
        }),
        'iPhone'
      )
    ).toBe(`${NEXT_STOP_COPY.needsAttention} — A vehicle on this load still needs its inspection`);
  });

  it('maps a recognized refusal reason to its driver-facing headline, never the snake_case code', () => {
    expect(
      nextStopSyncLine(
        counts({
          pending: 1,
          needsAttention: 1,
          reason: 'insufficient_evidence',
          reasonStatus: 'needs_attention',
        }),
        'iPhone'
      )
    ).toBe('A vehicle on this load is missing a required photo');
  });

  it('falls back to the server’s own prose when this build has no copy for the reason', () => {
    expect(
      nextStopSyncLine(
        counts({
          pending: 1,
          needsAttention: 1,
          reason: 'a_future_server_reason_this_build_has_never_seen',
          reasonError: 'A newer rule blocked this load.',
          reasonStatus: 'needs_attention',
        }),
        'iPhone'
      )
    ).toBe('A newer rule blocked this load.');
  });

  it('never renders a raw snake_case token when there is no copy AND no server prose', () => {
    expect(
      nextStopSyncLine(
        counts({
          pending: 1,
          needsAttention: 1,
          reason: 'a_reason_nobody_gave_us_prose_for',
          reasonStatus: 'needs_attention',
        }),
        'iPhone'
      )
    ).toBe(NEXT_STOP_COPY.needsAttention);
  });

  it('quotes the refusal that belongs to the branch it is reporting', () => {
    // The pair from the review: one blocked `assignment_changed`, one retrying
    // `cod_unresolved`. This function branches on `blocked` first, so the
    // sentence it prints has to come from the blocked row (D-2026-0909-8).
    expect(
      nextStopSyncLine(
        counts({
          pending: 2,
          blocked: 1,
          needsAttention: 1,
          reason: 'assignment_changed',
          reasonError: 'This load\u2019s driver assignment changed. Refresh before continuing.',
          reasonStatus: 'blocked',
        }),
        'iPhone'
      )
    ).toBe(
      `${NEXT_STOP_COPY.needsAttention} \u2014 This load\u2019s driver assignment changed. Refresh before continuing.`
    );
  });

  it('refuses to print the retrying row\u2019s reason on the blocked branch', () => {
    // Exactly what the summary used to hand up for that pair: the COD reason,
    // with a blocked row present. Saying less is honest; saying the wrong
    // refusal is not.
    expect(
      nextStopSyncLine(
        counts({
          pending: 2,
          blocked: 1,
          needsAttention: 1,
          reason: 'cod_unresolved',
          reasonStatus: 'needs_attention',
        }),
        'iPhone'
      )
    ).toBe(NEXT_STOP_COPY.needsAttention);
  });

  it('prefers syncing over a plain backlog', () => {
    expect(nextStopSyncLine(counts({ pending: 2, syncing: 2 }), 'iPhone')).toBe(
      NEXT_STOP_COPY.syncing
    );
  });

  it('counts a plain backlog', () => {
    expect(nextStopSyncLine(counts({ pending: 4 }), 'iPhone')).toBe(
      NEXT_STOP_COPY.waiting(4)
    );
    expect(nextStopSyncLine(counts({ pending: 1 }), 'iPhone')).toBe(
      NEXT_STOP_COPY.waiting(1)
    );
  });

  it('names the action that releases a withheld confirm, not a backlog', () => {
    // Nine cars uploaded and signed on an unasserted stop: telling the driver
    // nine items are waiting to send is false — nothing is being sent.
    expect(
      nextStopSyncLine(counts({ pending: 0, awaitingCloseout: 9 }), 'iPhone')
    ).toBe(NEXT_STOP_COPY.finishStop('iPhone'));
  });

  it('says nothing at all when the load has no outstanding work', () => {
    // `offlineLoadSummaries` creates a summary only while a non-done command
    // exists, so there is no reachable state in which a load has a summary and
    // no counter. A "Saved on this iPhone" fallback would claim custody of
    // evidence that is not there.
    expect(nextStopSyncLine(undefined, 'iPhone')).toBeNull();
    expect(nextStopSyncLine(counts(), 'iPhone')).toBeNull();
  });
});

describe('the instruction preview', () => {
  it('shows at most two lines and offers a disclosure only when there is more', () => {
    const preview = instructionPreview('Gate 4\nAsk for Rita\nBack lot\nBring keys');
    expect(preview.lines).toEqual(['Gate 4', 'Ask for Rita']);
    expect(preview.hasMore).toBe(true);
  });

  it('offers no disclosure over nothing', () => {
    const preview = instructionPreview('Gate 4\nAsk for Rita');
    expect(preview.lines).toHaveLength(2);
    expect(preview.hasMore).toBe(false);
  });

  it('treats blank instructions as absent', () => {
    expect(instructionPreview('   \n  ')).toEqual({ lines: [], hasMore: false });
    expect(instructionPreview(null)).toEqual({ lines: [], hasMore: false });
  });
});

describe('what the card must never say', () => {
  it('offers no wording that implies a time this system does not compute', () => {
    // No appointment-window column, no ETA column, no routing service (C-31).
    const wording = Object.values(NEXT_STOP_COPY)
      .map((value) =>
        typeof value === 'function' ? (value as (arg: unknown) => string)(2) : value
      )
      .join(' ');
    expect(wording).not.toMatch(/ETA|arriv\w* by|window|\d:\d/i);
  });
});

/**
 * C-44. The card reads `invalid_state` through the SAME direction-aware
 * selector every other refusal surface does, so a driver whose own earlier
 * command has not sent yet is never told another device moved their load.
 */
describe('an invalid_state refusal on the Today card', () => {
  const invalidState = (actualState: string, expectedState: string) => ({
    reason: 'invalid_state',
    reasonError: `Complete the ${expectedState} step before continuing.`,
    reasonDetail: { actualState, expectedState },
    reasonStatus: 'needs_attention' as const,
  });

  it('says the load moved on only when it actually moved AHEAD', () => {
    expect(
      nextStopSyncLine(
        counts({
          needsAttention: 1,
          ...invalidState('DeliveryInspected', 'DeliveryArrived'),
        }),
        'iPhone'
      )
    ).toBe('This load already moved past this step');
  });

  it('names the real cause when the refusal came from BEHIND, and never a second device', () => {
    const line = nextStopSyncLine(
      counts({
        needsAttention: 1,
        ...invalidState('PickupArrived', 'DeliveryArrived'),
      }),
      'iPhone'
    );
    expect(line).toBe('This step is waiting on an earlier one to finish sending');
    expect(line).not.toMatch(/device/i);
    // And never the server's raw state prose, which is wire vocabulary.
    expect(line).not.toMatch(/DeliveryArrived/);
  });
});

/**
 * The retry control's own feedback. Before this the promise was dropped, so a
 * refusal that came straight back was byte-identical to a dead button.
 */
describe('what the retry control says about itself', () => {
  it('says nothing until the driver presses it', () => {
    expect(retryFeedbackLine({ phase: 'idle', headline: 'anything' })).toBeNull();
  });

  it('says it is working while the pass is in flight', () => {
    expect(retryFeedbackLine({ phase: 'pending', headline: null })).toBe(
      NEXT_STOP_COPY.retrying
    );
  });

  it('distinguishes a repeated refusal from a send that went through', () => {
    expect(
      retryFeedbackLine({
        phase: 'settled',
        headline: 'A vehicle on this load still needs its inspection',
      })
    ).toBe(
      'Still refused — A vehicle on this load still needs its inspection'
    );
    expect(retryFeedbackLine({ phase: 'settled', headline: null })).toBe(
      NEXT_STOP_COPY.retrySent
    );
  });

  it('quotes the same headline the honest-state line does', () => {
    const summary = counts({
      needsAttention: 1,
      reason: 'inspection_missing',
      reasonStatus: 'needs_attention',
    });
    expect(
      retryFeedbackLine({ phase: 'settled', headline: syncLineHeadline(summary) })
    ).toBe(`Still refused — ${nextStopSyncLine(summary, 'iPhone')}`);
  });
});
