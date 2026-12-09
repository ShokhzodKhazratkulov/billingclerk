/**
 * Sequencing, chaining and the merged banner — split out of
 * `driver-outbox-contract.test.ts` when it crossed the 600-line ceiling.
 */
import { describe, expect, it } from 'vitest';
import {
  DRIVER_WORKFLOW_COMMANDS,
  WORKFLOW_TRANSITIONS,
  type DriverWorkflowCommand,
} from '@billingclerk/shared/mobile/workflow-contract';
import { stopActionForState } from '@/domain/stop';
import {
  chainProtectedDedupeKeys,
  chainedWorkflowCommand,
  intentDedupeKey,
  effectiveStopAction,
  intentEligible,
  mergeLoadSyncCounts,
  nextEligibleIntent,
  workflowCommandOrdinal,
  workflowStateOrdinal,
  type DriverIntentGates,
} from './driver-outbox-contract';
import {
  contentIntent,
  NO_GATES,
  workflowIntent,
} from './driver-outbox-fixtures';

describe('sequencing — the chain barrier', () => {
  it('holds validate-vin behind an unsent arrive-pickup', () => {
    const arrive = workflowIntent('arrive-pickup');
    const vin = workflowIntent('validate-vin');
    expect(nextEligibleIntent([vin, arrive], NO_GATES, new Date())).toBe(arrive);
    expect(intentEligible(vin, [vin, arrive], NO_GATES)).toBe(false);
  });

  it('holds validate-vin behind an arrive that is merely BACKING OFF', () => {
    const arrive = workflowIntent('arrive-pickup', {
      status: 'retryable',
      nextAttemptAt: '2099-01-01T00:00:00.000Z',
    });
    const vin = workflowIntent('validate-vin');
    // The arrive is not due, so it is not selectable — and the VIN must not slip
    // past it either. A VIN posted against a load the server still thinks is
    // `Acknowledged` is the exact race this barrier exists to prevent.
    expect(nextEligibleIntent([vin, arrive], NO_GATES, new Date())).toBeNull();
  });

  it('releases validate-vin once the arrive is done', () => {
    const arrive = workflowIntent('arrive-pickup', { status: 'done' });
    const vin = workflowIntent('validate-vin');
    expect(nextEligibleIntent([vin, arrive], NO_GATES, new Date())).toBe(vin);
  });

  it('ignores a superseded earlier command when releasing the barrier', () => {
    const arrive = workflowIntent('arrive-pickup', {
      status: 'queued',
      supersededAt: '2026-08-16T10:05:00.000Z',
    });
    const vin = workflowIntent('validate-vin');
    expect(nextEligibleIntent([vin, arrive], NO_GATES, new Date())).toBe(vin);
  });

  it('sends the whole chain in order across a full pickup', () => {
    const order: DriverWorkflowCommand[] = [];
    let intents = [
      workflowIntent('validate-vin'),
      workflowIntent('acknowledge'),
      workflowIntent('arrive-pickup'),
    ];
    for (let pass = 0; pass < 3; pass += 1) {
      const next = nextEligibleIntent(intents, NO_GATES, new Date());
      if (!next) break;
      order.push(
        next.payload.kind === 'workflow'
          ? next.payload.value.command
          : ('acknowledge' as DriverWorkflowCommand)
      );
      intents = intents.map((intent) =>
        intent.id === next.id ? { ...intent, status: 'done' as const } : intent
      );
    }
    expect(order).toEqual(['acknowledge', 'arrive-pickup', 'validate-vin']);
  });

  it('never selects an intent that is not yet due', () => {
    const future = workflowIntent('acknowledge', {
      status: 'retryable',
      nextAttemptAt: '2099-01-01T00:00:00.000Z',
    });
    expect(nextEligibleIntent([future], NO_GATES, new Date())).toBeNull();
  });

  it('never selects a done, blocked or superseded intent', () => {
    for (const status of ['done', 'blocked'] as const) {
      expect(
        nextEligibleIntent([workflowIntent('acknowledge', { status })], NO_GATES, new Date())
      ).toBeNull();
    }
    expect(
      nextEligibleIntent(
        [workflowIntent('acknowledge', { supersededAt: '2026-08-16T10:05:00.000Z' })],
        NO_GATES,
        new Date()
      )
    ).toBeNull();
  });

  it('one load’s barrier does not stall another load', () => {
    const heldVin = workflowIntent('validate-vin');
    const otherArrive = workflowIntent('arrive-pickup', {
      loadId: 'load-2',
      dedupeKey: 'load-2:workflow:arrive-pickup',
    });
    const heldArrive = workflowIntent('arrive-pickup', {
      status: 'retryable',
      nextAttemptAt: '2099-01-01T00:00:00.000Z',
    });
    expect(
      nextEligibleIntent([heldVin, heldArrive, otherArrive], NO_GATES, new Date())
    ).toBe(otherArrive);
  });
});

