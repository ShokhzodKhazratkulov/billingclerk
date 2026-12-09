import { describe, expect, it } from 'vitest';
import {
  DRIVER_WORKFLOW_COMMANDS,
  DRIVER_WORKFLOW_STATES,
  WORKFLOW_TRANSITIONS,
  type DriverWorkflowState,
} from '@billingclerk/shared/mobile/workflow-contract';
import { ApiRequestError } from '@/lib/api-error';
import { stopActionForState } from '@/domain/stop';
import {
  actualStateFromDetail,
  classifyDriverFailure,
  locallyReportedVehicles,
  effectiveStopAction,
  effectiveWorkflowState,
  workflowRefusalOutcome,
} from './driver-outbox-contract';
import {
  ALL_STATUSES,
  ATTENTION_STATUSES,
  contentIntent,
  workflowIntent,
} from './driver-outbox-fixtures';

describe('effectiveStopAction — the full (state × command × status) matrix', () => {
  // 10 states × 8 commands × 6 statuses = 480 cells, every one asserted against
  // a rule derived from the shared transition map rather than from this module.
  const cells = DRIVER_WORKFLOW_STATES.flatMap((state) =>
    DRIVER_WORKFLOW_COMMANDS.flatMap((command) =>
      ALL_STATUSES.map((status) => ({ state, command, status }))
    )
  );

  it('covers every cell', () => {
    expect(cells).toHaveLength(480);
  });

  it.each(cells)(
    'state=$state command=$command status=$status',
    ({ state, command, status }) => {
      const intent = workflowIntent(command, { status });
      const action = effectiveStopAction(state as DriverWorkflowState, [intent]);
      const server = stopActionForState(state as DriverWorkflowState);

      if (ATTENTION_STATUSES.includes(status)) {
        // A refusal ALWAYS wins, in every state. Never a silent regression to
        // the button that produced it.
        expect(action).toEqual({
          kind: 'attention',
          command,
          reason: null,
          error: null,
          detail: null,
          retryable: status === 'needs_attention',
        });
        return;
      }
      if (status === 'done') {
        expect(action).toEqual(server);
        return;
      }
      // Advancing: the display moves exactly one transition, and only when this
      // command is the one that departs from where the server says we are.
      const departs = WORKFLOW_TRANSITIONS[command].from === state;
      expect(action).toEqual(
        departs ? stopActionForState(WORKFLOW_TRANSITIONS[command].to) : server
      );
    }
  );

  it('a superseded intent has no effect in any status', () => {
    for (const status of ALL_STATUSES) {
      const intent = workflowIntent('arrive-pickup', {
        status,
        supersededAt: '2026-08-16T10:05:00.000Z',
      });
      expect(effectiveStopAction('Acknowledged', [intent])).toEqual(
        stopActionForState('Acknowledged')
      );
    }
  });

  it('no intents at all is exactly the server answer, for every state', () => {
    for (const state of DRIVER_WORKFLOW_STATES) {
      expect(effectiveStopAction(state, [])).toEqual(stopActionForState(state));
    }
  });
});

describe('optimistic progression — item 15', () => {
  it('a queued arrive-pickup opens the workspace before the server has heard it', () => {
    const action = effectiveStopAction('Acknowledged', [
      workflowIntent('arrive-pickup'),
    ]);
    expect(action).toEqual({ kind: 'work' });
  });

  it('acknowledge and arrive queued together advance two steps in one walk', () => {
    const state = effectiveWorkflowState('Assigned', [
      workflowIntent('acknowledge'),
      workflowIntent('arrive-pickup'),
    ]);
    expect(state).toBe('PickupArrived');
    expect(effectiveStopAction('Assigned', [
      workflowIntent('acknowledge'),
      workflowIntent('arrive-pickup'),
    ])).toEqual({ kind: 'work' });
  });

  it('the walk is order-independent — the queue is a set, not a list', () => {
    const forwards = effectiveWorkflowState('Assigned', [
      workflowIntent('acknowledge'),
      workflowIntent('arrive-pickup'),
      workflowIntent('validate-vin'),
    ]);
    const backwards = effectiveWorkflowState('Assigned', [
      workflowIntent('validate-vin'),
      workflowIntent('arrive-pickup'),
      workflowIntent('acknowledge'),
    ]);
    expect(forwards).toBe('VinVerified');
    expect(backwards).toBe('VinVerified');
  });

  it('a queued arrive-delivery reaches the delivery workspace from InTransit', () => {
    expect(
      effectiveStopAction('InTransit', [workflowIntent('arrive-delivery')])
    ).toEqual({ kind: 'work' });
  });

  it('an out-of-chain queued intent never advances the display', () => {
    expect(effectiveWorkflowState('Assigned', [workflowIntent('complete')])).toBe(
      'Assigned'
    );
  });

  it('needs_attention does NOT advance the state it was refused from', () => {
    expect(
      effectiveWorkflowState('Acknowledged', [
        workflowIntent('arrive-pickup', { status: 'needs_attention' }),
      ])
    ).toBe('Acknowledged');
  });
});

