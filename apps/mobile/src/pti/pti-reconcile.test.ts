import { describe, expect, it } from 'vitest';
import {
  planPtiReconcile,
  resolveServerHasRowForShift,
  type PtiTodayTruth,
} from './pti-reconcile';
import type { PtiCommand, PtiDraft } from './pti-store';

/**
 * The DECISION half of the C-72 fix, tested with no store and no renderer.
 *
 * Every case here is a shape the owner's phone could actually be in on the
 * morning after a refused submit — the whole point of the reconcile is that
 * the device is stuck while the server is not, so each test states what the
 * server says and what the local queue believes.
 */

const TODAY: PtiTodayTruth = {
  shiftDate: '2026-09-08',
  preTripCompleted: false,
  postTripCompleted: false,
};

function draft(overrides: Partial<PtiDraft> = {}): PtiDraft {
  return {
    key: 'PreTrip',
    type: 'PreTrip',
    templateId: 'template-1',
    clientMutationId: 'mut-1',
    startedAt: '2026-09-08T11:00:00.000Z',
    completedAt: '2026-09-08T11:20:00.000Z',
    retiredAt: null,
    unfiledAt: null,
    truckId: 'truck-1',
    trailerId: null,
    tripId: null,
    equipmentLabel: 'Truck 12',
    shiftDate: '2026-09-08',
    timeZone: 'America/New_York',
    odometer: null,
    answers: {},
    priorReview: null,
    zoneTimings: [],
    photos: [],
    signatureUri: null,
    lat: null,
    lng: null,
    inspectionId: null,
    updatedAt: '2026-09-08T11:20:00.000Z',
    ...overrides,
  };
}

function command(overrides: Partial<PtiCommand> = {}): PtiCommand {
  return {
    id: 'cmd-submit',
    draftKey: 'PreTrip',
    kind: 'submit-inspection',
    entityId: null,
    requestId: 'mut-1',
    status: 'blocked',
    attempts: 1,
    nextAttemptAt: null,
    errorCode: 'http_409',
    error: 'This equipment is no longer assigned and active.',
    blockedAuthenticationKey: null,
    blockedUserId: null,
    resultId: null,
    createdAt: '2026-09-08T11:20:00.000Z',
    updatedAt: '2026-09-08T11:20:01.000Z',
    completedAt: null,
    ...overrides,
  };
}

