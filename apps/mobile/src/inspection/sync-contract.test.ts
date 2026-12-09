import { describe, expect, it } from 'vitest';
import { ApiRequestError } from '@/lib/api-error';
import {
  classifySyncFailure,
  dependencyReady,
  nextEligibleCommand,
  retryDelayMs,
} from './sync-contract';
import type {
  DurableInspectionSession,
  OfflineCommand,
  OfflineCommandKind,
  OfflineCommandStatus,
  QueuedDamage,
  QueuedEvidence,
} from './repository';

function evidence(overrides: Partial<QueuedEvidence> = {}): QueuedEvidence {
  return {
    id: 'upload-evidence-item',
    angle: 'left',
    localUri: 'file:///evidence.jpg',
    status: 'queued',
    attempts: 0,
    remoteId: null,
    error: null,
    digest: null,
    bytes: 1024,
    conditionMarkId: null,
    ...overrides,
  };
}

function damage(overrides: Partial<QueuedDamage> = {}): QueuedDamage {
  return {
    id: 'upload-damage-item',
    code: 'S',
    area: null,
    note: null,
    view: null,
    x: null,
    y: null,
    anchorEvidenceId: null,
    removedAt: null,
    status: 'queued',
    attempts: 0,
    remoteId: null,
    error: null,
    ...overrides,
  };
}

// The session carries a row for each entityId `command()` mints. A fixture with
// empty arrays type-checks and passes, and never executes the dependency gate
// once — the same shape as a green matrix over a single-vehicle fixture.
function session(
  token: string | null,
  rows: { evidence?: QueuedEvidence[]; damages?: QueuedDamage[] } = {}
): DurableInspectionSession {
  return {
    key: 'load-1:vehicle-1:Pickup',
    loadId: 'load-1',
    vehicleId: 'vehicle-1',
    phase: 'Pickup',
    tripScope: null,
    token,
    inspectionId: token ? 'inspection-1' : null,
    signerName: 'Jane',
    odometer: 1,
    conditions: [],
    comments: null,
    signatures: {},
    signatureLocation: null,
    evidence: rows.evidence ?? [evidence()],
    damages: rows.damages ?? [damage()],
    damageCount: (rows.damages ?? [damage()]).filter((item) => !item.removedAt).length,
    finishQueuedAt: null,
    signedAt: null,
    workflowConfirmedAt: null,
    completedAt: null,
    // The closeout gate. Every case in THIS file tests behaviour after the stop
    // is asserted, which is what these fixtures always meant; the gate itself is
    // exercised against the real store in `closeout-gate.test.ts`.
    stopAssertedAt: new Date().toISOString(),
    // Stated, so this fixture exercises the ORDINARY signable path. The
    // send-time condition check lives in transport, not in this selector.
    conditionNoDamageAt: new Date().toISOString(),
    feedback: {
      answer: null,
      notes: null,
      dismissedAt: null,
      submittedAt: null,
    },
    updatedAt: '2026-07-27T12:00:00.000Z',
  };
}

function command(
  kind: OfflineCommandKind,
  status: OfflineCommandStatus = 'queued',
  entityId?: string
): OfflineCommand {
  return {
    id: kind,
    sessionKey: 'load-1:vehicle-1:Pickup',
    kind,
    entityId:
      entityId ??
      (kind === 'delete-damage'
        ? 'upload-damage-item'
        : kind.startsWith('upload')
          ? `${kind}-item`
          : null),
    requestId: `request-${kind}`,
    status,
    attempts: 0,
    nextAttemptAt: null,
    errorCode: null,
    error: null,
    blockedAuthenticationKey: null,
    blockedUserId: null,
    reason: null,
    detail: null,
    refusalAttempts: 0,
    refusalResumedAt: null,
    supersededAt: null,
    signerName: null,
    resultId: null,
    createdAt: '2026-07-27T12:00:00.000Z',
    updatedAt: '2026-07-27T12:00:00.000Z',
    completedAt: status === 'done' ? '2026-07-27T12:00:00.000Z' : null,
  };
}