describe('sequencing — the cross-queue confirmation gate', () => {
  const startTransit = () => workflowIntent('start-transit');
  const complete = () => workflowIntent('complete');

  it('holds start-transit while the pickup confirmation is unsent', () => {
    const gates: DriverIntentGates = {
      pendingPickupConfirmLoadIds: new Set(['load-1']),
      pendingDeliveryConfirmLoadIds: new Set(),
    };
    expect(nextEligibleIntent([startTransit()], gates, new Date())).toBeNull();
  });

  it('releases start-transit once no pickup confirmation is pending', () => {
    const intent = startTransit();
    expect(nextEligibleIntent([intent], NO_GATES, new Date())).toBe(intent);
  });

  it('holds complete while the delivery confirmation is unsent', () => {
    const gates: DriverIntentGates = {
      pendingPickupConfirmLoadIds: new Set(),
      pendingDeliveryConfirmLoadIds: new Set(['load-1']),
    };
    expect(nextEligibleIntent([complete()], gates, new Date())).toBeNull();
  });

  it('a pickup confirmation does not hold complete, nor delivery start-transit', () => {
    expect(
      nextEligibleIntent([complete()], {
        pendingPickupConfirmLoadIds: new Set(['load-1']),
        pendingDeliveryConfirmLoadIds: new Set(),
      }, new Date())
    ).not.toBeNull();
    expect(
      nextEligibleIntent([startTransit()], {
        pendingPickupConfirmLoadIds: new Set(),
        pendingDeliveryConfirmLoadIds: new Set(['load-1']),
      }, new Date())
    ).not.toBeNull();
  });

  it('the gate is scoped to its own load', () => {
    const other = workflowIntent('start-transit', {
      loadId: 'load-2',
      dedupeKey: 'load-2:workflow:start-transit',
    });
    expect(
      nextEligibleIntent([other], {
        pendingPickupConfirmLoadIds: new Set(['load-1']),
        pendingDeliveryConfirmLoadIds: new Set(),
      }, new Date())
    ).toBe(other);
  });
});

describe('sequencing — content reports go first', () => {
  it('sends a COD report before the complete that the server gates on it', () => {
    const cod = contentIntent('cod-report');
    const done = workflowIntent('complete');
    expect(nextEligibleIntent([done, cod], NO_GATES, new Date())).toBe(cod);
  });

  it('sends a missing-vehicle report before the load advances past the stop', () => {
    const report = contentIntent('vehicle-missing');
    const arrive = workflowIntent('arrive-pickup');
    expect(nextEligibleIntent([arrive, report], NO_GATES, new Date())).toBe(report);
  });

  it('a BLOCKED report never deadlocks the load — there is no barrier', () => {
    const cod = contentIntent('cod-report', { status: 'blocked' });
    const done = workflowIntent('complete');
    expect(nextEligibleIntent([done, cod], NO_GATES, new Date())).toBe(done);
  });

  it('content reports have no ordering dependency on each other', () => {
    const cod = contentIntent('cod-report', { createdAt: '2026-08-16T10:00:05.000Z' });
    const expense = contentIntent('expense-claim', {
      createdAt: '2026-08-16T10:00:01.000Z',
    });
    expect(nextEligibleIntent([cod, expense], NO_GATES, new Date())).toBe(expense);
  });
});

describe('chainedWorkflowCommand — item 16', () => {
  it('a landed pickup confirmation owes start-transit', () => {
    expect(chainedWorkflowCommand('Pickup', 'PickupInspected', true)).toBe('start-transit');
  });

  it('a landed delivery confirmation owes complete', () => {
    expect(chainedWorkflowCommand('Delivery', 'DeliveryInspected', true)).toBe('complete');
  });

  it('fires on an unknown observed state — the confirmation is the authority', () => {
    expect(chainedWorkflowCommand('Pickup', undefined, true)).toBe('start-transit');
    expect(chainedWorkflowCommand('Delivery', undefined, true)).toBe('complete');
  });

  it('fires while the loads payload is still one step behind', () => {
    // The confirmation reached `done` in this same pass; the loads query has not
    // refetched yet. Vetoing here would defer the chain to the next sync
    // trigger, which on a phone in a cradle is the next app foregrounding.
    expect(chainedWorkflowCommand('Pickup', 'VinVerified', true)).toBe('start-transit');
  });

  it('is VETOED once the observed state proves the follow-on already applied', () => {
    expect(chainedWorkflowCommand('Pickup', 'InTransit', true)).toBeNull();
    expect(chainedWorkflowCommand('Pickup', 'Completed', true)).toBeNull();
    expect(chainedWorkflowCommand('Delivery', 'Completed', true)).toBeNull();
  });

  /**
   * The hole the veto alone could not close. `undefined` deliberately vetoes
   * nothing so the chain can fire in the pass the confirmation lands — but
   * `undefined` is also what an ABSENT load looks like, and the inspection
   * store never prunes a landed confirm. Without this the chain kept firing for
   * loads that left the payload months ago.
   */
  it('refuses a load that is no longer in the driver\u2019s payload', () => {
    expect(chainedWorkflowCommand('Pickup', undefined, false)).toBeNull();
    expect(chainedWorkflowCommand('Delivery', undefined, false)).toBeNull();
    // Even with a state that would otherwise pass the veto.
    expect(chainedWorkflowCommand('Pickup', 'PickupInspected', false)).toBeNull();
  });

  it('never chains into a cancelled load', () => {
    expect(chainedWorkflowCommand('Pickup', 'Cancelled', true)).toBeNull();
    expect(chainedWorkflowCommand('Delivery', 'Cancelled', true)).toBeNull();
  });

  it('the chained command is exactly the one the recover affordance offers', () => {
    expect(stopActionForState('PickupInspected')).toEqual({
      kind: 'recover',
      command: chainedWorkflowCommand('Pickup', 'PickupInspected', true),
    });
    expect(stopActionForState('DeliveryInspected')).toEqual({
      kind: 'recover',
      command: chainedWorkflowCommand('Delivery', 'DeliveryInspected', true),
    });
  });

  it('a queued chained start-transit already shows the driver InTransit', () => {
    expect(
      effectiveStopAction('PickupInspected', [workflowIntent('start-transit')])
    ).toEqual({ kind: 'arrive', command: 'arrive-delivery' });
  });

  it('a queued chained complete finishes the load on the display', () => {
    expect(
      effectiveStopAction('DeliveryInspected', [workflowIntent('complete')])
    ).toEqual({ kind: 'none' });
  });
});