describe('planPtiReconcile', () => {
  it('RE-ARMS a refused submit when the server has no row for the shift', () => {
    const plan = planPtiReconcile({
      drafts: [draft()],
      commands: [command()],
      today: TODAY,
    });
    expect(plan.rearm).toEqual(['cmd-submit']);
    expect(plan.retire).toEqual([]);
  });

  /**
   * A retired `client_error` command (C-74's "This phone could not send it")
   * is NOT a dead end requiring "Discard and start over" — `planPtiReconcile`
   * decides purely on `status` ('blocked'/'retryable') and never inspects
   * `errorCode`. So a submit the OLD build could never even build (the
   * multipart bug) rearms and gets a fresh try under the FIXED build the
   * moment `/pti/today` shows the server still has no row for the shift.
   */
  it('RE-ARMS a submit retired as client_error, same as any other blocked reason', () => {
    const plan = planPtiReconcile({
      drafts: [draft()],
      commands: [
        command({
          errorCode: 'client_error',
          error: 'Unsupported FormDataPart implementation',
        }),
      ],
      today: TODAY,
    });
    expect(plan.rearm).toEqual(['cmd-submit']);
    expect(plan.retire).toEqual([]);
  });

  it('re-arms a draft from YESTERDAY — still inside the accepted window', () => {
    const plan = planPtiReconcile({
      drafts: [draft({ shiftDate: '2026-09-07' })],
      commands: [command()],
      today: TODAY,
    });
    expect(plan.rearm).toEqual(['cmd-submit']);
  });

  it('RETIRES AND CANCELS a draft whose shift day has left the accepted window', () => {
    const plan = planPtiReconcile({
      drafts: [draft({ shiftDate: '2026-09-06' })],
      commands: [command()],
      today: TODAY,
    });
    expect(plan.rearm).toEqual([]);
    expect(plan.retire).toEqual([
      { draftKey: 'PreTrip', reason: 'shift-window-closed', cancelCommands: true },
    ]);
  });

  it('RETIRES AND CANCELS when the server already holds this type for this shift', () => {
    const plan = planPtiReconcile({
      drafts: [draft()],
      commands: [command()],
      today: { ...TODAY, preTripCompleted: true },
    });
    expect(plan.retire).toEqual([
      { draftKey: 'PreTrip', reason: 'server-already-has-row', cancelCommands: true },
    ]);
    expect(plan.rearm).toEqual([]);
  });

  it("does NOT read today's completion flag as an answer about yesterday's shift", () => {
    const plan = planPtiReconcile({
      drafts: [draft({ shiftDate: '2026-09-07' })],
      commands: [command()],
      today: { ...TODAY, preTripCompleted: true },
    });
    // Yesterday's draft is still submittable: the flag that flipped is about
    // today. Re-arm, do not retire.
    expect(plan.rearm).toEqual(['cmd-submit']);
    expect(plan.retire).toEqual([]);
  });

  it('retires an acknowledged submit WITHOUT cancelling its photo commands', () => {
    const plan = planPtiReconcile({
      drafts: [draft({ inspectionId: 'insp-1' })],
      commands: [
        command({ status: 'done', completedAt: '2026-09-08T11:21:00.000Z' }),
        command({ id: 'cmd-photo', kind: 'upload-photo', entityId: 'p1', status: 'queued' }),
      ],
      today: TODAY,
    });
    expect(plan.retire).toEqual([
      { draftKey: 'PreTrip', reason: 'submit-acknowledged', cancelCommands: false },
    ]);
  });

  it('NEVER touches a draft the driver has not signed yet', () => {
    const plan = planPtiReconcile({
      drafts: [draft({ completedAt: null, shiftDate: '2026-08-01' })],
      commands: [],
      today: TODAY,
    });
    expect(plan).toEqual({ retire: [], rearm: [] });
  });

  it('skips a draft that is already retired, and a submit that is mid-flight', () => {
    const plan = planPtiReconcile({
      drafts: [
        draft({ retiredAt: '2026-09-08T12:00:00.000Z' }),
        draft({ key: 'PostTrip', type: 'PostTrip' }),
      ],
      commands: [
        command(),
        command({ id: 'cmd-post', draftKey: 'PostTrip', status: 'syncing' }),
      ],
      today: TODAY,
    });
    expect(plan).toEqual({ retire: [], rearm: [] });
  });

  it('falls back to the draft timestamps when shiftDate was never recorded', () => {
    const plan = planPtiReconcile({
      drafts: [draft({ shiftDate: null, completedAt: '2026-08-30T11:20:00.000Z' })],
      commands: [command()],
      today: TODAY,
    });
    expect(plan.retire[0]?.reason).toBe('shift-window-closed');
  });
});

/**
 * F3 of the adversarial review. The success screen asks this before it deletes
 * a driver's only local copy of a signed inspection, and the answer it used to
 * pass came from the CACHED `today` — which, in the lost-acknowledgement case
 * this recovers from, was very likely fetched before the server filed the row.
 */
describe('resolveServerHasRowForShift', () => {
  it('says NO ROW only for a fresh, successful, explicit "not completed"', () => {
    expect(
      resolveServerHasRowForShift({ status: 'success', fromCache: false, completed: false })
    ).toBe(false);
  });

  it('fails CLOSED on a cached answer, an error, a pending refetch, or no answer', () => {
    expect(
      resolveServerHasRowForShift({ status: 'success', fromCache: true, completed: false })
    ).toBe(true);
    expect(
      resolveServerHasRowForShift({ status: 'error', fromCache: false, completed: false })
    ).toBe(true);
    expect(
      resolveServerHasRowForShift({ status: 'pending', fromCache: false, completed: false })
    ).toBe(true);
    expect(
      resolveServerHasRowForShift({ status: 'success', fromCache: null, completed: false })
    ).toBe(true);
    expect(
      resolveServerHasRowForShift({ status: 'success', fromCache: false, completed: null })
    ).toBe(true);
    expect(resolveServerHasRowForShift(null)).toBe(true);
  });

  it('reports a row when the server says completed', () => {
    expect(
      resolveServerHasRowForShift({ status: 'success', fromCache: false, completed: true })
    ).toBe(true);
  });
});
