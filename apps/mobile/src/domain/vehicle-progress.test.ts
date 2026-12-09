import { describe, expect, it } from 'vitest';
import {
  inspectionProgress,
  nextVehicleAwaitingInspection,
  vehicleAccountability,
  vehicleHasEvidence,
  vehiclesAwaitingInspection,
} from './vehicle-progress';
import type {
  MobileInspectionSummary,
  MobileLoad,
  MobileVehicle,
  MobileVehicleException,
} from './types';

function vehicle(id: string): MobileVehicle {
  return {
    id,
    vehicleInfo: `Vehicle ${id}`,
    rawVin: null,
    vehicleColor: null,
    vinLast6: null,
  };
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

function load(
  vehicles: MobileVehicle[],
  inspections: MobileInspectionSummary[]
): MobileLoad {
  return {
    vehicles,
    inspections,
    inspection: inspections[0] ?? null,
  } as unknown as MobileLoad;
}

describe('vehicle inspection progress', () => {
  it('THE DEAD END: a signed first vehicle does not mark a 3-car load finished', () => {
    // This is the regression that shipped. The client read one inspection for
    // the whole load, so after vehicle A was signed it believed the phase was
    // done, fired confirm-pickup-inspection, and took the server's correct
    // inspection_missing refusal with nowhere to go.
    const l = load(
      [vehicle('a'), vehicle('b'), vehicle('c')],
      [signed('a', 'Pickup')]
    );
    const awaiting = vehiclesAwaitingInspection(l, 'Pickup');
    expect(awaiting.map((v) => v.id)).toEqual(['b', 'c']);
    expect(nextVehicleAwaitingInspection(l, 'Pickup')?.id).toBe('b');
    expect(inspectionProgress(l, 'Pickup')).toEqual({ done: 1, total: 3, waived: 0 });
  });

  it('reports nothing awaiting once every vehicle is signed', () => {
    const l = load(
      [vehicle('a'), vehicle('b')],
      [signed('a', 'Pickup'), signed('b', 'Pickup')]
    );
    expect(vehiclesAwaitingInspection(l, 'Pickup')).toEqual([]);
    expect(nextVehicleAwaitingInspection(l, 'Pickup')).toBeNull();
    expect(inspectionProgress(l, 'Pickup')).toEqual({ done: 2, total: 2, waived: 0 });
  });

  it('keeps the phases independent', () => {
    const l = load([vehicle('a')], [signed('a', 'Pickup')]);
    expect(vehiclesAwaitingInspection(l, 'Pickup')).toEqual([]);
    expect(vehiclesAwaitingInspection(l, 'Delivery').map((v) => v.id)).toEqual(['a']);
  });

  it('counts a vehicle-less inspection for a single-vehicle load', () => {
    // Single-vehicle loads predate per-vehicle inspection rows; refusing to
    // match them would strand a driver already mid-load.
    const l = load([vehicle('only')], [signed(null, 'Pickup')]);
    expect(vehiclesAwaitingInspection(l, 'Pickup')).toEqual([]);
  });

  it('does NOT let a vehicle-less inspection cover a multi-vehicle load', () => {
    const l = load([vehicle('a'), vehicle('b')], [signed(null, 'Pickup')]);
    expect(vehiclesAwaitingInspection(l, 'Pickup').map((v) => v.id)).toEqual([
      'a',
      'b',
    ]);
  });

  it('treats a legacy load with no vehicle rows as having nothing to walk', () => {
    const l = load([], []);
    expect(vehiclesAwaitingInspection(l, 'Pickup')).toEqual([]);
    expect(inspectionProgress(l, 'Pickup')).toEqual({ done: 0, total: 0, waived: 0 });
  });

  it('falls back to the singular inspection when a cached load predates the array', () => {
    const l = {
      vehicles: [vehicle('a')],
      inspection: signed('a', 'Pickup'),
    } as unknown as MobileLoad;
    expect(vehiclesAwaitingInspection(l, 'Pickup')).toEqual([]);
  });
});

function exception(overrides: Partial<MobileVehicleException> = {}) {
  return {
    id: 'exception-1',
    vehicleId: 'c',
    code: 'VehicleMissing',
    status: 'Acknowledged',
    summary: 'Not at this facility',
    reportedAt: '2026-08-14T11:00:00.000Z',
    waivedAt: null,
    waiveReason: null,
    ...overrides,
  } satisfies MobileVehicleException;
}

describe('a vehicle that is not there', () => {
  it('still owes evidence while the report is only reported', () => {
    // Reporting escalates. It does NOT release the gate, and drawing it as if
    // it did would promise the driver an exit the server refuses.
    const c = { ...vehicle('c'), exception: exception() };
    const l = load([vehicle('a'), vehicle('b'), c], [signed('a', 'Pickup')]);

    expect(vehiclesAwaitingInspection(l, 'Pickup').map((v) => v.id)).toEqual([
      'b',
      'c',
    ]);
    expect(vehicleAccountability(l, c, 'Pickup')).toEqual({
      state: 'reported',
      summary: 'Not at this facility',
    });
  });

  it('stops owing evidence once dispatch waives it', () => {
    const c = {
      ...vehicle('c'),
      exception: exception({
        waivedAt: '2026-08-14T12:30:00.000Z',
        waiveReason: 'Customer will collect it',
      }),
    };
    const l = load(
      [vehicle('a'), vehicle('b'), c],
      [signed('a', 'Pickup'), signed('b', 'Pickup')]
    );

    expect(vehiclesAwaitingInspection(l, 'Pickup')).toEqual([]);
    expect(vehicleAccountability(l, c, 'Pickup')).toEqual({
      state: 'waived',
      reason: 'Customer will collect it',
    });
  });

  it('counts a waiver apart from evidence, because none was captured', () => {
    const c = {
      ...vehicle('c'),
      exception: exception({ waivedAt: '2026-08-14T12:30:00.000Z' }),
    };
    const l = load(
      [vehicle('a'), vehicle('b'), c],
      [signed('a', 'Pickup'), signed('b', 'Pickup')]
    );

    expect(inspectionProgress(l, 'Pickup')).toEqual({
      done: 2,
      total: 3,
      waived: 1,
    });
  });

  it('keeps the waiver through delivery, since a car never picked up is never delivered', () => {
    const c = {
      ...vehicle('c'),
      exception: exception({ waivedAt: '2026-08-14T12:30:00.000Z' }),
    };
    const l = load([vehicle('a'), c], [signed('a', 'Delivery')]);

    expect(vehiclesAwaitingInspection(l, 'Delivery')).toEqual([]);
  });
});

describe('whether the office still has to release a reported vehicle', () => {
  it('says yes while the car has no signature in either phase', () => {
    const l = load([vehicle('a'), vehicle('b')], [signed('a', 'Pickup')]);
    expect(vehicleHasEvidence(l, 'b')).toBe(false);
  });

  it('says no once the car turns up and is inspected', () => {
    // Resolving the report is NOT what ends the need for a release — the office
    // can resolve a report while the load still owes the evidence. Inspecting
    // the car is.
    const l = load([vehicle('a'), vehicle('b')], [signed('b', 'Pickup')]);
    expect(vehicleHasEvidence(l, 'b')).toBe(true);
  });

  it('counts a delivery signature too', () => {
    const l = load([vehicle('a')], [signed('a', 'Delivery')]);
    expect(vehicleHasEvidence(l, 'a')).toBe(true);
  });
});

describe('a vehicle reported on THIS PHONE and not yet on the server', () => {
  it('is its own state — never the office\u2019s "Reported to dispatch"', () => {
    // The whole point. Before the outbox, `reportVehicleMissing` was a direct
    // POST: offline the report was lost outright, and the row went on saying
    // "Not inspected yet". Durable, the report survives — and the row must say
    // WHOSE word it is, because a driver who believes dispatch has been told
    // stops looking for the car and waits for a waiver nobody can grant.
    const c = vehicle('c');
    const l = load([vehicle('a'), c], [signed('a', 'Pickup')]);
    expect(vehicleAccountability(l, c, 'Pickup', new Set(['c']), 'iPhone')).toEqual({
      state: 'reportedLocally',
      summary: 'Saved on this iPhone — dispatch has not been told yet',
    });
  });

  it('still owes evidence, exactly as a server-side report does', () => {
    const c = vehicle('c');
    const l = load([vehicle('a'), c], [signed('a', 'Pickup')]);
    expect(vehiclesAwaitingInspection(l, 'Pickup').map((v) => v.id)).toEqual(['c']);
  });

  it('yields to the SERVER once the report has landed', () => {
    // The row the report created is the fact; the intent behind it is only how
    // it got there, and it settles on the next drain regardless.
    const c = { ...vehicle('c'), exception: exception() };
    const l = load([vehicle('a'), c], [signed('a', 'Pickup')]);
    expect(vehicleAccountability(l, c, 'Pickup', new Set(['c']))).toEqual({
      state: 'reported',
      summary: 'Not at this facility',
    });
  });

  it('yields to a waiver and to a signature', () => {
    const waived = {
      ...vehicle('c'),
      exception: exception({
        waivedAt: '2026-08-14T12:30:00.000Z',
        waiveReason: 'Customer will collect it',
      }),
    };
    const waivedLoad = load([waived], []);
    expect(
      vehicleAccountability(waivedLoad, waived, 'Pickup', new Set(['c'])).state
    ).toBe('waived');

    const signedVehicle = vehicle('c');
    const signedLoad = load([signedVehicle], [signed('c', 'Pickup')]);
    expect(
      vehicleAccountability(signedLoad, signedVehicle, 'Pickup', new Set(['c'])).state
    ).toBe('ready');
  });

  it('is scoped to the vehicle that was reported', () => {
    const other = vehicle('b');
    const l = load([other, vehicle('c')], []);
    expect(vehicleAccountability(l, other, 'Pickup', new Set(['c'])).state).toBe(
      'awaiting'
    );
  });

  it('defaults to today\u2019s answer when no queue is supplied', () => {
    const c = vehicle('c');
    const l = load([c], []);
    expect(vehicleAccountability(l, c, 'Pickup')).toEqual({ state: 'awaiting' });
  });
});