describe('ordinals', () => {
  it('orders the chain and puts Cancelled off it', () => {
    expect(workflowStateOrdinal('Assigned')).toBe(0);
    expect(workflowStateOrdinal('Completed')).toBe(8);
    expect(workflowStateOrdinal('Cancelled')).toBe(-1);
  });

  it('the command order IS the chain order', () => {
    for (let index = 1; index < DRIVER_WORKFLOW_COMMANDS.length; index += 1) {
      const previous = DRIVER_WORKFLOW_COMMANDS[index - 1];
      const current = DRIVER_WORKFLOW_COMMANDS[index];
      expect(workflowCommandOrdinal(previous)).toBeLessThan(
        workflowCommandOrdinal(current)
      );
      expect(WORKFLOW_TRANSITIONS[previous].to).toBe(
        WORKFLOW_TRANSITIONS[current].from
      );
    }
  });
});

describe('mergeLoadSyncCounts', () => {
  const counts = (over: Partial<ReturnType<typeof base>> = {}) => ({ ...base(), ...over });
  function base() {
    return {
      pending: 0,
      blocked: 0,
      syncing: 0,
      needsAttention: 0,
      awaitingCloseout: 0,
      reason: null as string | null,
      reasonDetail: null as unknown,
      reasonError: null as string | null,
      reasonStatus: null as 'blocked' | 'needs_attention' | null,
    };
  }

  it('sums both queues so one banner tells the whole truth', () => {
    expect(
      mergeLoadSyncCounts(counts({ pending: 3, syncing: 1 }), counts({ pending: 2 }))
    ).toMatchObject({ pending: 5, syncing: 1 });
  });

  it('returns the addition unchanged when no inspection summary exists', () => {
    const addition = counts({ pending: 1, reason: 'cod_unresolved' });
    expect(mergeLoadSyncCounts(undefined, addition)).toBe(addition);
  });

  it('keeps the incumbent refusal, and keeps its three fields together', () => {
    const merged = mergeLoadSyncCounts(
      counts({ reason: 'inspection_missing', reasonError: 'A', reasonDetail: { a: 1 } }),
      counts({ reason: 'cod_unresolved', reasonError: 'B', reasonDetail: { b: 2 } })
    );
    expect(merged.reason).toBe('inspection_missing');
    expect(merged.reasonError).toBe('A');
    expect(merged.reasonDetail).toEqual({ a: 1 });
  });

  it('adopts this queue’s refusal when the inspection queue named none', () => {
    const merged = mergeLoadSyncCounts(
      counts({ pending: 1 }),
      counts({ reason: 'cod_unresolved', reasonError: 'B', reasonDetail: { b: 2 } })
    );
    expect(merged.reason).toBe('cod_unresolved');
    expect(merged.reasonError).toBe('B');
    expect(merged.reasonDetail).toEqual({ b: 2 });
  });
});

describe('chainProtectedDedupeKeys', () => {
  it('names exactly the keys a landed confirmation could rebuild', () => {
    expect(
      chainProtectedDedupeKeys([
        { loadId: 'load-1', phase: 'Pickup' },
        { loadId: 'load-2', phase: 'Delivery' },
      ])
    ).toEqual(
      new Set(['load-1:workflow:start-transit', 'load-2:workflow:complete'])
    );
  });

  it('protects nothing when nothing landed', () => {
    expect(chainProtectedDedupeKeys([])).toEqual(new Set());
  });

  it('agrees with the outbox\u2019s own key format', () => {
    // A drifting key format here would silently protect NOTHING, and the only
    // symptom would be a re-minted command thirty days later.
    expect([...chainProtectedDedupeKeys([{ loadId: 'load-1', phase: 'Pickup' }])][0]).toBe(
      intentDedupeKey('load-1', 'workflow', 'start-transit')
    );
  });
});