describe('a queued arrive that the server then refuses', () => {
  const refused = workflowIntent('arrive-pickup', {
    status: 'needs_attention',
    reason: 'invalid_state',
    error: 'Complete the Acknowledged step before continuing.',
    detail: { actualState: 'Assigned', expectedState: 'Acknowledged' },
  });

  it('shows the attention state with the server words and an armed retry', () => {
    expect(effectiveStopAction('Assigned', [refused])).toEqual({
      kind: 'attention',
      command: 'arrive-pickup',
      reason: 'invalid_state',
      error: 'Complete the Acknowledged step before continuing.',
      detail: { actualState: 'Assigned', expectedState: 'Acknowledged' },
      retryable: true,
    });
  });

  it('does NOT silently regress to the button that produced it', () => {
    const action = effectiveStopAction('Acknowledged', [refused]);
    expect(action.kind).not.toBe('arrive');
    expect(action.kind).toBe('attention');
  });

  it('a blocked intent reports retryable:false so no Try again is offered', () => {
    const blocked = workflowIntent('validate-vin', {
      status: 'blocked',
      reason: 'vin_mismatch',
    });
    expect(effectiveStopAction('PickupArrived', [blocked])).toMatchObject({
      kind: 'attention',
      retryable: false,
    });
  });

  it('the EARLIEST refusal on the chain is the one shown', () => {
    const action = effectiveStopAction('Acknowledged', [
      workflowIntent('validate-vin', { status: 'needs_attention' }),
      workflowIntent('arrive-pickup', { status: 'needs_attention' }),
    ]);
    expect(action).toMatchObject({ command: 'arrive-pickup' });
  });

  it('a refusal wins over a sibling that is still advancing', () => {
    const action = effectiveStopAction('Acknowledged', [
      workflowIntent('arrive-pickup', { status: 'needs_attention' }),
      workflowIntent('validate-vin', { status: 'queued' }),
    ]);
    expect(action).toMatchObject({ kind: 'attention', command: 'arrive-pickup' });
  });
});

describe('workflowRefusalOutcome — the lost-response case', () => {
  it('absorbs a refusal whose actual state IS the target', () => {
    expect(
      workflowRefusalOutcome({
        command: 'arrive-pickup',
        actualState: 'PickupArrived',
        intendedVehicleId: null,
        observedVehicleId: null,
      })
    ).toBe('already-satisfied');
  });

  it('absorbs a refusal whose actual state is PAST the target', () => {
    expect(
      workflowRefusalOutcome({
        command: 'arrive-pickup',
        actualState: 'InTransit',
        intendedVehicleId: null,
        observedVehicleId: null,
      })
    ).toBe('already-satisfied');
  });

  it('refuses to absorb when the load is BEHIND the target', () => {
    expect(
      workflowRefusalOutcome({
        command: 'arrive-pickup',
        actualState: 'Assigned',
        intendedVehicleId: null,
        observedVehicleId: null,
      })
    ).toBe('attention');
  });

  it('never absorbs into Cancelled, which is off the chain', () => {
    for (const command of DRIVER_WORKFLOW_COMMANDS) {
      expect(
        workflowRefusalOutcome({
          command,
          actualState: 'Cancelled',
          intendedVehicleId: null,
          observedVehicleId: null,
        })
      ).toBe('attention');
    }
  });

  it('absorbs every load-level command at or past its own target', () => {
    for (const command of DRIVER_WORKFLOW_COMMANDS) {
      if (command === 'validate-vin') continue;
      expect(
        workflowRefusalOutcome({
          command,
          actualState: WORKFLOW_TRANSITIONS[command].to,
          intendedVehicleId: null,
          observedVehicleId: null,
        })
      ).toBe('already-satisfied');
    }
  });

  it('a null actual state is never absorbed', () => {
    expect(
      workflowRefusalOutcome({
        command: 'complete',
        actualState: null,
        intendedVehicleId: null,
        observedVehicleId: null,
      })
    ).toBe('attention');
  });

  describe('validate-vin carries a per-vehicle assertion', () => {
    it('absorbs when the server validated the SAME vehicle', () => {
      expect(
        workflowRefusalOutcome({
          command: 'validate-vin',
          actualState: 'VinVerified',
          intendedVehicleId: 'vehicle-7',
          observedVehicleId: 'vehicle-7',
        })
      ).toBe('already-satisfied');
    });

    it('refuses when the server validated a DIFFERENT vehicle', () => {
      expect(
        workflowRefusalOutcome({
          command: 'validate-vin',
          actualState: 'VinVerified',
          intendedVehicleId: 'vehicle-7',
          observedVehicleId: 'vehicle-2',
        })
      ).toBe('attention');
    });

    it('FAILS CLOSED when the observed vehicle is unknown', () => {
      expect(
        workflowRefusalOutcome({
          command: 'validate-vin',
          actualState: 'VinVerified',
          intendedVehicleId: 'vehicle-7',
          observedVehicleId: undefined,
        })
      ).toBe('attention');
    });
  });

  it('reads actualState defensively off a stored detail payload', () => {
    expect(actualStateFromDetail({ actualState: 'InTransit' })).toBe('InTransit');
    expect(actualStateFromDetail({ actualState: 'NotAState' })).toBeNull();
    expect(actualStateFromDetail(null)).toBeNull();
    expect(actualStateFromDetail('InTransit')).toBeNull();
    expect(actualStateFromDetail({})).toBeNull();
  });
});

