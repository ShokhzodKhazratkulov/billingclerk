/**
 * `invalid_state` by DIRECTION.
 *
 * Split out of `sync-contract.test.ts` when it crossed the 600-line ceiling —
 * a SPLIT, not a bump, and the seam is real: everything here is about one
 * refusal that the classifier used to treat as one thing and that is really two
 * opposite situations.
 */
import { describe, expect, it } from 'vitest';
import { ApiRequestError } from '@/lib/api-error';
import { classifySyncFailure, invalidStateDirection } from './sync-contract';

/**
 * `invalid_state` is not one thing, and treating it as one shipped a
 * ship-blocker: a stop signed from `PickupArrived` was refused for a
 * `validate-vin` that had never been offered, and went terminal at attempt ONE.
 */
describe('invalidStateDirection', () => {
  const at = (actualState: string, expectedState: string) => ({
    actualState,
    expectedState,
  });

  it('reads BEHIND when the load has not reached the requirement', () => {
    // The measured case: confirm-pickup-inspection needs VinVerified.
    expect(invalidStateDirection(at('PickupArrived', 'VinVerified'))).toBe('behind');
    expect(invalidStateDirection(at('Assigned', 'Acknowledged'))).toBe('behind');
  });

  it('reads AHEAD when the load has already passed it', () => {
    // The sibling-vehicle case the original exclusion was written for.
    expect(invalidStateDirection(at('InTransit', 'VinVerified'))).toBe('ahead');
    expect(invalidStateDirection(at('Completed', 'DeliveryInspected'))).toBe('ahead');
  });

  it('reads AHEAD when the load is exactly at the requirement', () => {
    // Equal is not behind: nothing is owed, so no retry can change the answer.
    expect(invalidStateDirection(at('VinVerified', 'VinVerified'))).toBe('ahead');
  });

  it('FAILS CLOSED on anything it cannot place', () => {
    // A refusal this build cannot compare must keep the old terminal answer
    // rather than be softened on a guess.
    expect(invalidStateDirection(null)).toBe('unknown');
    expect(invalidStateDirection('PickupArrived')).toBe('unknown');
    expect(invalidStateDirection({})).toBe('unknown');
    expect(invalidStateDirection(at('PickupArrived', 'NotAState'))).toBe('unknown');
    expect(invalidStateDirection({ actualState: 'PickupArrived' })).toBe('unknown');
  });

  it('treats Cancelled as OFF the chain, never as before everything', () => {
    expect(invalidStateDirection(at('Cancelled', 'VinVerified'))).toBe('unknown');
    expect(invalidStateDirection(at('PickupArrived', 'Cancelled'))).toBe('unknown');
  });
});

describe('classifySyncFailure — invalid_state by direction', () => {
  const now = new Date('2026-08-16T12:00:00.000Z');
  const refusal = (body: unknown) =>
    new ApiRequestError(409, 'Complete the VinVerified step before continuing.', body);

  it('keeps a from-BEHIND refusal revivable, with an armed retry', () => {
    const decision = classifySyncFailure(
      refusal({
        reason: 'invalid_state',
        actualState: 'PickupArrived',
        expectedState: 'VinVerified',
      }),
      1,
      now,
      0
    );
    expect(decision.status).toBe('needs_attention');
    // Armed, not unbounded: a future instant, so the command is not re-selected
    // in the same pass and the retry timer is what brings it back.
    expect(decision.nextAttemptAt).not.toBeNull();
    expect(new Date(decision.nextAttemptAt as string).getTime()).toBeGreaterThan(
      now.getTime()
    );
    expect(decision.stopRun).toBe(false);
  });

  it('keeps a from-AHEAD refusal TERMINAL, exactly as documented', () => {
    const decision = classifySyncFailure(
      refusal({
        reason: 'invalid_state',
        actualState: 'InTransit',
        expectedState: 'VinVerified',
      }),
      1,
      now,
      0
    );
    expect(decision.status).toBe('blocked');
    expect(decision.nextAttemptAt).toBeNull();
  });

  it('keeps an unplaceable invalid_state terminal', () => {
    expect(
      classifySyncFailure(refusal({ reason: 'invalid_state' }), 1, now, 0).status
    ).toBe('blocked');
  });

  it('still honours the refusal ceiling for the behind case', () => {
    // Revivable is not unbounded. Without this the softened branch is just
    // `blocked` with a battery cost.
    const decision = classifySyncFailure(
      refusal({
        reason: 'invalid_state',
        actualState: 'PickupArrived',
        expectedState: 'VinVerified',
      }),
      40,
      now,
      24
    );
    expect(decision.status).toBe('blocked');
  });

  it('leaves every other reason exactly as it was', () => {
    expect(
      classifySyncFailure(
        new ApiRequestError(409, 'x', { reason: 'idempotency_collision' }),
        1,
        now,
        0
      ).status
    ).toBe('blocked');
    expect(
      classifySyncFailure(
        new ApiRequestError(409, 'x', { reason: 'inspection_missing' }),
        1,
        now,
        0
      ).status
    ).toBe('needs_attention');
  });
});
