import { describe, expect, it } from 'vitest';
import type { AppRole, MobileLoad } from '@/domain/types';
import { shouldRedirectToStop } from './stop-redirect';

function load(state: string): MobileLoad {
  return { id: 'load-1', workflow: { state } } as unknown as MobileLoad;
}

const WORKING_STATES = ['PickupArrived', 'VinVerified', 'DeliveryArrived'];

describe('the driver working a stop', () => {
  it('lands on the stop for every state where there are cars to work', () => {
    for (const state of WORKING_STATES) {
      expect(shouldRedirectToStop('driver', load(state))).toBe(true);
    }
  });
});

describe('states the Stop Workspace cannot answer', () => {
  it('leaves an unaccepted assignment on load detail', () => {
    // The Workspace draws vehicle rows and a closeout footer. It offers no way
    // to accept an assignment, so redirecting here is a screen with no
    // applicable control.
    expect(shouldRedirectToStop('driver', load('Assigned'))).toBe(false);
  });

  it('leaves a load awaiting arrival on load detail', () => {
    expect(shouldRedirectToStop('driver', load('Acknowledged'))).toBe(false);
    expect(shouldRedirectToStop('driver', load('InTransit'))).toBe(false);
  });

  it('leaves a stranded install where its only way out lives', () => {
    // `PickupInspected` is no longer minted. Its advancing command is
    // `start-transit`, which neither the Workspace nor the closeout can send —
    // the closeout would fire `confirm-pickup-inspection` from a state the
    // server has already passed and take `invalid_state`. The legacy workflow
    // panel on load detail is the only path out.
    expect(shouldRedirectToStop('driver', load('PickupInspected'))).toBe(false);
    expect(shouldRedirectToStop('driver', load('DeliveryInspected'))).toBe(false);
  });

  it('leaves a finished load on the settlement view', () => {
    expect(shouldRedirectToStop('driver', load('Completed'))).toBe(false);
    expect(shouldRedirectToStop('driver', load('Cancelled'))).toBe(false);
  });
});

describe('everyone who is not the driver', () => {
  it('reads load detail, which is the only place the money and documents are', () => {
    const roles: AppRole[] = [
      'owner',
      'admin',
      'dispatcher',
      'accountant',
      'readonly',
    ];
    for (const role of roles) {
      for (const state of WORKING_STATES) {
        expect(shouldRedirectToStop(role, load(state))).toBe(false);
      }
    }
  });
});

describe('an unresolved load', () => {
  it('never redirects, so a cold start decides once rather than yanking', () => {
    expect(shouldRedirectToStop('driver', null)).toBe(false);
  });
});
