/**
 * Retiring a confirm the load has already overtaken.
 *
 * The failure this prevents is not a crash. It is a red banner on a healthy
 * load, repeated often enough that drivers stop reading it — and A9 routes the
 * command recording their pay through that same banner.
 */
import { describe, expect, it } from 'vitest';
import {
  WORKFLOW_PROGRESSION,
  confirmIsSuperseded,
  confirmTargetState,
} from './confirm-supersede';

describe('WORKFLOW_PROGRESSION', () => {
  it('walks the whole golden path in order', () => {
    expect(WORKFLOW_PROGRESSION).toEqual([
      'Assigned',
      'Acknowledged',
      'PickupArrived',
      'VinVerified',
      'PickupInspected',
      'InTransit',
      'DeliveryArrived',
      'DeliveryInspected',
      'Completed',
    ]);
  });

  it('excludes Cancelled, which is not a successor of anything', () => {
    // `DRIVER_WORKFLOW_STATES` lists Cancelled LAST, after Completed. Anything
    // built on that array's index would read a cancelled load as further along
    // than a delivered one and retire every queued confirm on it.
    expect(WORKFLOW_PROGRESSION).not.toContain('Cancelled');
  });
});

describe('confirmTargetState', () => {
  it('reads the target off the shared transition table, not a local copy', () => {
    expect(confirmTargetState('Pickup')).toBe('PickupInspected');
    expect(confirmTargetState('Delivery')).toBe('DeliveryInspected');
  });
});

describe('confirmIsSuperseded', () => {
  it('is not superseded while the load is still short of the target', () => {
    for (const state of ['Assigned', 'Acknowledged', 'PickupArrived', 'VinVerified'] as const) {
      expect(confirmIsSuperseded('Pickup', state)).toBe(false);
    }
  });

  it('is superseded the moment the load reaches the target', () => {
    // This is the sibling case: another vehicle's confirm won and advanced the
    // load. This one can never succeed and must stop shouting about it.
    expect(confirmIsSuperseded('Pickup', 'PickupInspected')).toBe(true);
  });

  it('stays superseded once the load has moved well past', () => {
    for (const state of ['InTransit', 'DeliveryArrived', 'DeliveryInspected', 'Completed'] as const) {
      expect(confirmIsSuperseded('Pickup', state)).toBe(true);
    }
  });

  it('holds a delivery confirm to the DELIVERY target, not the pickup one', () => {
    // A load in transit is long past pickup, and a delivery confirm queued on
    // it is still perfectly live. Sharing one threshold would retire it.
    expect(confirmIsSuperseded('Delivery', 'InTransit')).toBe(false);
    expect(confirmIsSuperseded('Delivery', 'DeliveryArrived')).toBe(false);
    expect(confirmIsSuperseded('Delivery', 'DeliveryInspected')).toBe(true);
    expect(confirmIsSuperseded('Delivery', 'Completed')).toBe(true);
  });

  it('refuses to answer for a cancelled load', () => {
    // Safe direction on purpose: a queued command is a visible nuisance, a
    // command retired in error silently drops a driver's advance. Cancellation
    // is a different question and this module does not answer it.
    expect(confirmIsSuperseded('Pickup', 'Cancelled')).toBe(false);
    expect(confirmIsSuperseded('Delivery', 'Cancelled')).toBe(false);
  });

  it('refuses to answer without an observed state', () => {
    expect(confirmIsSuperseded('Pickup', null)).toBe(false);
    expect(confirmIsSuperseded('Pickup', undefined)).toBe(false);
  });
});
