import { describe, expect, it } from 'vitest';
import {
  stopAccountability,
  stopActionForLoad,
  stopCloseoutLabel,
  stopCloseoutReady,
  stopIdentity,
  stopPhaseForLoad,
} from './stop';
import type {
  MobileInspectionSummary,
  MobileLoad,
  MobileVehicle,
  MobileVehicleException,
} from './types';

function vehicle(id: string, exception?: MobileVehicleException): MobileVehicle {
  return {
    id,
    vehicleInfo: `Vehicle ${id}`,
    rawVin: null,
    vehicleColor: null,
    vinLast6: null,
    ...(exception ? { exception } : {}),
  };
}

function waived(id: string): MobileVehicle {
  return vehicle(id, {
    id: `exc-${id}`,
    vehicleId: id,
    code: 'VehicleMissing',
    status: 'Waived',
    summary: 'Not at this facility',
    reportedAt: '2026-08-14T11:00:00.000Z',
    waivedAt: '2026-08-14T12:30:00.000Z',
    waiveReason: 'Auction releases it next run',
  });
}

function signed(
  vehicleId: string | null,
  phase: 'Pickup' | 'Delivery'
): MobileInspectionSummary {
  return {
    id: `insp-${vehicleId ?? 'legacy'}`,
    status: 'Active',
    vehicleId,
    pickupSignedAt: phase === 'Pickup' ? '2026-08-14T12:00:00.000Z' : null,
    deliverySignedAt: phase === 'Delivery' ? '2026-08-14T12:00:00.000Z' : null,
  };
}

function load(overrides: Partial<MobileLoad> = {}): MobileLoad {
  return {
    origin: 'Manheim Newburgh',
    destination: 'Richmond, VA',
    originAddress: '1000 Auction Way, Newburgh NY',
    destinationAddress: null,
    originContact: null,
    destinationContact: null,
    originLat: null,
    originLng: null,
    destLat: null,
    destLng: null,
    pickupDate: '2026-08-15T00:00:00.000Z',
    deliveryDate: null,
    promisedDeliveryDate: null,
    pickupNotes: null,
    deliveryNotes: null,
    vehicles: [],
    inspections: [],
    inspection: null,
    workflow: { state: 'VinVerified' },
    ...overrides,
  } as unknown as MobileLoad;
}

describe('stopPhaseForLoad', () => {
  it('turns to delivery once the load is moving', () => {
    expect(stopPhaseForLoad(load({ workflow: { state: 'VinVerified' } } as never))).toBe('Pickup');
    expect(stopPhaseForLoad(load({ workflow: { state: 'InTransit' } } as never))).toBe('Delivery');
    expect(stopPhaseForLoad(load({ workflow: { state: 'Completed' } } as never))).toBe('Delivery');
  });
});

describe('stopIdentity', () => {
  it('renders a day-grain date in UTC, not the driver local zone', () => {
    // pickupDate is written at UTC midnight, so a local formatter shows every
    // US driver the PREVIOUS day. Falsify by swapping formatDateUTC for
    // formatDate: this reads Aug 14.
    const identity = stopIdentity(load(), 'Pickup');
    expect(identity.dayLabel).toContain('Aug 15');
  });

  it('offers navigation by coordinates when the lane geocoded, and never invents one', () => {
    expect(stopIdentity(load({ originLat: 41.5, originLng: -74.0 }), 'Pickup').navigate).toEqual({
      kind: 'coords',
      value: '41.5,-74',
    });
    expect(stopIdentity(load(), 'Pickup').navigate).toEqual({
      kind: 'address',
      value: '1000 Auction Way, Newburgh NY',
    });
    expect(
      stopIdentity(load({ originAddress: null }), 'Pickup').navigate
    ).toEqual({ kind: 'none', value: null });
  });

  it('only offers a call when a number can actually be dialled', () => {
    const dialable = stopIdentity(
      load({ originContact: 'Yard office (845) 555-0134 ask for Rita' }),
      'Pickup'
    ).contact;
    expect(dialable.kind).toBe('tel');
    expect(dialable.value).toBe('8455550134');
    expect(dialable.display).toContain('ask for Rita');

    // Free text is shown as text. A Call button over "Ask at the gate" promises
    // something the device cannot do.
    expect(stopIdentity(load({ originContact: 'Ask at the gate' }), 'Pickup').contact.kind).toBe(
      'text'
    );
    // A door code is not a phone number.
    expect(stopIdentity(load({ originContact: 'Gate code 4417' }), 'Pickup').contact.kind).toBe(
      'text'
    );
    expect(stopIdentity(load(), 'Pickup').contact.kind).toBe('none');
  });

  it('counts one vehicle for a manifest that predates per-vehicle rows', () => {
    expect(stopIdentity(load({ vehicles: [] }), 'Pickup').vehicleCount).toBe(1);
  });
});