describe('classifyDriverFailure', () => {
  const now = new Date('2026-08-16T12:00:00.000Z');

  it('turns a 409 invalid_state into needs_attention with an armed retry (A5)', () => {
    const decision = classifyDriverFailure(
      new ApiRequestError(409, 'Complete the Acknowledged step before continuing.', {
        reason: 'invalid_state',
        actualState: 'Assigned',
      }),
      1,
      now,
      0
    );
    expect(decision.status).toBe('needs_attention');
    expect(decision.nextAttemptAt).not.toBeNull();
    expect(new Date(decision.nextAttemptAt as string).getTime()).toBeGreaterThan(
      now.getTime()
    );
    expect(decision.stopRun).toBe(false);
    expect(decision.reason).toBe('invalid_state');
  });

  it('leaves idempotency_collision blocked — one durable key collides forever', () => {
    const decision = classifyDriverFailure(
      new ApiRequestError(409, 'used', { reason: 'idempotency_collision' }),
      1,
      now,
      0
    );
    expect(decision.status).toBe('blocked');
    expect(decision.nextAttemptAt).toBeNull();
  });

  it('keeps the house answer for cod_unresolved — needs_attention, never terminal', () => {
    const decision = classifyDriverFailure(
      new ApiRequestError(409, 'report COD', { reason: 'cod_unresolved' }),
      1,
      now,
      0
    );
    expect(decision.status).toBe('needs_attention');
  });

  it('keeps the house answer for transport, 5xx and auth failures', () => {
    expect(classifyDriverFailure(new Error('offline'), 1, now, 0).status).toBe(
      'retryable'
    );
    expect(
      classifyDriverFailure(new ApiRequestError(503, 'down'), 1, now, 0).status
    ).toBe('retryable');
    expect(
      classifyDriverFailure(new ApiRequestError(401, 'auth'), 1, now, 0).errorCode
    ).toBe('authentication_required');
  });

  it('still terminates an invalid_state refusal that never clears (the ceiling)', () => {
    const decision = classifyDriverFailure(
      new ApiRequestError(409, 'nope', { reason: 'invalid_state' }),
      40,
      now,
      24
    );
    expect(decision.status).toBe('blocked');
  });
});

describe('locallyReportedVehicles', () => {
  it('names a vehicle whose report has not left the phone', () => {
    expect(locallyReportedVehicles([contentIntent('vehicle-missing')])).toEqual(
      new Set(['vehicle-1'])
    );
  });

  it('stops claiming it once the report has landed', () => {
    // The SERVER's exception is the fact from then on. Counting both would draw
    // one report in two states at once.
    expect(
      locallyReportedVehicles([contentIntent('vehicle-missing', { status: 'done' })])
    ).toEqual(new Set());
  });

  it('ignores a superseded report', () => {
    expect(
      locallyReportedVehicles([
        contentIntent('vehicle-missing', { supersededAt: '2026-08-16T10:05:00.000Z' }),
      ])
    ).toEqual(new Set());
  });

  it('still names one the server refused — dispatch has not accepted it', () => {
    for (const status of ['needs_attention', 'blocked', 'retryable', 'syncing'] as const) {
      expect(
        locallyReportedVehicles([contentIntent('vehicle-missing', { status })])
      ).toEqual(new Set(['vehicle-1']));
    }
  });

  it('ignores every other kind of intent', () => {
    expect(
      locallyReportedVehicles([
        workflowIntent('arrive-pickup'),
        contentIntent('cod-report'),
        contentIntent('expense-claim'),
        contentIntent('delay-report'),
      ])
    ).toEqual(new Set());
  });
});