describe('offline sync failure contract', () => {
  const now = new Date('2026-07-27T12:00:00.000Z');

  it('blocks authentication and permission failures instead of retrying forever', () => {
    expect(classifySyncFailure(new ApiRequestError(401, 'Expired'), 1, now)).toEqual({
      status: 'blocked',
      errorCode: 'authentication_required',
      nextAttemptAt: null,
      stopRun: true,
      reason: null,
      detail: null,
    });
    expect(classifySyncFailure(new ApiRequestError(403, 'Forbidden'), 1, now)).toEqual({
      status: 'blocked',
      errorCode: 'permission_denied',
      nextAttemptAt: null,
      stopRun: false,
      reason: null,
      detail: null,
    });
  });

  it('backs off transient failures with a five-minute ceiling', () => {
    expect(retryDelayMs(1)).toBe(1_000);
    expect(retryDelayMs(20)).toBe(300_000);
    expect(
      classifySyncFailure(new ApiRequestError(503, 'Unavailable'), 3, now)
    ).toMatchObject({
      status: 'retryable',
      errorCode: 'http_503',
      nextAttemptAt: '2026-07-27T12:00:04.000Z',
    });
  });

  it('treats semantic 4xx responses as visible blocked conflicts', () => {
    expect(classifySyncFailure(new ApiRequestError(409, 'State conflict'), 1, now)).toEqual({
      status: 'blocked',
      errorCode: 'http_409',
      nextAttemptAt: null,
      stopRun: false,
      reason: null,
      detail: null,
    });
  });

  it('promotes a clearing workflow refusal to needs_attention with a future retry', () => {
    const body = {
      error: 'Complete the vehicle inspection before continuing.',
      reason: 'inspection_missing',
    };
    expect(
      classifySyncFailure(
        new ApiRequestError(409, body.error, body),
        1,
        now
      )
    ).toEqual({
      status: 'needs_attention',
      errorCode: 'http_409',
      nextAttemptAt: '2026-07-27T12:00:01.000Z',
      stopRun: false,
      reason: 'inspection_missing',
      detail: body,
    });
  });

  it('carries missingAngles through as the refusal detail', () => {
    const body = {
      error: 'Pickup inspection is missing required evidence.',
      reason: 'insufficient_evidence',
      missingAngles: ['front', 'rear'],
    };
    const decision = classifySyncFailure(
      new ApiRequestError(422, body.error, body),
      1,
      now
    );
    expect(decision.status).toBe('needs_attention');
    expect(decision.errorCode).toBe('http_422');
    expect(decision.detail).toEqual(body);
  });

  it('leaves an unrecognised refusal terminal — reason-gated, never status-gated', () => {
    // The regression guard for the whole design. Promote by STATUS and every one
    // of these goes onto an unending five-minute curve: a requestId collision
    // that repeats forever, a VIN that will never match, and a photo file that
    // is gone from this device.
    const terminal = [
      new ApiRequestError(409, 'State conflict'),
      new ApiRequestError(409, 'Replay', {
        error: 'Replay',
        reason: 'idempotency_collision',
      }),
      new ApiRequestError(409, 'Changed', {
        error: 'Changed',
        reason: 'assignment_changed',
      }),
      new ApiRequestError(409, 'Refresh', {
        error: 'Refresh',
        reason: 'load_status_conflict',
      }),
      new ApiRequestError(409, 'Step', { error: 'Step', reason: 'invalid_state' }),
      new ApiRequestError(422, 'The queued photo file is missing from this device.'),
      new ApiRequestError(422, 'Mismatch', {
        error: 'Mismatch',
        reason: 'vin_mismatch',
      }),
    ];
    for (const error of terminal) {
      const decision = classifySyncFailure(error, 1, now);
      expect(decision.status).toBe('blocked');
      expect(decision.nextAttemptAt).toBeNull();
    }
  });

  it('gives up on a refusal that never clears', () => {
    const body = {
      error: 'Complete the vehicle inspection before continuing.',
      reason: 'inspection_missing',
    };
    const error = new ApiRequestError(409, body.error, body);
    expect(classifySyncFailure(error, 1, now, 23).status).toBe('needs_attention');
    expect(classifySyncFailure(error, 1, now, 24).status).toBe('blocked');
    expect(classifySyncFailure(error, 1, now, 24).nextAttemptAt).toBeNull();
  });

  it('spends the refusal budget on refusals only, never on bad signal', () => {
    // The ceiling meters CONSECUTIVE REFUSALS, not lifetime attempts. Metering
    // `attempts` means a week of radio flaps, a server incident, or a Sync tap
    // on an unrelated load can hand a driver a refusal that is already terminal
    // the first time the server ever says no — which is the pre-A5 bug wearing a
    // slower disguise, on exactly the dispatch-timescale waits this exists for.
    const body = {
      error: 'Every vehicle on this load has been waived.',
      reason: 'all_vehicles_waived',
    };
    const error = new ApiRequestError(409, body.error, body);

    // 400 lifetime attempts, first actual refusal.
    const decision = classifySyncFailure(error, 400, now, 0);
    expect(decision.status).toBe('needs_attention');
    expect(decision.nextAttemptAt).not.toBeNull();

    // And the backoff curve still reads `attempts`, so a long-lived command
    // keeps its five-minute ceiling rather than restarting at one second.
    expect(decision.nextAttemptAt).toBe(
      new Date(now.getTime() + retryDelayMs(400)).toISOString()
    );
  });

  it('reads the /api/inspect vocabulary too, without forking a third name', () => {
    // The damage route says `code`, the mobile-v1 routes say `reason`. One
    // reader covers both. `damage_not_found` is not a clearing reason, so this
    // asserts the READ, not a promotion.
    expect(
      classifySyncFailure(
        new ApiRequestError(404, 'Gone', { code: 'damage_not_found' }),
        1,
        now
      ).reason
    ).toBe('damage_not_found');
  });

  it('lets a due needs_attention command back into the eligible set', () => {
    // Everything ahead of confirm-workflow is done, which is the only state a
    // refused confirm can be in — it is the last command in the chain.
    const drained = [
      command('mint-token', 'done'),
      command('upload-evidence', 'done'),
      command('upload-damage', 'done'),
      command('save-fields', 'done'),
      command('sign-inspection', 'done'),
    ];
    const due = {
      ...command('confirm-workflow', 'needs_attention'),
      nextAttemptAt: '2026-07-27T11:59:00.000Z',
    };
    expect(
      nextEligibleCommand(session('token-1'), [...drained, due], now)?.kind
    ).toBe('confirm-workflow');

    // Pins isDue: the backoff is real, not decorative.
    const notYetDue = { ...due, nextAttemptAt: '2026-07-27T12:30:00.000Z' };
    expect(
      nextEligibleCommand(session('token-1'), [...drained, notYetDue], now)
    ).toBeNull();
  });

  it('stops the current run after a transport failure', () => {
    expect(classifySyncFailure(new TypeError('Network request failed'), 2, now)).toEqual({
      status: 'retryable',
      errorCode: 'network_unreachable',
      nextAttemptAt: '2026-07-27T12:00:02.000Z',
      stopRun: true,
      reason: null,
      detail: null,
    });
  });

  it('lands the CONDITION CHIPS before the signature, which is what the server belt reads', () => {
    // §18 item 10 depends on this ordering and nothing else states it. The
    // Dark / Rain / Snow / Dirty chips travel on `save-fields`; the no-damage
    // attestation travels on `sign-inspection`; and `signPickup`/`signDelivery`
    // decide whether to record the attestation by reading the CONDITIONS COLUMN
    // the earlier command wrote. Let the sign overtake the save and the belt
    // reads a row that has not been told about the snow yet — and records the
    // clean claim on it.
    //
    // MEASURED, not assumed: `commandPriority` is NOT what enforces this.
    // Swapping `save-fields: 4` / `sign-inspection: 5` leaves this whole suite
    // green, because the sort only orders `active` and the tail of
    // `nextEligibleCommand` re-selects by kind anyway. The mechanism is the
    // explicit `save → saveDone → sign` sequence, where `saveDone` is `.every`
    // over ALL save commands and a false answer returns null rather than
    // falling through. That is why this test drives the BARRIER — an in-flight
    // save with a future `nextAttemptAt`, which is invisible to a priority sort
    // — instead of merely asserting which of two queued commands comes first.
    const commands = [command('sign-inspection'), command('save-fields')];
    expect(nextEligibleCommand(session('token'), commands, now)?.kind).toBe(
      'save-fields'
    );
    // The save is now IN FLIGHT rather than done — nothing may pass it.
    commands[1] = command('save-fields', 'retryable');
    commands[1].nextAttemptAt = new Date(now.getTime() + 60_000).toISOString();
    expect(nextEligibleCommand(session('token'), commands, now)).toBeNull();
    commands[1] = command('save-fields', 'done');
    expect(nextEligibleCommand(session('token'), commands, now)?.kind).toBe(
      'sign-inspection'
    );
  });

  it('requires token, independent uploads, fields, signature, then workflow', () => {
    const commands = [
      command('upload-evidence'),
      command('mint-token'),
      command('save-fields'),
      command('sign-inspection'),
      command('confirm-workflow'),
    ];
    expect(nextEligibleCommand(session(null), commands, now)?.kind).toBe(
      'mint-token'
    );
    commands[1] = command('mint-token', 'done');
    expect(nextEligibleCommand(session('token'), commands, now)?.kind).toBe(
      'upload-evidence'
    );
    commands[0] = command('upload-evidence', 'done');
    expect(nextEligibleCommand(session('token'), commands, now)?.kind).toBe(
      'save-fields'
    );
    commands[2] = command('save-fields', 'done');
    expect(nextEligibleCommand(session('token'), commands, now)?.kind).toBe(
      'sign-inspection'
    );
    commands[3] = command('sign-inspection', 'done');
    expect(nextEligibleCommand(session('token'), commands, now)?.kind).toBe(
      'confirm-workflow'
    );
  });

  it('continues with another evidence item while one retry is backing off', () => {
    const future = {
      ...command('upload-evidence', 'retryable'),
      id: 'photo-a',
      nextAttemptAt: '2026-07-27T12:05:00.000Z',
    };
    const ready = {
      ...command('upload-evidence'),
      id: 'photo-b',
      entityId: 'photo-b',
    };
    const withBothPhotos = session('token', {
      evidence: [evidence(), evidence({ id: 'photo-b' })],
    });
    expect(nextEligibleCommand(withBothPhotos, [future, ready], now)?.id).toBe('photo-b');
  });

  it('never lets feedback work block workflow confirmation after signing', () => {
    const commands = [
      command('sign-inspection', 'done'),
      command('submit-feedback'),
      command('confirm-workflow'),
    ];
    expect(nextEligibleCommand(session('token'), commands, now)?.kind).toBe(
      'confirm-workflow'
    );

    commands[1] = {
      ...command('submit-feedback', 'retryable'),
      nextAttemptAt: '2026-07-27T11:55:00.000Z',
    };
    expect(nextEligibleCommand(session('token'), commands, now)?.kind).toBe(
      'confirm-workflow'
    );

    commands[1] = command('submit-feedback', 'blocked');
    expect(nextEligibleCommand(session('token'), commands, now)?.kind).toBe(
      'confirm-workflow'
    );

    commands[1] = command('submit-feedback');
    commands[2] = command('confirm-workflow', 'done');
    expect(nextEligibleCommand(session('token'), commands, now)?.kind).toBe(
      'submit-feedback'
    );
  });
});