describe('stopActionForLoad', () => {
  it('names one next action per state', () => {
    const at = (state: string) => stopActionForLoad(load({ workflow: { state } } as never));
    expect(at('Assigned')).toEqual({ kind: 'acknowledge', command: 'acknowledge' });
    expect(at('Acknowledged')).toEqual({ kind: 'arrive', command: 'arrive-pickup' });
    expect(at('InTransit')).toEqual({ kind: 'arrive', command: 'arrive-delivery' });
    expect(at('PickupArrived').kind).toBe('work');
    expect(at('VinVerified').kind).toBe('work');
    expect(at('DeliveryArrived').kind).toBe('work');
    expect(at('Completed').kind).toBe('none');
    expect(at('Cancelled').kind).toBe('none');
  });

  it('keeps an exit for the states an older install can be stranded in', () => {
    // The collapse stops minting these, but WORKFLOW_TRANSITIONS is a strict
    // from/to machine enforced server-side: a load already sitting here with no
    // advancing command is stranded permanently.
    expect(stopActionForLoad(load({ workflow: { state: 'PickupInspected' } } as never))).toEqual({
      kind: 'recover',
      command: 'start-transit',
    });
    expect(stopActionForLoad(load({ workflow: { state: 'DeliveryInspected' } } as never))).toEqual({
      kind: 'recover',
      command: 'complete',
    });
  });
});

describe('stopCloseoutLabel', () => {
  it('names the phase in driver words, not a command name', () => {
    // It used to read `COMPOSITE_ACTION_LABELS`, which tied the words on a
    // button to a command the server could not execute. What the driver is told
    // they are doing and which command carries it are different questions.
    expect(stopCloseoutLabel('Pickup')).toBe('Complete pickup');
    expect(stopCloseoutLabel('Delivery')).toBe('Complete delivery');
  });
});

describe('stopAccountability', () => {
  const none = new Set<string>();

  it('counts what the server has confirmed', () => {
    const result = stopAccountability(
      load({
        vehicles: [vehicle('a'), vehicle('b'), vehicle('c')],
        inspections: [signed('a', 'Pickup'), signed('b', 'Pickup')],
      }),
      'Pickup',
      none
    );
    expect(result).toMatchObject({ confirmed: 2, locallyAccounted: 0, waived: 0, total: 3 });
    expect(result.awaiting.map((v) => v.id)).toEqual(['c']);
    expect(stopCloseoutReady(result)).toBe(false);
  });

  /**
   * THE OFFLINE CASE, and the reason this function takes an injected set.
   *
   * Nine cars signed in a concrete parking garage. The cached payload shows
   * zero signed inspections because there has been no network since arrival.
   * Reading the server projection ALONE leaves every vehicle awaiting, the
   * closeout permanently disabled, and the driver physically unable to finish
   * the stop — while holding a phone that has all nine signatures on it.
   */
  it('accounts for vehicles this device signed while offline', () => {
    const result = stopAccountability(
      load({ vehicles: [vehicle('a'), vehicle('b'), vehicle('c')], inspections: [] }),
      'Pickup',
      new Set(['a', 'b', 'c'])
    );
    expect(result).toMatchObject({ confirmed: 0, locallyAccounted: 3, waived: 0, total: 3 });
    expect(result.awaiting).toEqual([]);
    expect(stopCloseoutReady(result)).toBe(true);
  });

  it('never sums the server count and the device count into one number', () => {
    const result = stopAccountability(
      load({
        vehicles: [vehicle('a'), vehicle('b')],
        inspections: [signed('a', 'Pickup')],
      }),
      'Pickup',
      new Set(['b'])
    );
    // Two different facts, by two different authorities. The closeout renders
    // them in different words, so folding them would let the app claim server
    // confirmation it does not have.
    expect(result.confirmed).toBe(1);
    expect(result.locallyAccounted).toBe(1);
  });

  it('does not double-count a vehicle the server already confirmed', () => {
    const result = stopAccountability(
      load({ vehicles: [vehicle('a')], inspections: [signed('a', 'Pickup')] }),
      'Pickup',
      new Set(['a'])
    );
    expect(result.confirmed).toBe(1);
    expect(result.locallyAccounted).toBe(0);
  });

  it('reports a released vehicle separately from an inspected one', () => {
    const result = stopAccountability(
      load({
        vehicles: [vehicle('a'), waived('b')],
        inspections: [signed('a', 'Pickup')],
      }),
      'Pickup',
      none
    );
    expect(result).toMatchObject({ confirmed: 1, waived: 1, total: 2 });
    expect(result.awaiting).toEqual([]);
    expect(stopCloseoutReady(result)).toBe(true);
  });

  it('keeps the phases independent', () => {
    const l = load({ vehicles: [vehicle('a')], inspections: [signed('a', 'Pickup')] });
    expect(stopAccountability(l, 'Pickup', none).confirmed).toBe(1);
    expect(stopAccountability(l, 'Delivery', none).confirmed).toBe(0);
  });

  it('counts the single car on a manifest that predates per-vehicle rows', () => {
    const result = stopAccountability(
      load({ vehicles: [], inspections: [signed(null, 'Pickup')] }),
      'Pickup',
      none
    );
    expect(result).toMatchObject({ confirmed: 1, total: 1 });
    expect(stopCloseoutReady(result)).toBe(true);
  });
});
