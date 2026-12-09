import { describe, expect, it } from 'vitest';
import { nextEligiblePtiCommand, ptiFailureCode } from './pti-sync-contract';
import type { PtiCommand } from './pti-store';

const now = new Date('2026-08-05T12:00:00.000Z');

function command(overrides: Partial<PtiCommand>): PtiCommand {
  return {
    id: overrides.id ?? 'cmd-1',
    draftKey: 'PreTrip',
    kind: 'submit-inspection',
    entityId: null,
    requestId: 'req-1',
    status: 'queued',
    attempts: 0,
    nextAttemptAt: null,
    errorCode: null,
    error: null,
    blockedAuthenticationKey: null,
    blockedUserId: null,
    resultId: null,
    createdAt: '2026-08-05T11:00:00.000Z',
    updatedAt: '2026-08-05T11:00:00.000Z',
    completedAt: null,
    ...overrides,
  };
}

describe('nextEligiblePtiCommand', () => {
  it('returns null when there is nothing to do', () => {
    expect(nextEligiblePtiCommand([], now)).toBeNull();
  });

  it('THE ORDERING RULE: never runs a photo before the submission is done', () => {
    const submit = command({ id: 'submit', kind: 'submit-inspection', status: 'queued' });
    const photo = command({
      id: 'photo-1',
      kind: 'upload-photo',
      entityId: 'photo-1',
      status: 'queued',
    });
    expect(nextEligiblePtiCommand([submit, photo], now)).toBe(submit);
  });

  it('runs photos once the submission command is done', () => {
    const submit = command({ id: 'submit', kind: 'submit-inspection', status: 'done' });
    const photo = command({
      id: 'photo-1',
      kind: 'upload-photo',
      entityId: 'photo-1',
      status: 'queued',
    });
    expect(nextEligiblePtiCommand([submit, photo], now)).toBe(photo);
  });

  it('never runs a photo if the submission has not even been queued yet', () => {
    // Defensive: a photo command should not exist without a submit command,
    // but the ordering rule must hold even in that shape.
    const photo = command({
      id: 'photo-1',
      kind: 'upload-photo',
      entityId: 'photo-1',
      status: 'queued',
    });
    expect(nextEligiblePtiCommand([photo], now)).toBeNull();
  });

  it('skips a command whose retry is not due yet', () => {
    const submit = command({
      id: 'submit',
      kind: 'submit-inspection',
      status: 'retryable',
      nextAttemptAt: '2026-08-05T13:00:00.000Z',
    });
    expect(nextEligiblePtiCommand([submit], now)).toBeNull();
  });

  it('picks up a retryable command once its retry time arrives', () => {
    const submit = command({
      id: 'submit',
      kind: 'submit-inspection',
      status: 'retryable',
      nextAttemptAt: '2026-08-05T11:59:00.000Z',
    });
    expect(nextEligiblePtiCommand([submit], now)).toBe(submit);
  });

  it('ignores done, syncing, and blocked commands', () => {
    const submit = command({ id: 'submit', kind: 'submit-inspection', status: 'done' });
    const syncing = command({
      id: 'photo-syncing',
      kind: 'upload-photo',
      entityId: 'p1',
      status: 'syncing',
    });
    const blocked = command({
      id: 'photo-blocked',
      kind: 'upload-photo',
      entityId: 'p2',
      status: 'blocked',
    });
    expect(nextEligiblePtiCommand([submit, syncing, blocked], now)).toBeNull();
  });

  it('runs multiple due photo commands in creation order', () => {
    const submit = command({ id: 'submit', kind: 'submit-inspection', status: 'done' });
    const photoB = command({
      id: 'photo-b',
      kind: 'upload-photo',
      entityId: 'b',
      status: 'queued',
      createdAt: '2026-08-05T11:05:00.000Z',
    });
    const photoA = command({
      id: 'photo-a',
      kind: 'upload-photo',
      entityId: 'a',
      status: 'queued',
      createdAt: '2026-08-05T11:01:00.000Z',
    });
    expect(nextEligiblePtiCommand([submit, photoB, photoA], now)).toBe(photoA);
  });
});

/**
 * F3 — a refusal the driver can be told about by NAME.
 *
 * `classifySyncFailure` hands back `http_400` for every named 4xx and puts the
 * server's discriminant in `reason`. `invalid_prior_review` is the one that
 * matters here: it is non-retryable, it lands a SIGNED DVIR in `blocked` on the
 * first attempt, and the generic "reconnect and contact dispatch" would send
 * the driver looking for signal they already have.
 */
describe('ptiFailureCode', () => {
  it('keeps the server\'s own named reason over an opaque status code', () => {
    expect(ptiFailureCode('http_400', 'invalid_prior_review')).toBe(
      'invalid_prior_review'
    );
    expect(ptiFailureCode('http_422', 'invalid_state')).toBe('invalid_state');
  });

  it('keeps the status code when the server named nothing', () => {
    expect(ptiFailureCode('http_400', null)).toBe('http_400');
    expect(ptiFailureCode('http_500', null)).toBe('http_500');
  });

  it('never rewrites a code that is already a name — the 401 sweep matches one', () => {
    expect(ptiFailureCode('authentication_required', 'unauthorized')).toBe(
      'authentication_required'
    );
    expect(ptiFailureCode('client_error', 'client_error')).toBe('client_error');
    expect(ptiFailureCode('network_unreachable', 'whatever')).toBe(
      'network_unreachable'
    );
  });
});