// ── Condition capture (§7) — per-entity dependency ordering ────────────────

describe('dependencyReady — a link waits for the id it needs', () => {
  const now = new Date('2026-07-27T12:00:00.000Z');

  it('lets an anchorless mark and a required-angle photo through', () => {
    const s = session('token');
    expect(dependencyReady(s, command('upload-damage'))).toBe(true);
    expect(dependencyReady(s, command('upload-evidence'))).toBe(true);
  });

  it('holds a mark until its context photo has a server id', () => {
    const waiting = session('token', {
      evidence: [evidence({ id: 'anchor' })],
      damages: [damage({ anchorEvidenceId: 'anchor' })],
    });
    expect(dependencyReady(waiting, command('upload-damage'))).toBe(false);

    const released = session('token', {
      evidence: [evidence({ id: 'anchor', status: 'done', remoteId: 'photo_server_1' })],
      damages: [damage({ anchorEvidenceId: 'anchor' })],
    });
    expect(dependencyReady(released, command('upload-damage'))).toBe(true);
  });

  it('holds a close-up until its mark has a server id', () => {
    const waiting = session('token', {
      evidence: [evidence({ id: 'closeup', angle: null, conditionMarkId: 'mark' })],
      damages: [damage({ id: 'mark' })],
    });
    expect(dependencyReady(waiting, command('upload-evidence', 'queued', 'closeup'))).toBe(
      false
    );

    const released = session('token', {
      evidence: [evidence({ id: 'closeup', angle: null, conditionMarkId: 'mark' })],
      damages: [damage({ id: 'mark', status: 'done', remoteId: 'damage_server_1' })],
    });
    expect(dependencyReady(released, command('upload-evidence', 'queued', 'closeup'))).toBe(
      true
    );
  });

  it('holds a delete until the mark it targets has a server id', () => {
    const waiting = session('token', {
      damages: [damage({ removedAt: '2026-07-27T12:00:00.000Z' })],
    });
    expect(dependencyReady(waiting, command('delete-damage'))).toBe(false);

    const released = session('token', {
      damages: [
        damage({ removedAt: '2026-07-27T12:00:00.000Z', remoteId: 'damage_server_1' }),
      ],
    });
    expect(dependencyReady(released, command('delete-damage'))).toBe(true);
  });

  it('fails CLOSED when the row is gone', () => {
    // "Row absent" and "row present with no link" are different facts. Treating
    // an orphan as ready sends a command whose payload cannot be built, which
    // lands as a 422 — terminal for the life of the install. Orphans are pruned
    // instead, so a false here is always transient.
    const empty = session('token', { evidence: [], damages: [] });
    expect(dependencyReady(empty, command('upload-damage'))).toBe(false);
    expect(dependencyReady(empty, command('upload-evidence'))).toBe(false);
    expect(dependencyReady(empty, command('delete-damage'))).toBe(false);
  });

  it('skips the ineligible command and keeps scanning', () => {
    // Skip, do not stall. A global bail here would deadlock every other mark
    // plus the save/sign/confirm tail behind one waiting link.
    const s = session('token', {
      evidence: [evidence({ id: 'anchor' }), evidence({ id: 'plain' })],
      damages: [damage({ anchorEvidenceId: 'anchor' })],
    });
    const commands = [
      command('upload-damage'),
      command('upload-evidence', 'queued', 'plain'),
    ];
    expect(nextEligibleCommand(s, commands, now)?.entityId).toBe('plain');
  });

  it('never lets a stuck delete bar the signature', () => {
    // delete-damage is absent from the uploadsDone barrier on purpose: that
    // barrier is `.every` over ALL commands, so a delete that can never reach
    // `done` would make save-fields, sign-inspection and confirm-workflow
    // permanently unreachable and the vehicle unsignable. Removing a mark must
    // never cost the driver the signature.
    const s = session('token', {
      evidence: [evidence({ status: 'done', remoteId: 'photo_server_1' })],
      damages: [damage({ status: 'done', remoteId: 'damage_server_1' })],
    });
    const commands = [
      command('upload-evidence', 'done'),
      command('upload-damage', 'done'),
      command('delete-damage', 'blocked'),
      command('save-fields'),
    ];
    expect(nextEligibleCommand(s, commands, now)?.kind).toBe('save-fields');
  });

  it('still bars the signature while a real upload is pending', () => {
    const s = session('token');
    const commands = [
      command('upload-evidence', 'done'),
      command('upload-damage', 'blocked'),
      command('save-fields'),
    ];
    expect(nextEligibleCommand(s, commands, now)).toBeNull();
  });
});
